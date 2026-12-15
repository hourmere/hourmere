import type { Route } from '@playwright/test'
import { describe, expect, it, vi } from 'vitest'
import { createAuditAssets } from '../tools/e2e/audit-assets.ts'

const origin = 'http://127.0.0.1:4000'
const bundle = new URL('/assets/index-abc.js', origin)

function request(
  method = 'GET',
  status = 200,
  cacheControl = 'public, max-age=31536000, immutable',
) {
  const response = { status: () => status, headers: () => ({ 'cache-control': cacheControl }) }
  const fetch = vi.fn().mockResolvedValue(response)
  const fulfill = vi.fn().mockResolvedValue(undefined)
  const route = { request: () => ({ method: () => method }), fetch, fulfill } as unknown as Route
  return { route, fetch, fulfill, response }
}

describe('UI audit bundle delivery', () => {
  it('fulfills repeated navigations with the real immutable response from this fixture only', async () => {
    const handle = createAuditAssets(origin)
    const first = request()
    expect(await handle(first.route, bundle)).toBe(true)
    expect(first.fetch).toHaveBeenCalledExactlyOnceWith({ maxRedirects: 0, maxRetries: 0 })
    expect(first.fulfill).toHaveBeenCalledExactlyOnceWith({ response: first.response })

    const second = request()
    expect(await handle(second.route, bundle)).toBe(true)
    expect(second.fetch).not.toHaveBeenCalled()
    expect(second.fulfill).toHaveBeenCalledExactlyOnceWith({ response: first.response })

    const other = request()
    await createAuditAssets(origin)(other.route, bundle)
    expect(other.fetch).toHaveBeenCalledOnce()
    expect(other.fulfill).toHaveBeenCalledExactlyOnceWith({ response: other.response })
  })

  it.each([
    ['GET', 'https://example.invalid/assets/index-abc.js'],
    ['GET', 'http://127.0.0.1:4001/assets/index-abc.js'],
    ['GET', '/api/v1/instance'],
    ['GET', '/assets/../app'],
    ['POST', '/assets/index-abc.js'],
  ])('leaves %s %s to the existing fixture policy', async (method, path) => {
    const attempt = request(method)
    expect(await createAuditAssets(origin)(attempt.route, new URL(path, origin))).toBe(false)
    expect(attempt.fetch).not.toHaveBeenCalled()
    expect(attempt.fulfill).not.toHaveBeenCalled()
  })

  it.each([
    [404, 'immutable'],
    [302, 'immutable'],
    [200, 'no-store'],
  ] as const)('passes through %i %s without caching or retrying', async (status, header) => {
    const handle = createAuditAssets(origin)
    const attempt = request('GET', status, header)
    await handle(attempt.route, bundle)
    expect(attempt.fetch).toHaveBeenCalledExactlyOnceWith({ maxRedirects: 0, maxRetries: 0 })
    expect(attempt.fulfill).toHaveBeenCalledExactlyOnceWith({ response: attempt.response })
    const next = request()
    await handle(next.route, bundle)
    expect(next.fetch).toHaveBeenCalledOnce()
  })
})
