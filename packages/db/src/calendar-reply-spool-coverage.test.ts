import { copyFile } from 'node:fs/promises'
import { join } from 'node:path'
import type pg from 'pg'
import { describe, expect, it } from 'vitest'
import { createDb, recordCalendarReplyReceipt, setCalendarReplyEnablement } from './index.ts'
import { migrationsDir, runMigrations } from './migrate.ts'
import { createSeries, createTenant } from './recurring-series-protections.ts'
import { checkConstraintCoverage } from './testing/constraint-coverage.ts'
import {
  MIGRATION_COVERAGE_TIMEOUT,
  MIGRATION_REPLAY_TIMEOUT,
  useMigrationReplay,
} from './testing/migration-replay.ts'
import { createTestDatabase, type TestDatabase } from './testing.ts'
import { snapshotSchema } from './upgrade-schema-snapshot.ts'

const serverUrl = process.env.DATABASE_URL
const migration = '0212_calendar_reply_spool.sql'
const received = new Date('2032-03-14T06:59:59.123Z')
const expires = new Date('2032-03-15T06:59:59.123Z')
const payload = Buffer.from('fake ciphertext')

async function assertProtections(pool: pg.Pool) {
  function put(
    values: Partial<Record<'key' | 'received' | 'expires' | 'outcome' | 'payload', unknown>>,
  ) {
    const record = { key: Buffer.alloc(32, 1), received, expires, outcome: 202, payload, ...values }
    return pool.query(
      `INSERT INTO calendar_reply_spool
         (delivery_key, received_at, expires_at, outcome, encrypted_payload, next_attempt_at)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        record.key,
        record.received,
        record.expires,
        record.outcome,
        record.payload,
        record.payload === null ? null : received,
      ],
    )
  }

  await expect(put({})).resolves.toMatchObject({ rowCount: 1 })
  await expect(put({})).rejects.toMatchObject({
    code: '23505',
    constraint: 'calendar_reply_spool_pkey',
  })
  await expect(put({ key: Buffer.alloc(31) })).rejects.toMatchObject({
    code: '23514',
    constraint: 'calendar_reply_spool_delivery_key_check',
  })
  const key = Buffer.alloc(32, 2)
  await expect(put({ key, outcome: 503, payload: null })).rejects.toMatchObject({
    code: '23514',
    constraint: 'calendar_reply_spool_outcome_check',
  })
  await expect(put({ key, outcome: 400 })).rejects.toMatchObject({
    code: '23514',
    constraint: 'calendar_reply_spool_rejected_payload_check',
  })
  for (const times of [{ expires: received }, { received: 'infinity', expires: 'infinity' }]) {
    await expect(put({ key, ...times })).rejects.toMatchObject({
      code: '23514',
      constraint: 'calendar_reply_spool_ttl_check',
    })
  }
  for (const [field, column] of [
    ['received', 'received_at'],
    ['expires', 'expires_at'],
    ['outcome', 'outcome'],
  ] as const) {
    await expect(put({ key, [field]: null })).rejects.toMatchObject({ code: '23502', column })
  }
  await expect(put({ key, outcome: 400, payload: null })).resolves.toMatchObject({ rowCount: 1 })
  await expect(
    pool.query(
      'UPDATE calendar_reply_spool SET encrypted_payload = NULL, next_attempt_at = NULL WHERE delivery_key = $1',
      [Buffer.alloc(32, 1)],
    ),
  ).resolves.toMatchObject({ rowCount: 1 })
  await expect(
    pool.query(`SELECT to_regclass('public.calendar_reply_spool_expiry_idx')::text AS name`),
  ).resolves.toMatchObject({ rows: [{ name: 'calendar_reply_spool_expiry_idx' }] })
}

async function history(pool: pg.Pool) {
  return Promise.all(
    ['bookings', 'booking_attendees', 'booking_notifications', 'booking_series'].map(
      async (table) => {
        const { rows } = await pool.query(`SELECT to_jsonb(t) AS data FROM ${table} t ORDER BY 1`)
        expect(rows.length).toBeGreaterThan(0)
        return rows
      },
    ),
  )
}

describe.skipIf(!serverUrl)('calendar reply spool', () => {
  const replay = useMigrationReplay(serverUrl as string, migration)

  it(
    'preserves existing booking and mail data, matches a fresh install and reruns as a no-op',
    async () => {
      const upgraded = await replay.predecessor.clone(undefined, { migrate: false })
      let fresh: TestDatabase | undefined
      try {
        const tenant = await createTenant(upgraded.pool)
        const { first } = await createSeries(upgraded.pool, tenant)
        await upgraded.pool.query(
          `WITH attendee AS (
             INSERT INTO booking_attendees (booking_id, name, email, time_zone, is_booker)
             VALUES ($1, 'Taylor Example', 'guest@example.test', 'America/Los_Angeles', true)
             RETURNING id, booking_id
           )
           INSERT INTO booking_notifications (booking_id, kind, recipient)
           SELECT booking_id, 'confirmed', 'attendee:' || id FROM attendee`,
          [first.root],
        )
        const before = await history(upgraded.pool)

        await copyFile(join(migrationsDir, migration), join(replay.directory, migration))
        await expect(runMigrations(upgraded.pool, replay.directory)).resolves.toEqual([migration])
        expect(await history(upgraded.pool)).toEqual(before)

        fresh = await createTestDatabase(serverUrl as string, undefined, { migrate: false })
        expect((await runMigrations(fresh.pool, replay.directory)).at(-1)).toBe(migration)
        expect(await snapshotSchema(fresh.pool)).toEqual(await snapshotSchema(upgraded.pool))
        await expect(runMigrations(upgraded.pool, replay.directory)).resolves.toEqual([])
        await expect(runMigrations(fresh.pool, replay.directory)).resolves.toEqual([])
        expect(await history(upgraded.pool)).toEqual(before)
      } finally {
        await Promise.all([upgraded.drop(), fresh?.drop()])
      }
    },
    MIGRATION_REPLAY_TIMEOUT,
  )

  it(
    'fails an assertion when any spool protection is dropped',
    async () => {
      const report = await checkConstraintCoverage({
        serverUrl: serverUrl as string,
        migration,
        predecessorTemplate: replay.predecessor,
        assertions: assertProtections,
      })
      expect(report.problems).toEqual([])
    },
    MIGRATION_COVERAGE_TIMEOUT,
  )

  it('keeps the winning receipt and ciphertext through retries until expiry', async () => {
    const database = await createTestDatabase(serverUrl as string)
    try {
      const db = createDb(database.pool)
      const deliveryKey = Buffer.alloc(32, 3)
      const generation = await setCalendarReplyEnablement(db, true)
      const initial = {
        deliveryKey,
        receivedAt: received,
        generation,
        maxPendingRows: 1,
        maxPendingBytes: 1024,
      }
      const results = await Promise.all([
        recordCalendarReplyReceipt(db, { ...initial, outcome: 202, encryptedPayload: payload }),
        recordCalendarReplyReceipt(db, { ...initial, outcome: 400, encryptedPayload: null }),
      ])
      const firstOutcome = results[0]
      expect(results).toEqual([firstOutcome, firstOutcome])
      const encryptedPayload = firstOutcome === 202 ? payload : null
      await expect(
        recordCalendarReplyReceipt(db, {
          ...initial,
          receivedAt: new Date(expires.getTime() - 1),
          outcome: 202,
          encryptedPayload: Buffer.from('different ciphertext'),
        }),
      ).resolves.toBe(firstOutcome)
      await expect(db.selectFrom('calendar_reply_spool').selectAll().execute()).resolves.toEqual([
        {
          delivery_key: deliveryKey,
          received_at: received,
          expires_at: expires,
          outcome: firstOutcome,
          encrypted_payload: encryptedPayload,
          enablement_generation: encryptedPayload ? generation : null,
          next_attempt_at: encryptedPayload ? received : null,
          attempt_count: 0,
          processing_outcome: null,
          failure_reason: null,
        },
      ])

      const nextOutcome = firstOutcome === 202 ? 400 : 202
      const nextPayload = nextOutcome === 202 ? payload : null
      await expect(
        recordCalendarReplyReceipt(db, {
          ...initial,
          receivedAt: expires,
          outcome: nextOutcome,
          encryptedPayload: nextPayload,
        }),
      ).resolves.toBe(nextOutcome)
      await expect(db.selectFrom('calendar_reply_spool').selectAll().execute()).resolves.toEqual([
        {
          delivery_key: deliveryKey,
          received_at: expires,
          expires_at: new Date('2032-03-16T06:59:59.123Z'),
          outcome: nextOutcome,
          encrypted_payload: nextPayload,
          enablement_generation: nextPayload ? generation : null,
          next_attempt_at: nextPayload ? expires : null,
          attempt_count: 0,
          processing_outcome: null,
          failure_reason: null,
        },
      ])
    } finally {
      await database.drop()
    }
  })
})
