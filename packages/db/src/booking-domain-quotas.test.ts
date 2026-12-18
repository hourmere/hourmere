import { randomBytes, randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  consumeBookingDomainQuota,
  purgeExpiredBookingDomainQuotas,
} from './booking-domain-quotas.ts'
import { createDb, type Db } from './index.ts'
import { createTestDatabase, type TestDatabase } from './testing.ts'

const serverUrl = process.env.DATABASE_URL
const secret = randomBytes(32).toString('hex')
type Request = Parameters<typeof consumeBookingDomainQuota>[2]

describe.skipIf(!serverUrl)('booking domain quota windows', () => {
  let fixture: TestDatabase
  let db: Db

  beforeAll(async () => {
    fixture = await createTestDatabase(serverUrl as string)
    db = createDb(fixture.pool)
  })
  beforeEach(async () => {
    await db.deleteFrom('booking_domain_quotas').execute()
  })
  afterAll(async () => {
    await fixture?.drop()
  })

  const charge = (input: Request) =>
    db.transaction().execute((trx) => consumeBookingDomainQuota(trx, secret, input))
  const counters = () =>
    db.selectFrom('booking_domain_quotas').selectAll().orderBy('scope').execute()

  async function race(input: Request) {
    const ready = Promise.withResolvers<void>()
    let started = 0
    const results = await Promise.all(
      Array.from({ length: 7 }, () =>
        db.transaction().execute(async (trx) => {
          if (++started === 7) ready.resolve()
          await ready.promise
          return consumeBookingDomainQuota(trx, secret, input)
        }),
      ),
    )
    return results.filter(Boolean).length
  }

  it('admits exactly five concurrent challenges on both first use and window rollover', async () => {
    const input = { type: 'challenge', organizationId: randomUUID() } as const
    expect(await race(input)).toBe(5)
    const first = await counters()
    expect(first).toMatchObject([{ scope: 'challenge', used: 5 }])
    expect(await charge(input)).toBe(false)
    expect(await counters()).toEqual(first)
    await sql`UPDATE booking_domain_quotas SET
      starts_at = statement_timestamp() - interval '24 hours',
      expires_at = statement_timestamp()`.execute(db)
    expect(await race(input)).toBe(5)
    expect(await counters()).toMatchObject([{ scope: 'challenge', used: 5 }])
    expect(await charge({ ...input, organizationId: randomUUID() })).toBe(true)
    expect(await counters()).toHaveLength(2)
  })

  it('shares a source budget across claims and IPv4 aliases without charging rejected checks', async () => {
    const input = { type: 'manual', claimId: randomUUID(), sourceIp: '192.0.2.1' } as const
    expect(await charge(input)).toBe(true)
    expect(await charge({ ...input, sourceIp: '192.0.2.2' })).toBe(false)
    expect(await counters()).toMatchObject([
      { scope: 'ip', used: 1 },
      { scope: 'manual', used: 1 },
    ])
    await db
      .updateTable('booking_domain_quotas')
      .set({ used: 20 })
      .where('scope', '=', 'ip')
      .execute()
    const next = { ...input, claimId: randomUUID() }
    expect(await charge({ ...next, sourceIp: '::ffff:c000:201' })).toBe(false)
    expect(await charge({ ...next, sourceIp: '192.0.2.2' })).toBe(true)
    await expect(charge({ ...next, sourceIp: '' })).rejects.toThrow('address')
  })

  it('charges the account, domain and exact name together and prunes only expired subjects', async () => {
    const input = {
      type: 'issuance',
      account: 'primary',
      registrableDomain: 'example.org',
      name: 'meet.example.org',
    } as const
    expect(await race(input)).toBe(2)
    const rows = await counters()
    expect(rows).toMatchObject([
      { scope: 'account', used: 2 },
      { scope: 'domain', used: 2 },
      { scope: 'name', used: 2 },
    ])
    const neighbor = { ...input, name: 'team.example.org' }
    await db
      .updateTable('booking_domain_quotas')
      .set({ used: 20 })
      .where('scope', '=', 'domain')
      .execute()
    expect(await charge({ ...neighbor, account: 'other' })).toBe(false)
    await db
      .updateTable('booking_domain_quotas')
      .set({ used: 100 })
      .where('scope', '=', 'account')
      .execute()
    expect(
      await charge({ ...input, name: 'meet.example.net', registrableDomain: 'example.net' }),
    ).toBe(false)
    expect(await counters()).toHaveLength(3)
    await sql`UPDATE booking_domain_quotas SET
      starts_at = starts_at - interval '2 hours', expires_at = expires_at - interval '2 hours'
      WHERE scope = 'name'`.execute(db)
    expect(await purgeExpiredBookingDomainQuotas(db)).toBe(1)
    expect(await purgeExpiredBookingDomainQuotas(db)).toBe(0)
    expect(await counters()).toMatchObject([
      { scope: 'account', used: 100 },
      { scope: 'domain', used: 20 },
    ])
  })

  it('stores only purpose-separated, secret-keyed digests of subjects', async () => {
    const subject = randomUUID()
    const challenge = { type: 'challenge', organizationId: subject } as const
    await charge(challenge)
    await charge({ type: 'manual', claimId: subject, sourceIp: '192.0.2.1' })
    await db.transaction().execute((trx) => consumeBookingDomainQuota(trx, randomUUID(), challenge))
    const rows = await counters()
    const digests = rows.map((row) => row.subject_hash.toString('hex'))
    expect(new Set(digests).size).toBe(4)
    for (const digest of digests) expect(digest).toMatch(/^[a-f0-9]{64}$/)
    expect(JSON.stringify(rows)).not.toContain(subject)
    expect(JSON.stringify(rows)).not.toContain('192.0.2.1')
  })
})
