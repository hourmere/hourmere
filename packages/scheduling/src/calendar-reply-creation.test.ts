import { createHash, randomUUID } from 'node:crypto'
import { createDb, type Db } from '@hourmere/db'
import { createTestDatabase, type TestDatabase } from '@hourmere/db/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createPublicBooking, rescheduleManagedBooking } from './bookings.ts'
import {
  openCalendarReplyOrganizer,
  stagedCalendarReplyOrganizer,
} from './calendar-reply-organizer.ts'
import { derivePurposeKey, sealSecret } from './sealed-secret.ts'
import { createFixtures } from './testing.ts'

const databaseUrl = process.env.DATABASE_URL
const now = () => Temporal.Instant.from('2026-11-01T00:00Z')
const start = Temporal.Instant.from('2026-11-02T09:00Z')
const calendarReplyOrganizer = {
  domain: 'replies.example.test',
  localPart: 'rsvp+booking',
  secret: 'synthetic-calendar-reply-creation-secret',
}

it('preserves a previously sealed base64url organizer and its outbound digest', () => {
  const { secret, domain, localPart } = calendarReplyOrganizer
  const scope = { organizationId: 'organization', bookingRootId: 'booking' }
  const aad = Buffer.from(
    JSON.stringify([scope.organizationId, scope.bookingRootId, localPart, domain]),
  )
  const key = derivePurposeKey(secret, 'hourmere/calendar-replies', 'outbound-organizer')
  const oldToken = 'AaBbCcDdEeFfGgHhIiJjKQ'
  const ciphertext = sealSecret(key, aad, oldToken).toString('base64url')
  expect(
    openCalendarReplyOrganizer(secret, scope, `crsv1::${localPart}+${ciphertext}@${domain}`),
  ).toEqual({
    address: `${localPart}+${oldToken}@${domain}`,
    tokenDigest: createHash('sha256').update(oldToken).digest('hex'),
  })
})

describe.skipIf(!databaseUrl)('calendar reply eligibility at booking creation', () => {
  let owned: TestDatabase
  let db: Db

  beforeAll(async () => {
    owned = await createTestDatabase(databaseUrl as string)
    db = createDb(owned.pool)
  })

  afterAll(async () => {
    await owned?.drop()
  })

  async function setup(group = false) {
    const fixtures = createFixtures(db)
    const host = await fixtures.host({ timeZone: 'UTC' })
    await fixtures.schedule(host.userId, { timeZone: 'UTC' })
    const slug = 'appointment'
    const eventTypeId = await fixtures.eventType(host.organizationId, host.userId, { slug })
    if (group) {
      await db
        .updateTable('event_types')
        .set({ booking_mode: 'group', group_capacity: 2 })
        .where('id', '=', eventTypeId)
        .execute()
    }
    const context = { db, now }
    const input = {
      handle: host.handle,
      slug,
      start,
      invitee: { name: 'Invitee', email: 'invitee@example.test', timeZone: 'UTC' },
      idempotencyKey: randomUUID(),
    }
    return { context, input }
  }

  function bookingRow(id: string) {
    return db.selectFrom('bookings').selectAll().where('id', '=', id).executeTakeFirstOrThrow()
  }

  it('preserves ineligibility when an existing root is replayed after enablement', async () => {
    const { context, input } = await setup()
    const old = await createPublicBooking(context, input)
    const replay = await createPublicBooking({ ...context, calendarReplyOrganizer }, input)
    expect(replay).toMatchObject({ booking: { id: old.booking.id }, replayed: true })
    const row = await bookingRow(old.booking.id)
    expect(row).toMatchObject({
      calendar_reply_eligible: false,
      calendar_reply_token_digest: null,
    })
    expect(stagedCalendarReplyOrganizer(row.notification_snapshot)).toBeUndefined()
  })

  it('stores the lookup digest and a root-bound encrypted alias, and keeps eligibility on the root', async () => {
    const { context, input } = await setup()
    const enabled = { ...context, calendarReplyOrganizer }
    const result = await createPublicBooking(enabled, input)
    const row = await bookingRow(result.booking.id)
    expect(row.calendar_reply_eligible).toBe(true)
    expect(row.ical_organizer_email).toBeNull()
    const encrypted = stagedCalendarReplyOrganizer(row.notification_snapshot)
    if (!encrypted) throw new Error('Expected a staged reply organizer')
    const scope = { bookingRootId: row.id, organizationId: row.organization_id }
    const { address, tokenDigest } = openCalendarReplyOrganizer(
      calendarReplyOrganizer.secret,
      scope,
      encrypted,
    )
    const token = /^rsvp\+booking\+([a-z2-7]{26})@replies\.example\.test$/.exec(address)?.[1]
    if (!token) throw new Error('Expected a 128-bit routing token')
    expect(tokenDigest).toBe(createHash('sha256').update(token).digest('hex'))
    expect(row.calendar_reply_token_digest).toBe(tokenDigest)
    expect(JSON.stringify(row).includes(token)).toBe(false)
    expect(JSON.stringify(result).includes(token)).toBe(false)
    expect(() =>
      openCalendarReplyOrganizer(
        calendarReplyOrganizer.secret,
        { ...scope, bookingRootId: randomUUID() },
        encrypted,
      ),
    ).toThrow('Invalid protected calendar reply organizer')

    if (!result.manageToken) throw new Error('Expected a booking management token')
    const successor = await rescheduleManagedBooking(enabled, result.manageToken, {
      start: start.add({ hours: 1 }),
    })
    const updatedRoot = await bookingRow(row.id)
    expect(updatedRoot.calendar_reply_token_digest).toBe(tokenDigest)
    expect(stagedCalendarReplyOrganizer(updatedRoot.notification_snapshot)).toBe(encrypted)
    const successorRow = await bookingRow(successor.booking.id)
    expect(successorRow).toMatchObject({
      calendar_reply_eligible: false,
      calendar_reply_token_digest: null,
      rescheduled_from_id: row.id,
    })
    expect(stagedCalendarReplyOrganizer(successorRow.notification_snapshot)).toBeUndefined()
  })

  it('excludes a group seat from eligibility even while replies are enabled', async () => {
    const { context, input } = await setup(true)
    const { booking } = await createPublicBooking({ ...context, calendarReplyOrganizer }, input)
    const row = await bookingRow(booking.id)
    expect(row.group_slot_id).toEqual(expect.any(String))
    expect(row).toMatchObject({
      calendar_reply_eligible: false,
      calendar_reply_token_digest: null,
    })
    expect(stagedCalendarReplyOrganizer(row.notification_snapshot)).toBeUndefined()
  })
})
