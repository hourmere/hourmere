import { copyFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Pool } from 'pg'
import { describe, expect, it } from 'vitest'
import { assertErasureProtections } from './deletion-erasure-assertions.ts'
import { assertRetention } from './deletion-retention-assertions.ts'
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
const migration = '0217_deletion_purge.sql'
async function protections(pool: Pool) {
  await pool.query(`INSERT INTO deletion_requests(scope,subject_id,requested_by,requested_at,cancel_before,purge_before)
    VALUES ('account','protected','actor',now(),now()+interval '672 hours',now()+interval '720 hours')`)
  expect(
    (
      await pool.query(
        "SELECT action,actor,outcome,affected FROM deletion_events WHERE receipt=(SELECT receipt FROM deletion_requests WHERE subject_id='protected')",
      )
    ).rows,
  ).toEqual([{ action: 'request', actor: 'holder', outcome: 'ok', affected: 0 }])
  for (const column of ['failed_notices', 'unresolved_copies'])
    await expect(
      pool.query(`UPDATE deletion_requests SET ${column}=NULL WHERE subject_id='protected'`),
    ).rejects.toMatchObject({ code: '23502', column })
  for (const set of [
    'purge_lease=gen_random_uuid()',
    "purge_cursor='1'",
    "state='purged'",
    "purge_phase='erase'",
    'failed_notices=-1',
    'unresolved_copies=-1',
  ])
    await expect(
      pool.query(`UPDATE deletion_requests SET ${set} WHERE subject_id='protected'`),
    ).rejects.toMatchObject({ code: '23514', constraint: 'deletion_checkpoint' })
  for (const column of [
    'scope',
    'actor',
    'receipt',
    'outcome',
    'action',
    'affected',
    'occurred_at',
  ])
    await expect(pool.query(`UPDATE deletion_events SET ${column}=NULL`)).rejects.toMatchObject({
      code: '23502',
      column,
    })
  for (const column of ['scope', 'actor', 'outcome', 'action', 'affected'])
    await expect(
      pool.query(
        `UPDATE deletion_events SET ${column}=${column === 'affected' ? '-1' : "'arbitrary'"}`,
      ),
    ).rejects.toMatchObject({ code: '23514', constraint: `deletion_events_${column}_check` })
  expect(
    (
      await pool.query(
        "SELECT FROM pg_indexes WHERE schemaname='public' AND indexname IN ('deletion_scan','deletion_history')",
      )
    ).rowCount,
  ).toBe(2)
  await assertRetention(pool)
  await assertErasureProtections(pool)
}

describe.skipIf(!serverUrl)('purge migration', () => {
  const replay = useMigrationReplay(serverUrl as string, migration)
  it(
    'preserves existing barriers, clocks and work, backfills anonymous facts and reruns cleanly',
    async () => {
      const upgraded = await replay.predecessor.clone(undefined, { migrate: false })
      let fresh: TestDatabase | undefined
      try {
        const { pool } = upgraded
        await pool.query(`INSERT INTO auth."user"(name,email,"emailVerified") VALUES ('Owner','owner@example.test',true);
        INSERT INTO deletion_requests(scope,subject_id,requested_by,requested_at,cancel_before,purge_before)
          SELECT 'account',id::text,id::text,now(),now()+interval '672 hours',now()+interval '720 hours' FROM auth."user";
        INSERT INTO deletion_barriers SELECT scope,subject_id,generation FROM deletion_requests;
        INSERT INTO deletion_work(generation,kind,target_id) SELECT generation,'purge',subject_id FROM deletion_requests;`)
        const snapshot = async () =>
          (
            await pool.query(`SELECT u.email,b.subject_id,r.receipt,r.cancel_before,r.purge_before,w.*
        FROM deletion_barriers b JOIN deletion_requests r USING(generation) JOIN deletion_work w USING(generation)
        JOIN auth."user" u ON u.id::text=b.subject_id`)
          ).rows
        const before = await snapshot()
        expect(before).toHaveLength(1)
        await copyFile(join(migrationsDir, migration), join(replay.directory, migration))
        expect(await runMigrations(pool, replay.directory)).toEqual([migration])
        expect((await pool.query('SELECT receipt,action FROM deletion_events')).rows).toEqual([
          { receipt: before[0].receipt, action: 'request' },
        ])
        fresh = await createTestDatabase(serverUrl as string, undefined, { migrate: false })
        expect((await runMigrations(fresh.pool, replay.directory)).at(-1)).toBe(migration)
        expect(await snapshotSchema(pool)).toEqual(await snapshotSchema(fresh.pool))
        for (const db of [pool, fresh.pool])
          expect(await runMigrations(db, replay.directory)).toEqual([])
        expect(await snapshot()).toEqual(before)
      } finally {
        await Promise.all([upgraded.drop(), fresh?.drop()])
      }
    },
    MIGRATION_REPLAY_TIMEOUT,
  )
  it(
    'detects removal of every checkpoint, retention and erasure protection',
    async () => {
      const report = await checkConstraintCoverage({
        serverUrl: serverUrl as string,
        migration,
        assertions: protections,
        predecessorTemplate: replay.predecessor,
      })
      expect(report.problems).toEqual([])
    },
    MIGRATION_COVERAGE_TIMEOUT,
  )
})
