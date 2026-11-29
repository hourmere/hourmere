import { randomUUID } from 'node:crypto'
import { copyFile, readdir } from 'node:fs/promises'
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
const migration = '0205_profile_time_preferences.sql'

async function seedProfile(pool: pg.Pool, handle: string) {
  const userId = randomUUID()
  await expect(
    pool.query(
      `WITH person AS (
        INSERT INTO auth."user" (id, name, email, "emailVerified") VALUES ($1, 'Meeting host', $2, true)
      )
      INSERT INTO profiles (user_id, handle, time_zone, locale, created_at, updated_at)
        VALUES ($1, $3, 'Europe/Paris', 'fr-FR', '2026-02-03T11:00:00Z', '2026-05-09T16:40:00Z')`,
      [userId, `${handle}@example.test`, handle],
    ),
  ).resolves.toMatchObject({ rowCount: 1 })
  return userId
}

async function assertProfileProtections(pool: pg.Pool) {
  const userId = await seedProfile(pool, 'coverage-host')
  await expect(
    pool.query('SELECT clock, week_start FROM profiles WHERE user_id = $1', [userId]),
  ).resolves.toMatchObject({ rows: [{ clock: 'auto', week_start: 'auto' }] })
  await expect(
    pool.query(
      'UPDATE profiles SET clock = $2, week_start = $3 WHERE user_id = $1 RETURNING clock, week_start',
      [userId, '24h', 'saturday'],
    ),
  ).resolves.toMatchObject({ rows: [{ clock: '24h', week_start: 'saturday' }] })
  for (const column of ['clock', 'week_start']) {
    const update = (value: string | null) =>
      pool.query(`UPDATE profiles SET ${column} = $2 WHERE user_id = $1`, [userId, value])
    await expect(update('invalid')).rejects.toMatchObject({
      code: '23514',
      constraint: `profiles_${column}_check`,
    })
    await expect(update(null)).rejects.toMatchObject({ code: '23502', column })
  }
}

describe.skipIf(!serverUrl)('profile time preferences migration', () => {
  const replay = useMigrationReplay(serverUrl as string, migration)

  it(
    'detects dropping either preference constraint or non-null protection',
    async () => {
      const report = await checkConstraintCoverage({
        serverUrl: serverUrl as string,
        migration,
        predecessorTemplate: replay.predecessor,
        assertions: assertProfileProtections,
        concurrency: 2,
      })
      expect(report.problems).toEqual([])
    },
    MIGRATION_COVERAGE_TIMEOUT,
  )

  it(
    'preserves the existing profile, defaults display preferences and matches a fresh install',
    async () => {
      const { directory, predecessor } = replay
      let upgraded: TestDatabase | undefined
      let fresh: TestDatabase | undefined
      try {
        upgraded = await predecessor.clone(undefined, { migrate: false })
        const { pool } = upgraded
        const userId = await seedProfile(pool, 'historical-host')
        const sql = 'SELECT to_jsonb(p) AS profile FROM profiles p WHERE user_id = $1'
        const { rows: before } = await pool.query(sql, [userId])
        expect(before).toHaveLength(1)

        await copyFile(join(migrationsDir, migration), join(directory, migration))
        expect(await runMigrations(pool, directory)).toEqual([migration])
        const expected = [{ profile: { ...before[0]?.profile, clock: 'auto', week_start: 'auto' } }]
        await expect(pool.query(sql, [userId])).resolves.toMatchObject({ rows: expected })

        fresh = await createTestDatabase(serverUrl as string, undefined, { migrate: false })
        expect(await runMigrations(fresh.pool, directory)).toEqual(
          (await readdir(directory)).sort(),
        )
        const schema = await snapshotSchema(pool)
        expect(await snapshotSchema(fresh.pool)).toEqual(schema)
        expect(await runMigrations(pool, directory)).toEqual([])
        expect(await runMigrations(fresh.pool, directory)).toEqual([])
        expect(await snapshotSchema(pool)).toEqual(schema)
        await expect(pool.query(sql, [userId])).resolves.toMatchObject({ rows: expected })
      } finally {
        await Promise.all([fresh?.drop(), upgraded?.drop()])
      }
    },
    MIGRATION_REPLAY_TIMEOUT,
  )
})
