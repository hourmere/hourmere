import '@hono/zod-openapi'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { createDb, type Db } from '@hourmere/db'
import { createTestDatabase, type TestDatabase } from '@hourmere/db/testing'
import {
  createPublicBookingSeries,
  previewPublicBookingSeries,
  rescheduleManagedBooking,
} from '@hourmere/scheduling'
import { createFixtures } from '@hourmere/scheduling/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { bookingRoutes, ManagedBooking } from './bookings.ts'
import { productApp } from './test-app.ts'

const serverUrl = process.env.DATABASE_URL
const now = () => Temporal.Instant.from('2027-03-01T00:00Z')
const path = '/api/v1/bookings/manage'
const slotStart = '2027-03-09T11:00:00.000Z'
const slotEnd = '2027-03-09T11:30:00.000Z'
const slotsPath = `${path}/slots?start=${slotStart}&end=${slotEnd}`
const readPaths = [`${path}?ordinal=2`, `${slotsPath}&ordinal=2`]
const header = (token: string) => ({ 'x-series-manage-token': token })
const newToken = () => randomBytes(32).toString('base64url')
const hash = (token: string) => createHash('sha256').update(token).digest()
const guest = { name: 'Recipient', email: 'guest@example.test' }
const sibling = { name: 'Other guest', email: 'sibling@example.test' }
const invitee = { name: 'Primary booker', email: 'booker@example.test', timeZone: 'UTC' }
const phone = '+12025550123'

it('charges series mode to the same per-address budget as an ordinary read on each route', async () => {
  const db = {} as Db
  const limit = { limit: 1, windowSeconds: 60 }
  const app = productApp(db, undefined, [
    bookingRoutes({ db, rateLimits: { manage: limit, slots: limit } }),
  ])
  const address = { incoming: { socket: { remoteAddress: '192.0.2.21' } } }
  for (const url of readPaths) {
    const mixed = await app.request(
      url,
      {
        headers: { ...header(newToken()), 'x-manage-token': newToken() },
      },
      address,
    )
    expect(mixed.status).toBe(400)
    const ordinary = await app.request(url, undefined, address)
    expect(ordinary.status).toBe(429)
    expect(ordinary.headers.get('retry-after')).toMatch(/^\d+$/)
    expect(await ordinary.json()).toEqual({ error: 'rate_limited' })
  }
})

