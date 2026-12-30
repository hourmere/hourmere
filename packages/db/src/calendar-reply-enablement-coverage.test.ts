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
const migration = '0223_calendar_reply_enablement.sql'
const received = new Date('2032-03-14T06:59:59.123Z')
const expires = new Date('2032-03-15T06:59:59.123Z')
const payload = Buffer.from('synthetic ciphertext')

async function assertProtections(pool: pg.Pool) {
  await expect(pool.query('SELECT * FROM calendar_reply_enablement')).resolves.toMatchObject({
    rows: [{ singleton: true, generation: null }],
  })
  await expect(
    pool.query('INSERT INTO calendar_reply_enablement (singleton) VALUES (true)'),
  ).rejects.toMatchObject({
    code: '23505',
    constraint: 'calendar_reply_enablement_pkey',
  })
  await expect(
    pool.query('INSERT INTO calendar_reply_enablement (singleton) VALUES (false)'),
  ).rejects.toMatchObject({
    code: '23514',
    constraint: 'calendar_reply_enablement_singleton_check',
  })
}

describe.skipIf(!serverUrl)('calendar reply enablement migration', () => {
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
             (delivery_key, received_at, expires_at, outcome, encrypted_payload,
              next_attempt_at, attempt_count, processing_outcome)
           VALUES ($1, $4, $5, 202, $6, $4, 2, NULL),
                  ($2, $4, $5, 400, NULL, NULL, 0, NULL),
                  ($3, $4, $5, 202, NULL, NULL, 1, 'changed')`,
          [...keys, received, expires, payload],
        )
        const before = (
          await pool.query('SELECT * FROM calendar_reply_spool ORDER BY delivery_key')
        ).rows
        const expected = before.map((row) => ({ ...row, enablement_generation: null }))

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
    'fails an assertion when any enablement protection is dropped',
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
