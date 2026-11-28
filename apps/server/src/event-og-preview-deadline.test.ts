import { OpenAPIHono } from '@hono/zod-openapi'
import type { Db } from '@hourmere/db'
import { getPublicEventOgImage } from '@hourmere/scheduling'
import sharp from 'sharp'
import { expect, it, vi } from 'vitest'
import { mountEventOgImages } from './event-og-preview.ts'
import { renderOgImage } from './og-image.ts'

vi.mock('@hourmere/scheduling', () => ({ getPublicEventOgImage: vi.fn() }))

it('serves and briefly caches the generic preview at the deadline for a costly layout', async ({
  onTestFinished,
}) => {
  vi.mocked(getPublicEventOgImage).mockImplementation(async (_db, { slug }) =>
    slug === 'long'
      ? { title: '计划WW'.repeat(40), name: 'فريق التصميم '.repeat(20), durationMinutes: 30 }
      : undefined,
  )
  const app = new OpenAPIHono()
  mountEventOgImages(app, {} as Db, false)

  // Hold cold font registration at its first native layout to make the deadline deterministic.
  const raster = await sharp({ create: { width: 1, height: 300, channels: 4, background: '#fff' } })
    .raw()
    .toBuffer({ resolveWithObject: true })
  const started = Promise.withResolvers<void>()
  const layout = Promise.withResolvers<typeof raster>()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  const native = vi.spyOn(sharp.prototype, 'toBuffer').mockImplementationOnce(() => {
    started.resolve()
    return layout.promise
  })
  onTestFinished(() => {
    layout.resolve(raster)
    native.mockRestore()
    vi.useRealTimers()
  })

  const path = '/api/og/event/ada/long'
  const slow = Promise.resolve(app.request(path))
  await started.promise
  const responseAtDeadline = vi.fn()
  void slow.then(responseAtDeadline)
  await vi.advanceTimersByTimeAsync(1_999)
  expect(responseAtDeadline).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(1)
  expect(responseAtDeadline).toHaveBeenCalledOnce()
  const fallback = await slow
  const generic = await app.request('/api/og/event/ada/missing')
  expect(generic.status).toBe(200)
  const genericTag = generic.headers.get('etag')
  const genericPng = await generic.arrayBuffer()
  expect(fallback.status).toBe(200)
  expect(fallback.headers.get('etag')).toBe(genericTag)
  expect(await fallback.arrayBuffer()).toEqual(genericPng)
  expect(await sharp(genericPng).metadata()).toMatchObject({
    format: 'png',
    width: 1200,
    height: 630,
  })

  layout.resolve(raster)
  // Wait for shared font registration by rendering the fixed artwork directly. Its title
  // is the sole event-layout-style call: the timed-out attempt should start none.
  await renderOgImage(undefined)
  const cached = await app.request(path)
  expect(await cached.arrayBuffer()).toEqual(genericPng)
  const layoutCalls = () => native.mock.calls.filter(([options]) => options !== undefined)
  expect(layoutCalls()).toHaveLength(1)

  await vi.advanceTimersByTimeAsync(15_000)
  const retried = await app.request(path)
  expect(retried.status).toBe(200)
  expect(retried.headers.get('etag')).not.toBe(genericTag)
  expect(layoutCalls().length).toBeGreaterThan(1)
})

it('holds timed-out render slots until their native layouts settle', async ({ onTestFinished }) => {
  vi.mocked(getPublicEventOgImage).mockImplementation(async (_db, { slug }) => ({
    title: slug,
    name: 'Ada',
    durationMinutes: 30,
  }))
  const app = new OpenAPIHono()
  mountEventOgImages(app, {} as Db, false)

  // Warm the fonts so each request reaches its own native layout.
  const raster = await sharp(await renderOgImage(undefined))
    .extract({ left: 0, top: 0, width: 1, height: 1 })
    .raw()
    .toBuffer({ resolveWithObject: true })
  const bothStarted = Promise.withResolvers<void>()
  const firstLayout = Promise.withResolvers<typeof raster>()
  const secondLayout = Promise.withResolvers<typeof raster>()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  const native = vi
    .spyOn(sharp.prototype, 'toBuffer')
    .mockImplementationOnce(() => firstLayout.promise)
    .mockImplementationOnce(() => {
      bothStarted.resolve()
      return secondLayout.promise
    })
  onTestFinished(() => {
    firstLayout.resolve(raster)
    secondLayout.resolve(raster)
    native.mockRestore()
    vi.useRealTimers()
  })

  const prefix = '/api/og/event/ada'
  const first = app.request(`${prefix}/first`)
  const second = app.request(`${prefix}/second`)
  await bothStarted.promise
  await vi.advanceTimersByTimeAsync(2_000)
  const [fallback] = await Promise.all([first, second])

  const uncachedPath = `${prefix}/fresh`
  expect((await app.request(uncachedPath)).status).toBe(503)

  firstLayout.resolve(raster)
  // Drain the first render's promise chain while the second layout still holds its slot.
  await vi.advanceTimersByTimeAsync(0)
  const fresh = await app.request(uncachedPath)
  expect(fresh.status).toBe(200)
  expect(fresh.headers.get('etag')).not.toBe(fallback.headers.get('etag'))
})
