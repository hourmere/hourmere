import { randomBytes, randomUUID } from 'node:crypto'
import { advanceBookingDomain, rotateBookingDomain } from '@hourmere/db/booking-domains'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDomainTest, version } from './custom-domain-testing.ts'
import {
  BookingSeriesCreation,
  BookingSeriesPreview,
  PublicBookingResult,
} from './routes/public.ts'

const invitee = { name: 'Booker', email: 'booker@example.test', timeZone: 'UTC' }
const start = '2027-03-02T09:00:00Z'

async function stale(response: Response) {
  expect(response.status).toBe(404)
  expect(response.headers.get('x-hourmere-frame-invalid')).toBe('1')
  expect(response.headers.get('cache-control')).toBe('no-store')
  expect(await response.text()).toBe('')
}

describe.skipIf(!process.env.DATABASE_URL)('custom domain booking flows', () => {
  let test: Awaited<ReturnType<typeof createDomainTest>>
  let now = Temporal.Instant.from('2027-03-01T00:00:00Z')
  beforeAll(async () => {
    test = await createDomainTest('self-hosted', () => now)
  })
  afterAll(async () => {
    await test?.fixture.drop()
  })

  async function setup(slug: string, team = false) {
    const { f, db, bind, context, afterAdmissionOnce } = test
    const host = await f.host({ timeZone: 'UTC' })
    await f.schedule(host.userId, { timeZone: 'UTC' })
    const teamSlug = `Studio-${slug}`
    const organizationId = team ? await f.organization(teamSlug) : host.organizationId
    if (team) await f.member(host.userId, organizationId, 'owner')
    const eventId = await f.eventType(organizationId, team ? null : host.userId, {
      slug,
      hosts: [{ userId: host.userId }],
    })
    const name = `meet.${slug}.org`
    let claim = await bind(organizationId, name)
    const path = team ? `/team/${teamSlug}/${slug}` : `/${host.handle}/${slug}`
    // Keep the same active name, owner and event. Only the generation changes.
    function rotateAfterAdmission() {
      afterAdmissionOnce(async () => {
        claim = await db.transaction().execute(async (trx) => {
          const staged = await rotateBookingDomain(trx, version(claim), {
            generation: randomUUID(),
            challengeDigest: randomBytes(32).toString('hex'),
          })
          return advanceBookingDomain(trx, version(staged), { type: 'promote' })
        })
      })
    }
    return {
      eventId,
      base: `/api/v1/public${path.replace(/^\/team\//, '/teams/')}`,
      frame: () => context(name, path),
      rotateAfterAdmission,
    }
  }

  it('checks the live generation even on an early group seat replay', async () => {
    const { db, request } = test
    const { eventId, base, frame, rotateAfterAdmission } = await setup('class')
    await db
      .updateTable('event_types')
      .set({ booking_mode: 'group', group_capacity: 2 })
      .where('id', '=', eventId)
      .execute()
    const token = await frame()
    const headers = { 'idempotency-key': randomUUID() }
    const book = () => request(`${base}/bookings`, token, { start, invitee }, headers)
    const created = await book()
    expect(created.status).toBe(201)
    const { booking, manageToken } = PublicBookingResult.parse(await created.json())
    expect(booking).toMatchObject({ eventTypeId: eventId, isGroupSeat: true })
    expect(booking).not.toHaveProperty('groupSlotId')
    expect(manageToken).toBeTruthy()
    const replay = await book()
    expect(replay.status).toBe(200)
    expect(await replay.json()).toMatchObject({ booking: { id: booking.id }, manageToken: null })
    rotateAfterAdmission()
    await stale(await book())
    expect(
      await db.selectFrom('bookings').select('id').where('event_type_id', '=', eventId).execute(),
    ).toEqual([{ id: booking.id }])
  })

  it('pins team series previews, creation and receipt replays to the admitted binding', async () => {
    const { db, request } = test
    const { eventId, base, frame, rotateAfterAdmission } = await setup('lessons', true)
    await db
      .updateTable('event_types')
      .set({
        recurrence: JSON.stringify({
          timeZone: 'UTC',
          allowedPatterns: ['weekly'],
          maxOccurrences: 2,
        }),
        recurrence_revision: 1,
      })
      .where('id', '=', eventId)
      .execute()
    const input = {
      firstLocalStart: '2027-03-02T09:00:00+00:00',
      rule: { pattern: 'weekly', count: 2 },
    }
    const preview = (token?: string) => request(`${base}/series-preview`, token, input)
    rotateAfterAdmission()
    await stale(await preview(await frame()))
    const token = await frame()
    const response = await preview(token)
    expect(response.status).toBe(200)
    const expectedPreview = BookingSeriesPreview.parse(await response.json())
    expect(expectedPreview.canBook).toBe(true)
    expect(await (await preview()).json()).toEqual(expectedPreview)
    const headers = { 'idempotency-key': randomUUID() }
    const book = () =>
      request(`${base}/booking-series`, token, { ...input, invitee, expectedPreview }, headers)
    const created = await book()
    expect(created.status).toBe(201)
    const result = BookingSeriesCreation.parse(await created.json())
    expect(result.manageToken).toBeTruthy()
    expect(result.occurrences).toHaveLength(2)
    const replay = await book()
    expect(replay.status).toBe(200)
    expect(await replay.json()).toEqual({ ...result, replayed: true, manageToken: null })
    rotateAfterAdmission()
    await stale(await book())
  })

  it('denies stale waitlist joins and resends before debiting budgets or queuing mail', async () => {
    const { db, request } = test
    const { eventId, base, frame, rotateAfterAdmission } = await setup('auditions', true)
    await db
      .updateTable('event_types')
      .set({ waitlist_enabled: true })
      .where('id', '=', eventId)
      .execute()
    const { email } = invitee
    const preferredWindow = {
      start: '2027-03-06T09:00:00Z',
      end: '2027-03-06T10:00:00Z',
      timeZone: 'UTC',
    }
    const join = (token: string) =>
      request(`${base}/waitlist`, token, { email, preferredWindow, consent: true })
    const resend = (token: string) => request(`${base}/waitlist/resend`, token, { email })
    const debits = () =>
      db
        .selectFrom('waitlist_verification_requests')
        .select('id')
        .where('event_type_id', '=', eventId)
        .execute()
    rotateAfterAdmission()
    await stale(await join(await frame()))
    expect(await debits()).toHaveLength(0)
    const token = await frame()
    const joined = await join(token)
    expect(joined.status).toBe(202)
    expect(await joined.json()).toEqual({ accepted: true })
    now = now.add({ minutes: 16 })
    rotateAfterAdmission()
    await stale(await resend(token))
    expect(await debits()).toHaveLength(1)
    const sent = await resend(await frame())
    expect(sent.status).toBe(202)
    expect(await sent.json()).toEqual({ accepted: true })
    expect(await debits()).toHaveLength(2)
    expect(
      await db
        .selectFrom('waitlist_verification_outbox as o')
        .innerJoin('waitlist_entries as e', 'e.id', 'o.entry_id')
        .select(['o.generation', 'o.state'])
        .where('e.event_type_id', '=', eventId)
        .orderBy('o.generation')
        .execute(),
    ).toEqual([
      { generation: 1, state: 'superseded' },
      { generation: 2, state: 'pending' },
    ])
  })
})
