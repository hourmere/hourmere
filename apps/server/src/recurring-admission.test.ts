import '@hono/zod-openapi'
import { randomBytes, randomUUID } from 'node:crypto'
import { createAuth, createAuthPool, type Principal } from '@hourmere/auth'
import { createDb, type Db } from '@hourmere/db'
import { createTestDatabase } from '@hourmere/db/testing'
import { recurringBookingAdmissionEnabled } from '@hourmere/scheduling'
import { createFixtures } from '@hourmere/scheduling/testing'
import { describe, expect, it, vi } from 'vitest'
import { serviceContext } from './openapi.ts'
import { BookingSeriesDetail } from './routes/bookings.ts'
import { BookingSeriesCreation, BookingSeriesPreview } from './routes/public.ts'
import { type RunningServer, startServer } from './server.ts'

const bootstrap = process.env.DATABASE_URL
const publicUrl = 'http://localhost'

describe('recurring booking admission', () => {
  it('keeps admission local to services receiving the effective setting', () => {
    const db = {} as Db
    const principal: Principal = {
      kind: 'session',
      sessionId: 'session',
      user: { id: 'host', name: 'Host', email: 'host@example.test' },
      organization: { id: 'org', name: 'Org', slug: 'org', personal: true },
    }
    const enabled = serviceContext({ db, recurringBookingsEnabled: true }, principal)
    expect(recurringBookingAdmissionEnabled(enabled)).toBe(true)
    expect(recurringBookingAdmissionEnabled(serviceContext({ db }, principal))).toBe(false)
    expect(recurringBookingAdmissionEnabled()).toBe(false)
  })

  it('starts from the production entry point without any overrides', async () => {
    const stop = new Error('Stop before starting the server')
    const startup = vi.fn(async () => {
      throw stop
    })
    vi.doMock('./server.ts', () => ({ startServer: startup }))
    try {
      await expect(import('./index.ts')).rejects.toBe(stop)
      expect(startup).toHaveBeenCalledExactlyOnceWith()
    } finally {
      vi.doUnmock('./server.ts')
    }
  })

  it.skipIf(!bootstrap)(
    'admits a new series through config, then preserves its reads and management across restart',
    async () => {
      const owned = await createTestDatabase(bootstrap as string, undefined, {
        tag: 'series_switch',
      })
      const db = createDb(owned.pool)
      let web: RunningServer | undefined
      try {
        const fixtures = createFixtures(db)
        const host = await fixtures.host({ handle: 'switch-host', timeZone: 'UTC' })
        await fixtures.schedule(host.userId, { timeZone: 'UTC' })
        const secret = randomBytes(32).toString('base64url')
        const signup = { mode: 'closed', allowedDomains: [] } as const
        const pool = createAuthPool(owned.url, signup)
        const key = await (async () => {
          try {
            const auth = createAuth({
              db,
              pool,
              secret,
              signup,
              baseURL: publicUrl,
              mailer: { send: async () => {} },
            })
            return (await auth.api.createApiKey({ body: { userId: host.userId } })).key
          } finally {
            await pool.end()
          }
        })()
        const auth = { authorization: `Bearer ${key}` }
        const env = {
          DATABASE_URL: owned.url,
          BETTER_AUTH_SECRET: secret,
          PUBLIC_URL: publicUrl,
          SIGNUP: 'closed',
          HOURMERE_ROLE: 'web',
          PORT: '0',
        }
        const slug = 'intro'
        const eventPath = `/public/${host.handle}/${slug}`
        const origin = () => `http://127.0.0.1:${web?.port}/api/v1`
        const get = (path: string, headers?: Record<string, string>) =>
          fetch(`${origin()}${path}`, { headers })
        const write = (
          path: string,
          body: object,
          headers?: Record<string, string>,
          method = 'POST',
        ) =>
          fetch(`${origin()}${path}`, {
            method,
            headers: { 'content-type': 'application/json', ...headers },
            body: JSON.stringify(body),
          })
        const resume = async (value: string) => {
          await web?.close()
          web = undefined
          web = await startServer({ ...env, RECURRING_BOOKINGS_ENABLED: value })
          const instance = await get('/instance')
          expect(instance.status).toBe(200)
          expect(await instance.json()).toMatchObject({
            recurringBookingsEnabled: value === 'true',
          })
        }

        await resume('true')
        const recurrence = { timeZone: 'UTC', allowedPatterns: ['weekly'], maxOccurrences: 5 }
        const eventInput = {
          slug,
          title: 'Recurring admission test',
          durationMinutes: 30,
          recurrence,
        }
        const configured = await write('/event-types', eventInput, auth)
        expect(configured.status).toBe(201)
        const { id: eventId } = (await configured.json()) as { id: string }
        const laterCleared = await write('/event-types', { ...eventInput, slug: 'cleared' }, auth)
        expect(laterCleared.status).toBe(201)
        const { id: clearedId } = (await laterCleared.json()) as { id: string }
        expect(await (await get(eventPath)).json()).toMatchObject({ recurrence })
        let day = Temporal.Now.plainDateISO('UTC').add({ days: 7 })
        while (day.dayOfWeek > 5) day = day.add({ days: 1 })
        const input = {
          firstLocalStart: `${day}T10:00:00+00:00`,
          rule: { pattern: 'weekly', count: 5 },
        }
        const preview = await write(`${eventPath}/series-preview`, input)
        expect(preview.status).toBe(200)
        const expectedPreview = BookingSeriesPreview.parse(await preview.json())
        expect(expectedPreview.canBook).toBe(true)
        const body = {
          ...input,
          expectedPreview,
          invitee: { name: 'Booker', email: 'booker@example.test', timeZone: 'UTC' },
        }
        const idempotency = { 'idempotency-key': randomUUID() }
        const created = await write(`${eventPath}/booking-series`, body, idempotency)
        expect(created.status).toBe(201)
        const { seriesId, occurrences, manageToken } = BookingSeriesCreation.parse(
          await created.json(),
        )
        if (!manageToken) throw new Error('Expected a series management capability')
        const capability = { 'x-series-manage-token': manageToken }

        await resume('false')
        expect(await (await get(eventPath)).json()).not.toHaveProperty('recurrence')
        const event = `/event-types/${eventId}`
        expect(await (await get(event, auth)).json()).toMatchObject({ recurrence })
        const unchanged = await write(event, { recurrence, title: 'Renamed' }, auth, 'PATCH')
        expect(unchanged.status).toBe(200)
        expect(await unchanged.json()).toMatchObject({ recurrence, title: 'Renamed' })
        const changed = await write(
          event,
          { recurrence: { ...recurrence, maxOccurrences: 6 } },
          auth,
          'PATCH',
        )
        expect(changed.status).toBe(400)
        expect(await changed.json()).toMatchObject({
          error: 'recurrence_not_supported',
          field: 'recurrence',
        })
        const cleared = await write(
          `/event-types/${clearedId}`,
          { recurrence: null },
          auth,
          'PATCH',
        )
        expect(cleared.status).toBe(200)
        expect(await cleared.json()).toMatchObject({ recurrence: null })
        for (const refused of [
          await write(`${eventPath}/series-preview`, input),
          await write(`${eventPath}/booking-series`, body, { 'idempotency-key': randomUUID() }),
        ]) {
          expect(refused.status).toBe(400)
          expect(await refused.json()).toMatchObject({ error: 'recurrence_not_supported' })
        }
        const replay = await write(`${eventPath}/booking-series`, body, idempotency)
        expect(replay.status).toBe(200)
        expect(BookingSeriesCreation.parse(await replay.json())).toEqual({
          seriesId,
          occurrences,
          manageToken: null,
          replayed: true,
        })

        const allSeries = await get('/booking-series', auth)
        expect(allSeries.status).toBe(200)
        expect(await allSeries.json()).toMatchObject({ data: [{ seriesId, count: 5 }] })
        const hostDetail = await get(`/booking-series/${seriesId}`, auth)
        expect(hostDetail.status).toBe(200)
        expect(await hostDetail.json()).toMatchObject({ seriesId, access: 'host' })
        const withoutCapability = await get('/booking-series/manage')
        expect(withoutCapability.status).toBe(404)
        expect(await withoutCapability.json()).toEqual({ error: 'series_not_found' })
        const managed = async () => {
          const response = await get('/booking-series/manage', capability)
          expect(response.status).toBe(200)
          return BookingSeriesDetail.parse(await response.json())
        }
        const detail = await managed()
        expect(detail).toMatchObject({ seriesId, access: 'booker', count: 5 })
        const exported = await get(
          `/bookings/export.csv?from=${day}T00:00:00Z&to=${day.add({ weeks: 5 })}T00:00:00Z`,
          auth,
        )
        expect(exported.status).toBe(200)
        expect(await exported.text()).toContain(`${seriesId},5`)

        const [ordinary, member, third, fourth] = occurrences
        if (!ordinary || !member || !third || !fourth) throw new Error('Expected series members')
        const later = (start: string) => Temporal.Instant.from(start).add({ hours: 1 }).toString()
        const move = await write(
          '/bookings/manage/reschedule',
          {
            ordinal: member.ordinal,
            expectedRevision: detail.revision,
            start: later(member.start),
          },
          capability,
        )
        expect(move.status).toBe(200)
        expect(await move.json()).toMatchObject({
          booking: { series: { id: seriesId, ordinal: member.ordinal, count: 5 } },
          manageToken: null,
        })
        const reschedule = await write(
          `/bookings/${ordinary.bookingId}/reschedule`,
          { start: later(ordinary.start) },
          auth,
        )
        expect(reschedule.status).toBe(200)
        const { booking: successor } = (await reschedule.json()) as { booking: { id: string } }
        const cancel = await write(`/bookings/${successor.id}/cancel`, {}, auth)
        expect(cancel.status).toBe(200)
        expect(await cancel.json()).toMatchObject({ id: successor.id, status: 'cancelled' })
        const single = await write(
          '/bookings/manage/cancel',
          {
            ordinal: third.ordinal,
            expectedRevision: (await managed()).revision,
          },
          capability,
        )
        expect(single.status).toBe(200)
        expect(await single.json()).toMatchObject({ id: third.bookingId, status: 'cancelled' })
        const tail = await write(
          '/booking-series/manage/cancel',
          {
            scope: 'following',
            fromOrdinal: fourth.ordinal,
            expectedRevision: (await managed()).revision,
          },
          { ...capability, 'idempotency-key': randomUUID() },
        )
        expect(tail.status).toBe(200)
        expect(await tail.json()).toMatchObject({ affected: [{ ordinal: 4 }, { ordinal: 5 }] })
        const all = await write(
          `/booking-series/${seriesId}/cancel`,
          {
            scope: 'all',
            expectedRevision: (await managed()).revision,
          },
          { ...auth, 'idempotency-key': randomUUID() },
        )
        expect(all.status).toBe(200)
        expect(await all.json()).toMatchObject({ affected: [{ ordinal: member.ordinal }] })

        await resume('true')
        expect(await (await get(eventPath)).json()).toMatchObject({ recurrence })
      } finally {
        try {
          await web?.close()
        } finally {
          await owned.drop()
        }
      }
    },
    60_000,
  )
})
