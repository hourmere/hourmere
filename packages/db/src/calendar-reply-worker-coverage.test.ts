import { copyFile } from 'node:fs/promises'
import { join } from 'node:path'
import type pg from 'pg'
import { describe, expect, it } from 'vitest'
import { migrationsDir, runMigrations } from './migrate.ts'
import { checkConstraintCoverage } from './testing/constraint-coverage.ts'
import {
  MIGRATION_COVERAGE_TIMEOUT,
  MIGRATION_REPLAY_TIMEOUT,
  useMigrationReplay,
} from './testing/migration-replay.ts'
import { createTestDatabase, type TestDatabase } from './testing.ts'
import { snapshotSchema } from './upgrade-schema-snapshot.ts'

const serverUrl = process.env.DATABASE_URL
const migration = '0214_calendar_reply_worker.sql'
const received = new Date('2032-03-14T06:59:59.123Z')
const expires = new Date('2032-03-15T06:59:59.123Z')
const payload = Buffer.from('synthetic ciphertext')

async function assertProtections(pool: pg.Pool) {
  const key = Buffer.alloc(32, 1)
  const insert = (count: number | null) =>
    pool.query(
      `INSERT INTO calendar_reply_spool
         (delivery_key, received_at, expires_at, outcome, encrypted_payload, next_attempt_at, attempt_count)
       VALUES ($1, $2, $3, 202, $4, $2, $5)`,
      [key, received, expires, payload, count],
    )

  await expect(insert(null)).rejects.toMatchObject({ code: '23502', column: 'attempt_count' })
  for (const count of [-1, 6]) {
    await expect(insert(count)).rejects.toMatchObject({
      code: '23514',
      constraint: 'calendar_reply_spool_attempt_count_check',
    })
  }
  await expect(insert(0)).resolves.toMatchObject({ rowCount: 1 })

  await expect(
    pool.query(`UPDATE calendar_reply_spool SET next_attempt_at = NULL WHERE delivery_key = $1`, [
      key,
    ]),
  ).rejects.toMatchObject({ code: '23514', constraint: 'calendar_reply_spool_pending_check' })
  await expect(
    pool.query(
      `UPDATE calendar_reply_spool SET next_attempt_at = 'infinity' WHERE delivery_key = $1`,
      [key],
    ),
  ).rejects.toMatchObject({ code: '23514', constraint: 'calendar_reply_spool_pending_check' })
  await expect(
    pool.query(`UPDATE calendar_reply_spool SET encrypted_payload = NULL WHERE delivery_key = $1`, [
      key,
    ]),
  ).rejects.toMatchObject({ code: '23514', constraint: 'calendar_reply_spool_pending_check' })
  await expect(
    pool.query(
      `UPDATE calendar_reply_spool SET processing_outcome = 'changed' WHERE delivery_key = $1`,
      [key],
    ),
  ).rejects.toMatchObject({
    code: '23514',
    constraint: 'calendar_reply_spool_processing_outcome_check',
  })

  const terminal = (outcome: string, reason: string | null = null, transport = 202) =>
    pool.query(
      `UPDATE calendar_reply_spool
       SET encrypted_payload = NULL, next_attempt_at = NULL, outcome = $2,
           processing_outcome = $3, failure_reason = $4
       WHERE delivery_key = $1`,
      [key, transport, outcome, reason],
    )
  for (const [outcome, transport] of [
    ['issuance_pending', 202],
    ['changed', 400],
  ] as const) {
    await expect(terminal(outcome, null, transport)).rejects.toMatchObject({
      code: '23514',
      constraint: 'calendar_reply_spool_processing_outcome_check',
    })
  }
  for (const [outcome, reason] of [
    ['failed', null],
    ['failed', 'unredacted error'],
    ['changed', 'retry_exhausted'],
  ] as const) {
    await expect(terminal(outcome, reason)).rejects.toMatchObject({
      code: '23514',
      constraint: 'calendar_reply_spool_failure_reason_check',
    })
  }
  await expect(terminal('failed', 'retry_exhausted')).resolves.toMatchObject({ rowCount: 1 })
  await expect(terminal('failed', 'unreadable_payload')).resolves.toMatchObject({ rowCount: 1 })
  await expect(terminal('duplicate')).resolves.toMatchObject({ rowCount: 1 })
  await expect(
    pool.query(
      `SELECT indexdef FROM pg_indexes
       WHERE schemaname = 'public' AND indexname = 'calendar_reply_spool_dispatch_idx'`,
    ),
  ).resolves.toMatchObject({
    rows: [
      {
        indexdef: expect.stringContaining(
          '(next_attempt_at, delivery_key) WHERE (next_attempt_at IS NOT NULL)',
        ),
      },
    ],
  })
}

describe.skipIf(!serverUrl)('calendar reply processing receipt migration', () => {
  const replay = useMigrationReplay(serverUrl as string, migration)

  it(
    'preserves pending, rejected and erased legacy receipts across upgrade and rerun',
    async () => {
      const upgraded = await replay.predecessor.clone(undefined, { migrate: false })
      let fresh: TestDatabase | undefined
      try {
        const { pool } = upgraded
        const keys = [Buffer.alloc(32, 1), Buffer.alloc(32, 2), Buffer.alloc(32, 3)]
        await pool.query(
          `INSERT INTO calendar_reply_spool
             (delivery_key, received_at, expires_at, outcome, encrypted_payload)
           VALUES ($1, $4, $5, 202, $6), ($2, $4, $5, 400, NULL), ($3, $4, $5, 202, NULL)`,
          [...keys, received, expires, payload],
        )
        const before = (
          await pool.query('SELECT * FROM calendar_reply_spool ORDER BY delivery_key')
        ).rows
        const expected = before.map((row, index) => ({
          ...row,
          attempt_count: 0,
          next_attempt_at: index === 0 ? received : null,
          processing_outcome: null,
          failure_reason: null,
        }))

        await copyFile(join(migrationsDir, migration), join(replay.directory, migration))
        await expect(runMigrations(pool, replay.directory)).resolves.toEqual([migration])
        const receipts = () =>
          pool.query('SELECT * FROM calendar_reply_spool ORDER BY delivery_key')
        await expect(receipts()).resolves.toMatchObject({ rows: expected })
        fresh = await createTestDatabase(serverUrl as string, undefined, { migrate: false })
        expect((await runMigrations(fresh.pool, replay.directory)).at(-1)).toBe(migration)
        expect(await snapshotSchema(pool)).toEqual(await snapshotSchema(fresh.pool))
        await expect(runMigrations(pool, replay.directory)).resolves.toEqual([])
        await expect(runMigrations(fresh.pool, replay.directory)).resolves.toEqual([])
        await expect(receipts()).resolves.toMatchObject({ rows: expected })
      } finally {
        await Promise.all([upgraded.drop(), fresh?.drop()])
      }
    },
    MIGRATION_REPLAY_TIMEOUT,
  )

  it(
    'fails an assertion when any processing receipt protection is dropped',
    async () => {
      const report = await checkConstraintCoverage({
        serverUrl: serverUrl as string,
        migration,
        predecessorTemplate: replay.predecessor,
        assertions: assertProtections,
        concurrency: 2,
      })
      expect(report.problems).toEqual([])
    },
    MIGRATION_COVERAGE_TIMEOUT,
  )
})
