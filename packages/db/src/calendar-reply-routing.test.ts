import { createHash, randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  calendarReplyEligibilityAtCreation,
  findCalendarReplyRootByTokenDigest,
  purgeExpiredCalendarReplyDedupe,
  recordCalendarReplyDedupe,
  revokeCalendarReplyEligibility,
} from './calendar-reply-routing.ts'
import { createDb, type Db } from './index.ts'
import { createTestDatabase, type TestDatabase } from './testing.ts'

const serverUrl = process.env.DATABASE_URL
const digest = (syntheticValue: string) => createHash('sha256').update(syntheticValue).digest('hex')

describe.skipIf(!serverUrl)('calendar reply route and semantic replay storage', () => {
  let database: TestDatabase
  let db: Db
  let organizationId: string

  beforeAll(async () => {
    database = await createTestDatabase(serverUrl as string)
    db = createDb(database.pool)
    const result = await database.pool.query<{ id: string }>(`
      INSERT INTO auth.organization (name, slug, "createdAt")
      VALUES ('Reply routes', 'reply-routes', now()) RETURNING id`)
    const organization = result.rows[0]
    if (!organization) throw new Error('Missing reply route organization')
    organizationId = organization.id
  })

  afterAll(async () => {
    await database?.drop()
  })

  it('finds only eligible roots and ignores unknown and malformed token lookups', async () => {
    const tokenDigest = digest('synthetic-route-token')
    const root = await db.transaction().execute((trx) =>
      trx
        .insertInto('bookings')
        .values({
          organization_id: organizationId,
          start_at: '2040-02-01T10:00:00Z',
          end_at: '2040-02-01T10:30:00Z',
          title: 'Route fixture',
          source: 'web',
          manage_token_hash: Buffer.from(digest('synthetic-manage-token'), 'hex'),
          ...calendarReplyEligibilityAtCreation(tokenDigest),
        })
        .returning('id')
        .executeTakeFirstOrThrow(),
    )
    const route = { organizationId, bookingRootId: root.id }
    await expect(findCalendarReplyRootByTokenDigest(db, tokenDigest)).resolves.toEqual(route)
    await expect(findCalendarReplyRootByTokenDigest(db, digest('unknown'))).resolves.toBeUndefined()
    await expect(
      findCalendarReplyRootByTokenDigest(db, 'raw synthetic token'),
    ).resolves.toBeUndefined()
    expect(() => calendarReplyEligibilityAtCreation(`${'a'.repeat(63)}\n`)).toThrow(
      'Invalid calendar reply token digest',
    )
    await expect(
      revokeCalendarReplyEligibility(db, { ...route, organizationId: randomUUID() }),
    ).resolves.toBe(false)
    await expect(findCalendarReplyRootByTokenDigest(db, tokenDigest)).resolves.toEqual(route)
    await expect(revokeCalendarReplyEligibility(db, route)).resolves.toBe(true)
    await expect(findCalendarReplyRootByTokenDigest(db, tokenDigest)).resolves.toBeUndefined()
    await expect(revokeCalendarReplyEligibility(db, route)).resolves.toBe(false)
    await expect(
      db
        .selectFrom('bookings')
        .select('calendar_reply_token_digest')
        .where('id', '=', root.id)
        .executeTakeFirst(),
    ).resolves.toEqual({ calendar_reply_token_digest: tokenDigest })
  })

  it('atomically claims a body and exact envelope recipient for 24 hours', async () => {
    const receivedAt = new Date('2040-02-01T10:00:00Z')
    const envelopeRecipient = 'rsvp+synthetic@example.test'
    const receipt = { receivedAt, envelopeRecipient, bodyDigest: digest('synthetic body') }
    const claims = await Promise.all([
      recordCalendarReplyDedupe(db, receipt),
      recordCalendarReplyDedupe(db, receipt),
    ])
    expect(claims.sort()).toEqual([false, true])
    await expect(
      recordCalendarReplyDedupe(db, {
        ...receipt,
        envelopeRecipient: 'rsvp+other@example.test',
      }),
    ).resolves.toBe(true)
    await expect(
      recordCalendarReplyDedupe(db, {
        ...receipt,
        receivedAt: new Date('2040-02-02T09:59:59Z'),
      }),
    ).resolves.toBe(false)
    await expect(
      recordCalendarReplyDedupe(db, {
        ...receipt,
        receivedAt: new Date('2040-02-02T10:00:00Z'),
      }),
    ).resolves.toBe(true)
    await expect(
      purgeExpiredCalendarReplyDedupe(db, new Date('2040-02-02T10:00:00Z')),
    ).resolves.toBe(1)
    await expect(
      db.selectFrom('calendar_reply_dedupe').select('envelope_recipient_digest').execute(),
    ).resolves.toEqual([{ envelope_recipient_digest: digest(envelopeRecipient) }])
  })
})