describe.skipIf(!serverUrl)('series-mode member reads on PostgreSQL', () => {
  let owned: TestDatabase
  let db: Db
  let hostId: string
  let orgId: string
  let rootId: string
  let movedId: string
  let otherId: string
  let bookerToken: string
  let otherToken: string
  const guestToken = newToken()
  const app = () => productApp(db, undefined, [bookingRoutes({ db, now })])

  beforeAll(async () => {
    owned = await createTestDatabase(serverUrl as string, undefined, { tag: 'member_read_rest' })
    db = createDb(owned.pool)
    const fixtures = createFixtures(db)
    const host = await fixtures.host({ timeZone: 'UTC' })
    hostId = host.userId
    orgId = host.organizationId
    await fixtures.schedule(hostId, { timeZone: 'UTC' })
    const slug = 'member-read'
    const eventId = await fixtures.eventType(orgId, hostId, {
      slug,
      allowGuests: true,
      location: { kind: 'phone', askInvitee: true },
    })
    await db
      .updateTable('event_types')
      .set({
        recurrence: JSON.stringify({
          timeZone: 'UTC',
          allowedPatterns: ['weekly'],
          maxOccurrences: 3,
        }),
      })
      .where('id', '=', eventId)
      .execute()
    const admission = { db, now, recurringBookingsEnabled: true }
    async function book(hour: string, count: number) {
      const selector = {
        handle: host.handle,
        slug,
        firstLocalStart: `2027-03-02T${hour}:00+00:00`,
        rule: { pattern: 'weekly', count },
      }
      const expectedPreview = await previewPublicBookingSeries(admission, selector)
      return createPublicBookingSeries(
        admission,
        {
          ...selector,
          expectedPreview,
          idempotencyKey: randomUUID(),
          invitee,
          inviteePhone: phone,
          guests: [guest, sibling],
        },
        { actorDigest: hash('member-reads'), recurringBookingsEnabled: true },
      )
    }
    const series = await book('09', 2)
    const other = await book('10', 3)
    const root = series.occurrences[0]
    const second = series.occurrences[1]
    const otherSecond = other.occurrences[1]
    if (!root || !second || !otherSecond || !series.manageToken || !other.manageToken) {
      throw new Error('Missing test series member or creation capability')
    }
    rootId = root.bookingId
    otherId = otherSecond.bookingId
    bookerToken = series.manageToken
    otherToken = other.manageToken
    const recipient = await db
      .selectFrom('booking_attendees')
      .select('id')
      .where('booking_id', '=', rootId)
      .where('email', '=', guest.email)
      .executeTakeFirstOrThrow()
    await db
      .insertInto('booking_series_notifications')
      .values({
        organization_id: orgId,
        series_id: series.seriesId,
        recipient_role: 'guest',
        recipient_id: recipient.id,
        kind: 'confirmation',
        row_type: 'receipt',
        sequence: 1,
        outcome: 'delivered',
        sent_at: now().toString(),
        capability_scope: 'read',
        manage_token_hash: hash(guestToken),
        reported_ordinals: [1, 2],
        reported_link_states: ['no_conference', 'no_conference'],
      })
      .execute()
    const moved = await rescheduleManagedBooking(
      { db, now },
      { seriesManageToken: bookerToken, ordinal: 2, expectedRevision: '1' },
      { start: Temporal.Instant.from(slotStart) },
    )
    movedId = moved.booking.id
    await db
      .updateTable('bookings')
      .set({ responses: JSON.stringify({ topic: 'Private answer' }) })
      .where('id', '=', movedId)
      .execute()
  })

  afterAll(async () => {
    await owned?.drop()
  })

  it('follows the current member within the authorized series for detail and slots', async () => {
    const api = app()
    for (const [token, id, slots] of [
      [bookerToken, movedId, [{ start: slotStart, end: slotEnd }]],
      [otherToken, otherId, []],
    ] as const) {
      const member = await api.request(`${path}?ordinal=2`, { headers: header(token) })
      expect(member.status).toBe(200)
      expect(member.headers.get('cache-control')).toBe('no-store')
      const body = await member.text()
      expect(body.includes(token)).toBe(false)
      expect(JSON.parse(body)).toMatchObject({ id, status: 'confirmed' })
      const times = await api.request(`${slotsPath}&ordinal=2`, { headers: header(token) })
      expect(times.status).toBe(200)
      expect(await times.json()).toMatchObject({ data: slots })
    }
    const guestSlots = await api.request(`${slotsPath}&ordinal=2`, { headers: header(guestToken) })
    expect(guestSlots.status).toBe(404)
    expect(await guestSlots.json()).toEqual({
      error: 'booking_not_found',
      message: 'No such booking',
    })
    const long = await api.request(
      `${path}/slots?ordinal=2&start=${slotStart}&end=2027-06-09T11:00:00.000Z`,
      {
        headers: header(bookerToken),
      },
    )
    expect(long.status).toBe(400)
    expect(await long.json()).toMatchObject({ error: 'range_too_long' })
  })

  it('reads slot availability and the selected member across a concurrent move in one snapshot', async () => {
    // This third ordinal belongs only to the second series and is unused by the other tests.
    const start = '2027-03-16T12:00:00.000Z'
    const end = '2027-03-16T12:30:00.000Z'
    let moved = false
    const observed = db.withPlugin({
      transformQuery: ({ node }) => node,
      async transformResult({ result }) {
        if (
          !moved &&
          result.rows.some(
            (row) => 'series_id' in row && 'occurrence_id' in row && 'booking_id' in row,
          )
        ) {
          moved = true
          // Commit through a second connection after the selector read returned its predecessor.
          await rescheduleManagedBooking(
            { db, now },
            { seriesManageToken: otherToken, ordinal: 3, expectedRevision: '1' },
            { start: Temporal.Instant.from(start) },
          )
        }
        return result
      },
    })
    const api = productApp(observed, undefined, [bookingRoutes({ db: observed, now })])
    const response = await api.request(`${path}/slots?ordinal=3&start=${start}&end=${end}`, {
      headers: header(otherToken),
    })
    expect(moved).toBe(true)
    expect(response.status).toBe(200)
    // It was free before the move. Afterwards it belongs to the selected member itself.
    expect(await response.json()).toEqual({ data: [{ start, end }] })
  })

  it('returns the same 404 for missing, unknown and inaccessible selectors on both routes', async () => {
    const api = app()
    for (const [url, separator] of [
      [path, '?'],
      [slotsPath, '&'],
    ] as const) {
      const missing = await api.request(url)
      expect(missing.status).toBe(404)
      const body = await missing.text()
      expect(JSON.parse(body)).toMatchObject({ error: 'booking_not_found' })
      const queryOnly = await api.request(
        `${url}${separator}ordinal=2&seriesManageToken=query-only-sentinel`,
      )
      expect(queryOnly.status).toBe(404)
      expect(await queryOnly.text()).toBe(body)
      if (url === slotsPath) {
        const malformedRange = await api.request(`${path}/slots?ordinal=2&start=invalid`, {
          headers: header(newToken()),
        })
        expect(malformedRange.status).toBe(404)
        expect(await malformedRange.text()).toBe(body)
      }
      const both = await api.request(`${url}${separator}ordinal=2`, {
        headers: { ...header(bookerToken), 'x-manage-token': newToken() },
      })
      expect(both.status).toBe(400)
      expect(await both.json()).toMatchObject({ error: 'invalid_request' })
      // Ordinal 3 exists in the other series. Its existence grants this token no access.
      for (const [ordinal, token] of [
        ['', bookerToken],
        ['ordinal=bad', bookerToken],
        ['ordinal=1&ordinal=2', bookerToken],
        ['ordinal=3', bookerToken],
        ['ordinal=2', newToken()],
        ['ordinal=2', 'malformed'],
      ] as const) {
        const response = await api.request(`${url}${separator}${ordinal}`, {
          headers: header(token),
        })
        expect(response.status).toBe(404)
        expect(await response.text()).toBe(body)
      }
    }
  })

  it('projects phone, Teams links and conference failure by recipient role', async () => {
    const api = app()
    async function read(ordinal: number, token: string) {
      const response = await api.request(`${path}?ordinal=${ordinal}`, { headers: header(token) })
      expect(response.status).toBe(200)
      const body = (await response.json()) as Record<string, unknown>
      expect(ManagedBooking.safeParse(body).success).toBe(true)
      return body
    }
    const own = await read(2, guestToken)
    expect(own.attendees).toMatchObject([{ ...guest, isBooker: false }])
    expect(own.responses).toEqual({})
    expect(own.location).toEqual({ kind: 'phone' })
    for (const privateValue of [
      invitee.email,
      sibling.email,
      sibling.name,
      phone,
      'Private answer',
    ]) {
      expect(JSON.stringify(own).includes(privateValue)).toBe(false)
    }
    expect(await read(2, bookerToken)).toMatchObject({
      location: { kind: 'phone', number: phone },
      responses: { topic: 'Private answer' },
    })

    const { calendarId } = await createFixtures(db).calendarBusy(hostId, [], {
      checkConflicts: false,
    })
    const teamsUrl = `https://teams.microsoft.com/l/meetup-join/${rootId}/0`
    await db
      .updateTable('bookings')
      .set({ location: JSON.stringify({ kind: 'microsoft_teams' }) })
      .where('id', '=', rootId)
      .execute()
    await db
      .insertInto('booking_calendar_targets')
      .values({
        root_booking_id: rootId,
        user_id: hostId,
        calendar_id: calendarId,
        microsoft_writeback: JSON.stringify({
          status: 'succeeded',
          teamsStatus: 'ready',
          mappedBookingId: rootId,
          teamsJoinUrl: teamsUrl,
        }),
      })
      .execute()
    expect(await read(1, bookerToken)).toMatchObject({
      linkState: 'ready',
      location: { url: teamsUrl },
    })
    const guestTeams = await read(1, guestToken)
    expect(guestTeams.linkState).toBe('ready')
    expect(guestTeams.location).toEqual({ kind: 'microsoft_teams' })
    expect(JSON.stringify(guestTeams).includes(teamsUrl)).toBe(false)

    const meetUrl = `https://meet.google.com/${movedId}`
    await db
      .updateTable('bookings')
      .set({
        location: JSON.stringify({ kind: 'google_meet', autoCreate: true, url: meetUrl }),
      })
      .where('id', '=', movedId)
      .execute()
    await db
      .insertInto('booking_conferences')
      .values({
        root_booking_id: movedId,
        booking_id: movedId,
        organization_id: orgId,
        organizer_user_id: hostId,
        revision: 1,
        applied_revision: 1,
        state: 'ready',
      })
      .execute()
    expect(await read(2, guestToken)).toMatchObject({
      linkState: 'ready',
      location: { url: meetUrl },
    })
    await db
      .updateTable('booking_conferences')
      .set({ state: 'failed', applied_revision: null })
      .where('booking_id', '=', movedId)
      .execute()
    expect(await read(2, bookerToken)).toMatchObject({ linkState: 'failed' })
    const failed = await read(2, guestToken)
    expect(failed.linkState).toBe('none')
    expect(JSON.stringify(failed)).not.toContain('failed')
    expect(JSON.stringify(failed)).not.toContain(meetUrl)
  })

  it('denies guest writes and checks retained membership on the current booking for both reads', async () => {
    const api = app()
    for (const [action, body] of [
      ['cancel', { ordinal: 2, expectedRevision: '2' }],
      ['reschedule', { start: slotStart, ordinal: 2, expectedRevision: '2' }],
    ] as const) {
      const response = await api.request(`${path}/${action}`, {
        method: 'POST',
        headers: { ...header(guestToken), 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      expect(response.status).toBe(404)
      expect(await response.json()).toMatchObject({ error: 'booking_not_found' })
    }
    const removed = await db
      .deleteFrom('booking_attendees')
      .where('booking_id', '=', movedId)
      .where('email', '=', guest.email)
      .returningAll()
      .executeTakeFirstOrThrow()
    try {
      for (const url of readPaths) {
        const missing = await api.request(url)
        const revoked = await api.request(url, { headers: header(guestToken) })
        expect(revoked.status).toBe(404)
        expect(await revoked.text()).toBe(await missing.text())
        expect((await api.request(url, { headers: header(bookerToken) })).status).toBe(200)
      }
    } finally {
      await db.insertInto('booking_attendees').values(removed).execute()
    }
  })
})
