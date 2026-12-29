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
const migration = '0219_organization_embed_origins.sql'
const org = 'e01922ef-9233-4b52-ad26-199455cddad4'
const other = 'b1e8a7b8-d16e-4d52-b839-1e2af4c215da'

async function seed(pool: pg.Pool) {
  await expect(
    pool.query(`
      INSERT INTO auth.organization (id, name, slug, "createdAt") VALUES
        ('${org}', 'River Studio', 'river-studio', now()),
        ('${other}', 'Lake Studio', 'lake-studio', now());
      INSERT INTO organization_entitlements (organization_id, plan, overrides) VALUES
        ('${org}', 'team', '{"embed.origins":["https://portal.example"],"embed.maxOrigins":1}');
    `),
  ).resolves.toBeDefined()
}

async function assertProtections(pool: pg.Pool) {
  await seed(pool)
  const insert = (id: string, origins: unknown) =>
    pool.query(
      'INSERT INTO organization_embed_origins (organization_id, origins) VALUES ($1, $2) RETURNING origins',
      [id, origins],
    )
  await expect(insert(org, null)).rejects.toMatchObject({ code: '23502', column: 'origins' })
  const full = Array.from({ length: 32 }, (_, i) => `https://${i}.example`)
  for (const invalid of [
    [...full, 'https://extra.example'],
    ['https://*.example'],
    ['https://portal.example/path'],
    ['https://portal.example', 'https://portal.example'],
    ['http://remote.example'],
    ['https://user@portal.example'],
    ['https://portal.example?secret'],
    ['https://portal.example#hash'],
    [`https://${'a'.repeat(2041)}`],
    [['https://portal.example']],
    [null],
  ]) {
    await expect(insert(org, invalid)).rejects.toMatchObject({
      code: '23514',
      constraint: 'organization_embed_origins_origins_check',
    })
  }
  await expect(insert(org, [])).resolves.toMatchObject({ rows: [{ origins: [] }] })
  await expect(insert(org, full)).rejects.toMatchObject({
    code: '23505',
    constraint: 'organization_embed_origins_pkey',
  })
  const allowed = [
    'https://portal.example:8443',
    'http://localhost:8080',
    'http://[::1]',
    'http://127.0.0.1',
  ]
  await expect(insert(other, allowed)).resolves.toMatchObject({ rows: [{ origins: allowed }] })
  await expect(
    pool.query(
      'UPDATE organization_embed_origins SET origins=$1 WHERE organization_id=$2 RETURNING origins',
      [full, org],
    ),
  ).resolves.toMatchObject({ rows: [{ origins: full }] })
  await expect(
    pool.query('DELETE FROM auth.organization WHERE id=$1', [org]),
  ).resolves.toMatchObject({ rowCount: 1 })
  await expect(pool.query('SELECT * FROM organization_embed_origins')).resolves.toMatchObject({
    rows: [{ organization_id: other, origins: allowed }],
  })
}

describe.skipIf(!serverUrl)('organization embed origins migration', () => {
  const replay = useMigrationReplay(serverUrl as string, migration)

  it(
    'preserves assigned and unassigned organizations without copying the operator ceiling on upgrade',
    async () => {
      const upgraded = await replay.predecessor.clone(undefined, { migrate: false })
      let fresh: TestDatabase | undefined
      try {
        const { pool } = upgraded
        await seed(pool)
        const organizations = () =>
          pool.query(`SELECT to_jsonb(o) AS organization, to_jsonb(e) AS entitlement
            FROM auth.organization o LEFT JOIN organization_entitlements e ON e.organization_id=o.id ORDER BY o.id`)
        const { rows } = await organizations()
        await copyFile(join(migrationsDir, migration), join(replay.directory, migration))
        await expect(runMigrations(pool, replay.directory)).resolves.toEqual([migration])
        fresh = await createTestDatabase(serverUrl as string, undefined, { migrate: false })
        expect((await runMigrations(fresh.pool, replay.directory)).at(-1)).toBe(migration)
        expect(await snapshotSchema(pool)).toEqual(await snapshotSchema(fresh.pool))
        for (const database of [pool, fresh.pool]) {
          await expect(runMigrations(database, replay.directory)).resolves.toEqual([])
          await expect(
            database.query('SELECT * FROM organization_embed_origins'),
          ).resolves.toMatchObject({ rowCount: 0 })
        }
        await expect(organizations()).resolves.toMatchObject({ rows })
      } finally {
        await Promise.all([upgraded.drop(), fresh?.drop()])
      }
    },
    MIGRATION_REPLAY_TIMEOUT,
  )

  it(
    'fails an assertion when any protection is dropped',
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
