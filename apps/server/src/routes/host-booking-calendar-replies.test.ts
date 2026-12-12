import { createHash, randomBytes, randomUUID } from 'node:crypto'
import type { z } from '@hono/zod-openapi'
import type { Principal } from '@hourmere/auth'
import { calendarReplyEligibilityAtCreation, createDb, type Db } from '@hourmere/db'
import { createTestDatabase, type TestDatabase } from '@hourmere/db/testing'
import { createFixtures, createTestTeam, createTestUser } from '@hourmere/scheduling/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../app.ts'
import { bookingRoutes, HostBooking } from './bookings.ts'
import { teamBookingRoutes } from './team-bookings.ts'
import { PUBLIC_URL, syntheticSessionCookie } from './test-app.ts'

const serverUrl = process.env.DATABASE_URL
const now = () => Temporal.Instant.from('2026-11-01T12:00:00Z')
const dtstamp = '2026-11-02T12:34:56.000Z'
const repliedAt = '2026-11-02T12:35:00.000Z'
const bookerToken = randomBytes(32).toString('base64url')
const guestToken = randomBytes(32).toString('base64url')
const hash = (token: string) => createHash('sha256').update(token).digest()

describe.skipIf(!serverUrl)('host booking calendar replies over REST', () => {
  let owned: TestDatabase
  let db: Db
  let bookingId: string
  let host: Awaited<ReturnType<typeof createTestUser>>
  let team: Awaited<ReturnType<typeof createTestTeam>>
  let on: ReturnType<typeof createApp>
  let off: ReturnType<typeof createApp>
  const principals = new Map<string, Principal>()
  const expectedReplies = {
    Booker: { status: 'accepted', repliedAt },
    Guest: { status: 'declined', repliedAt },
    Tentative: { status: 'tentative', repliedAt },
    Waiting: null,
  }

  beforeAll(async () => {
    owned = await createTestDatabase(serverUrl as string, undefined, { tag: 'host_rsvp' })
    db = createDb(owned.pool)
    host = await createTestUser(db, 'Host')
    const admin = await createTestUser(db, 'Team administrator')
    const booker = await createTestUser(db, 'Booker')
    const guest = await createTestUser(db, 'Guest')
    team = await createTestTeam(db, [
      { user: host, role: 'member' },
      { user: admin, role: 'owner' },
      { user: booker, role: 'member' },
      { user: guest, role: 'member' },
    ])
    principals.set('host', team.as(host))
    principals.set('other-space', host.principal)
    principals.set('booker', team.as(booker))
    principals.set('guest', team.as(guest))
    const session = await db
      .insertInto('auth.session')
      .values({
        userId: admin.id,
        token: randomUUID(),
        activeOrganizationId: team.id,
        expiresAt: new Date(Date.now() + 3_600_000),
        updatedAt: new Date(),
      })
      .returning('id')
      .executeTakeFirstOrThrow()
    principals.set('admin', { ...team.as(admin), kind: 'session', sessionId: session.id })

    bookingId = await createFixtures(db).booking(
      team.id,
      [host.id],
      '2026-11-04T09:00:00Z',
      '2026-11-04T09:30:00Z',
      { attendee: null },
    )
    await db
      .updateTable('bookings')
      .set({
        ...calendarReplyEligibilityAtCreation(randomBytes(32).toString('hex')),
        manage_token_hash: hash(bookerToken),
      })
      .where('id', '=', bookingId)
      .execute()
    const inviteeId = randomUUID()
    const guestId = randomUUID()
    const tentativeId = randomUUID()
    await db
      .insertInto('booking_attendees')
      .values(
        [
          { id: inviteeId, name: booker.name, email: booker.email, is_booker: true },
          { id: guestId, name: guest.name, email: guest.email, is_booker: false },
          { id: tentativeId, name: 'Tentative', email: 'tentative@example.test', is_booker: false },
          { name: 'Waiting', email: 'waiting@example.test', is_booker: false },
        ].map((attendee) => ({ ...attendee, booking_id: bookingId, time_zone: 'UTC' })),
      )
      .execute()
    await db
      .insertInto('booking_attendee_replies')
      .values(
        [
          { attendee_id: inviteeId, partstat: 'ACCEPTED' },
          { attendee_id: guestId, partstat: 'DECLINED' },
          { attendee_id: tentativeId, partstat: 'TENTATIVE' },
        ].map((reply) => ({
          ...reply,
          organization_id: team.id,
          booking_root_id: bookingId,
          booking_id: bookingId,
          sequence: 0,
          dtstamp,
          received_at: repliedAt,
        })),
      )
      .execute()
    await db
      .insertInto('booking_notifications')
      .values({
        booking_id: bookingId,
        kind: 'confirmed',
        recipient: `attendee:${guestId}`,
        manage_token_hash: hash(guestToken),
        outcome: 'sent',
      })
      .execute()

    function application(calendarRepliesEnabled?: boolean) {
      return createApp({
        publicUrl: PUBLIC_URL,
        checkDb: async () => {},
        authHandler: async () => new Response(null, { status: 404 }),
        resolveCaller: async (headers) => {
          const bearer = headers.get('authorization')?.slice('Bearer '.length)
          const key = headers.get('cookie') === syntheticSessionCookie('admin') ? 'admin' : bearer
          const principal = key === undefined ? undefined : principals.get(key)
          return principal
            ? { ok: true, principal, setCookie: [] }
            : { ok: false, error: 'unauthorized', setCookie: [] }
        },
        calendarRepliesEnabled,
        routes: [bookingRoutes({ db, now }), teamBookingRoutes({ db, now })],
      })
    }
    on = application(true)
    off = application()
  })

  afterAll(async () => {
    await owned?.drop()
  })

  const read = (app: ReturnType<typeof createApp>, credential = 'host', id = bookingId) =>
    app.request(`/api/v1/bookings/${id}`, {
      headers: { authorization: `Bearer ${credential}` },
    })

  it('returns only the normalized status and reply time of each attendee to the current host', async () => {
    const response = await read(on)
    expect(response.status).toBe(200)
    const body = (await response.json()) as z.infer<typeof HostBooking>
    expect(HostBooking.safeParse(body).success).toBe(true)
    expect(body.calendarRepliesEnabled).toBe(true)
    expect(
      Object.fromEntries(body.attendees.map(({ name, calendarReply }) => [name, calendarReply])),
    ).toEqual(expectedReplies)
  })

  it('returns null replies while disabled even if the booking has state', async () => {
    const response = await read(off)
    expect(response.status).toBe(200)
    const body = HostBooking.parse(await response.json())
    expect(body.calendarRepliesEnabled).toBeUndefined()
    expect(body.attendees.map((attendee) => attendee.calendarReply)).toEqual([
      null,
      null,
      null,
      null,
    ])
  })

  it('keeps replies out of lists, booker and guest links, team-admin views and wrong-space reads', async () => {
    for (const key of ['booker', 'guest', 'other-space']) {
      const response = await read(on, key)
      expect(response.status).toBe(404)
      expect(await response.json()).toMatchObject({ error: 'booking_not_found' })
    }

    const anonymous = await on.request(`/api/v1/bookings/${bookingId}`)
    expect(anonymous.status).toBe(401)
    const adminCookie = { cookie: syntheticSessionCookie('admin') }
    const adminHostRead = await on.request(`/api/v1/bookings/${bookingId}`, {
      headers: adminCookie,
    })
    expect(adminHostRead.status).toBe(404)

    const list = await on.request('/api/v1/bookings', { headers: { authorization: 'Bearer host' } })
    expect(list.status).toBe(200)
    const data = await list.json()
    expect(data).toMatchObject({ data: [{ id: bookingId }] })
    expect(JSON.stringify(data)).not.toContain('calendarReply')

    const teamDetail = await on.request(`/api/v1/team/bookings/${bookingId}`, {
      headers: adminCookie,
    })
    expect(teamDetail.status).toBe(200)
    expect(await teamDetail.text()).not.toContain('calendarReply')

    for (const token of [bookerToken, guestToken]) {
      const response = await on.request('/api/v1/bookings/manage', {
        headers: { 'x-manage-token': token },
      })
      expect(response.status).toBe(200)
      expect(await response.text()).not.toContain('calendarReply')
    }
  })

  it('rechecks host membership and assignment when deciding who can see the response', async () => {
    const formerHost = await createTestUser(db, 'Former host')
    const currentHost = await createTestUser(db, 'Replacement host')
    const formerTeam = await createTestTeam(db, [
      { user: formerHost, role: 'member' },
      { user: currentHost, role: 'owner' },
    ])
    const formerBooking = await createFixtures(db).booking(
      formerTeam.id,
      [formerHost.id],
      '2026-11-04T10:00:00Z',
      '2026-11-04T10:30:00Z',
    )
    await db
      .updateTable('bookings')
      .set(calendarReplyEligibilityAtCreation(randomBytes(32).toString('hex')))
      .where('id', '=', formerBooking)
      .execute()
    const attendee = await db
      .selectFrom('booking_attendees')
      .select('id')
      .where('booking_id', '=', formerBooking)
      .executeTakeFirstOrThrow()
    await db
      .insertInto('booking_attendee_replies')
      .values({
        attendee_id: attendee.id,
        partstat: 'DECLINED',
        organization_id: formerTeam.id,
        booking_root_id: formerBooking,
        booking_id: formerBooking,
        sequence: 0,
        dtstamp,
        received_at: repliedAt,
      })
      .execute()
    principals.set('former-host', formerTeam.as(formerHost))
    principals.set('replacement-host', formerTeam.as(currentHost))
    expect(await (await read(on, 'former-host', formerBooking)).json()).toMatchObject({
      calendarRepliesEnabled: true,
      attendees: [{ calendarReply: { status: 'declined', repliedAt } }],
    })

    expect((await read(on, 'replacement-host', formerBooking)).status).toBe(404)
    await db
      .deleteFrom('auth.member')
      .where('organizationId', '=', formerTeam.id)
      .where('userId', '=', formerHost.id)
      .execute()
    const response = await read(on, 'former-host', formerBooking)
    expect(response.status).toBe(200)
    const body = HostBooking.parse(await response.json())
    expect(body.calendarRepliesEnabled).toBeUndefined()
    expect(body.attendees.map((attendee) => attendee.calendarReply)).toEqual([null])

    await db
      .updateTable('booking_hosts')
      .set({ user_id: currentHost.id })
      .where('booking_id', '=', formerBooking)
      .execute()
    expect((await read(on, 'former-host', formerBooking)).status).toBe(404)
    expect(await (await read(on, 'replacement-host', formerBooking)).json()).toMatchObject({
      calendarRepliesEnabled: true,
      attendees: [{ calendarReply: { status: 'declined', repliedAt } }],
    })
  })
})
