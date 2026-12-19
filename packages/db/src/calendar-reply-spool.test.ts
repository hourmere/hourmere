import { sql } from 'kysely'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import {
  createDb,
  type Db,
  recordCalendarReplyReceipt,
  setCalendarReplyEnablement,
} from './index.ts'
import { createTestDatabase, type TestDatabase } from './testing.ts'

const serverUrl = process.env.DATABASE_URL
const receivedAt = new Date('2032-03-14T06:59:59.123Z')
const expiresAt = new Date('2032-03-15T06:59:59.123Z')
const payload = Buffer.from('synthetic ciphertext')

describe.skipIf(!serverUrl)('calendar reply admission', () => {
  let database: TestDatabase
  let db: Db
  let generation: string

  beforeAll(async () => {
    database = await createTestDatabase(serverUrl as string)
    db = createDb(database.pool)
    generation = await setCalendarReplyEnablement(db, true)
  })

  beforeEach(async () => {
    await db.deleteFrom('calendar_reply_spool').execute()
  })

  afterAll(async () => {
    await database?.drop()
  })

  function receipt(key: number) {
    return {
      deliveryKey: Buffer.alloc(32, key),
      generation,
      receivedAt,
      maxPendingRows: 1,
      maxPendingBytes: payload.length,
      outcome: 202 as const,
      encryptedPayload: payload,
    }
  }

  it('releases both row and byte capacity at expiry before the purge runs', async () => {
    await expect(recordCalendarReplyReceipt(db, receipt(1))).resolves.toBe(202)
    const retry = (at: Date) => recordCalendarReplyReceipt(db, { ...receipt(2), receivedAt: at })
    await expect(retry(new Date(expiresAt.getTime() - 1))).resolves.toBe(503)
    await expect(retry(expiresAt)).resolves.toBe(202)
    await expect(
      db.selectFrom('calendar_reply_spool').select('encrypted_payload').execute(),
    ).resolves.toEqual([{ encrypted_payload: payload }, { encrypted_payload: payload }])
  })

  it('records and replays both kinds of terminal receipt while the singleton is locked', async () => {
    await db.transaction().execute(async (trx) => {
      await trx
        .selectFrom('calendar_reply_enablement')
        .selectAll()
        .forUpdate()
        .executeTakeFirstOrThrow()
      for (const outcome of [202, 400] as const) {
        const terminal = { ...receipt(outcome === 202 ? 1 : 2), encryptedPayload: null }
        await expect(recordCalendarReplyReceipt(db, { ...terminal, outcome })).resolves.toBe(
          outcome,
        )
        await expect(
          recordCalendarReplyReceipt(db, { ...terminal, outcome: outcome === 202 ? 400 : 202 }),
        ).resolves.toBe(outcome)
      }
    })
    await expect(
      db
        .selectFrom('calendar_reply_spool')
        .select(['outcome', 'processing_outcome'])
        .orderBy('outcome')
        .execute(),
    ).resolves.toEqual([
      { outcome: 202, processing_outcome: 'ineligible' },
      { outcome: 400, processing_outcome: null },
    ])
  })

  it('keeps a terminal receipt committed after a competing payload passed its replay check', async () => {
    const incoming = receipt(3)
    let contender: Promise<unknown> | undefined
    try {
      await db.transaction().execute(async (trx) => {
        await trx
          .insertInto('calendar_reply_spool')
          .values({
            delivery_key: incoming.deliveryKey,
            received_at: receivedAt,
            expires_at: expiresAt,
            outcome: 400,
          })
          .execute()
        contender = recordCalendarReplyReceipt(db, incoming).catch((error: unknown) => error)
        // Wait for the unique-key conflict, so the pre-insert SELECT cannot see our row.
        await expect
          .poll(async () => {
            const waiting = await sql`SELECT 1 FROM pg_locks
            WHERE transactionid = pg_current_xact_id()::xid AND NOT granted`.execute(trx)
            return waiting.rows.length
          })
          .toBe(1)
      })
      await expect(contender).resolves.toBe(400)
      await expect(
        db.selectFrom('calendar_reply_spool').select(['outcome', 'encrypted_payload']).execute(),
      ).resolves.toEqual([{ outcome: 400, encrypted_payload: null }])
    } finally {
      await contender
    }
  })
})
