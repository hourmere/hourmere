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
const migration = '0218_organization_entitlements.sql'
const org = 'ae1bc34b-f57b-4eea-859c-e52437c0a219'
const other = 'c03679fb-98e8-4943-8fac-c8671ba99020'
const tables = [
  'organization_entitlements',
  'organization_entitlement_history',
  'organization_api_minute_counters',
]

async function seed(pool: pg.Pool) {
  await expect(
    pool.query(`
    INSERT INTO auth.organization (id, name, slug, "createdAt", metadata) VALUES
      ('${org}', 'Legacy studio', 'legacy-studio', now(), '{"project":"winter"}'),
      ('${other}', 'Second studio', 'second-studio', now(), NULL);
    INSERT INTO organization_branding (organization_id, brand_primary_color) VALUES
      ('${org}', '#883355');
  `),
  ).resolves.toBeDefined()
}

async function assertPolicy(pool: pg.Pool) {
  const insert = (plan: string | null, restrictions: unknown) =>
    pool.query(
      'INSERT INTO organization_entitlements (organization_id, plan, overrides) VALUES ($1,$2,$3)',
      [org, plan, JSON.stringify(restrictions)],
    )
  await expect(insert('enterprise', {})).rejects.toMatchObject({
    code: '23514',
    constraint: 'organization_entitlements_plan_check',
  })
  for (const column of ['overrides', 'revision', 'updated_at']) {
    await expect(
      pool.query(
        `INSERT INTO organization_entitlements (organization_id, ${column}) VALUES ($1,NULL)`,
        [org],
      ),
    ).rejects.toMatchObject({ code: '23502', column })
  }
  for (const [plan, restrictions] of [
    [null, { webhooks: false }],
    ['free', []],
    ['free', null],
    ['free', { 'team.members': 2 }],
    ['pro', { 'team.members': 2 }],
    ['free', { 'api.requestsPerMinute': 61 }],
    ['team', { 'api.requestsPerMinute': 601 }],
    ['team', { 'team.members': 1.5 }],
    ['team', { 'team.members': '1' }],
    ['team', { 'team.members': -1 }],
    ['team', { 'team.unknown': false }],
    ['team', { webhooks: true }],
    ['team', { slack: 0 }],
    ['team', { 'embed.origins': ['https://*.example.test'] }],
    ['team', { 'embed.origins': ['http://remote.example.test'] }],
    ['team', { 'embed.origins': ['https://one.test', 'https://one.test'] }],
    ['team', { 'embed.origins': [null] }],
    ['team', { 'embed.origins': Array.from({ length: 33 }, (_, i) => `https://${i}.test`) }],
  ] as const) {
    await expect(insert(plan, restrictions)).rejects.toMatchObject({
      code: '23514',
      constraint: 'organization_entitlements_overrides_check',
    })
  }
  await expect(
    pool.query('INSERT INTO organization_entitlements (organization_id, revision) VALUES ($1,2)', [
      org,
    ]),
  ).rejects.toMatchObject({ code: '23514' })
  await expect(
    pool.query(
      `INSERT INTO organization_entitlements (organization_id, updated_at) VALUES ($1,'2000-01-01 UTC')
    RETURNING plan, overrides, revision`,
      [org],
    ),
  ).resolves.toMatchObject({ rows: [{ plan: null, overrides: {}, revision: 1 }] })
  await expect(insert('free', {})).rejects.toMatchObject({
    code: '23505',
    constraint: 'organization_entitlements_pkey',
  })
  for (const revision of [0, 1, 3]) {
    await expect(
      pool.query('UPDATE organization_entitlements SET revision = $1 WHERE organization_id = $2', [
        revision,
        org,
      ]),
    ).rejects.toMatchObject({ code: '23514' })
  }
  await expect(
    pool.query(
      'UPDATE organization_entitlements SET organization_id = $1, revision = 2 WHERE organization_id = $2',
      [other, org],
    ),
  ).rejects.toMatchObject({ code: '23514' })
  const overrides = {
    'team.members': 8,
    webhooks: false,
    'embed.origins': ['https://portal.test', 'http://localhost:8080'],
  }
  await expect(
    pool.query(
      `UPDATE organization_entitlements SET plan='team', overrides=$1, revision=2
    WHERE organization_id=$2 RETURNING updated_at > '2000-01-01 UTC' AS touched, overrides`,
      [overrides, org],
    ),
  ).resolves.toMatchObject({ rows: [{ touched: true, overrides }] })
}

async function assertHistory(pool: pg.Pool) {
  const before = { revision: 0, plan: null, overrides: {} }
  const after = { revision: 1, plan: 'pro', overrides: { webhooks: false } }
  const insert = (
    revision = 1,
    previous: unknown = before,
    next: unknown = after,
    actor = 'ops',
    reason = 'Pilot',
  ) =>
    pool.query(
      `INSERT INTO organization_entitlement_history
      (organization_id,revision,before_policy,after_policy,actor,reason) VALUES ($1,$2,$3,$4,$5,$6)`,
      [org, revision, previous, next, actor, reason],
    )
  await expect(insert(0, { ...before, revision: -1 }, before)).rejects.toMatchObject({
    code: '23514',
    constraint: 'organization_entitlement_history_revision_check',
  })
  for (const [constraint, operation] of [
    ['before', () => insert(1, after)],
    ['after', () => insert(1, before, { ...after, overrides: { webhooks: true } })],
    ['after', () => insert(1, before, { ...after, metadata: 'extra' })],
    ['actor', () => insert(1, before, after, '\t')],
    ['actor', () => insert(1, before, after, 'x'.repeat(129))],
    ['reason', () => insert(1, before, after, 'ops', ' ')],
    ['reason', () => insert(1, before, after, 'ops', 'x'.repeat(513))],
  ] as const) {
    await expect(operation()).rejects.toMatchObject({
      code: '23514',
      constraint: `organization_entitlement_history_${constraint}_check`,
    })
  }
  await expect(insert()).resolves.toMatchObject({ rowCount: 1 })
  await expect(insert()).rejects.toMatchObject({
    code: '23505',
    constraint: 'organization_entitlement_history_pkey',
  })
  for (const column of ['before_policy', 'after_policy', 'actor', 'reason', 'created_at']) {
    await expect(
      pool.query(
        `UPDATE organization_entitlement_history SET ${column}=NULL WHERE organization_id=$1`,
        [org],
      ),
    ).rejects.toMatchObject({ code: '23502', column })
  }
}

async function assertCounters(pool: pg.Pool) {
  const minute = '2032-03-14T06:59:00Z'
  const insert = (id: string, start = minute, count: number | null = 1) =>
    pool.query(
      `INSERT INTO organization_api_minute_counters (organization_id,minute_start,request_count)
      VALUES ($1,$2,$3) RETURNING expires_at`,
      [id, start, count],
    )
  await expect(insert(org, minute, null)).rejects.toMatchObject({
    code: '23502',
    column: 'request_count',
  })
  await expect(insert(org, minute, 0)).rejects.toMatchObject({
    code: '23514',
    constraint: 'organization_api_minute_counters_request_count_check',
  })
  for (const start of ['infinity', '2032-03-14T06:59:00.001Z']) {
    await expect(insert(org, start)).rejects.toMatchObject({
      code: '23514',
      constraint: 'organization_api_minute_counters_minute_start_check',
    })
  }
  await expect(insert(org)).resolves.toMatchObject({
    rows: [{ expires_at: new Date('2032-03-14T07:00:00Z') }],
  })
  await expect(insert(other)).resolves.toMatchObject({ rowCount: 1 })
  await expect(insert(org, '2032-03-14T01:59:00-05:00')).rejects.toMatchObject({
    code: '23505',
    constraint: 'organization_api_minute_counters_pkey',
  })
  await expect(insert(org, '2032-03-14T07:00:00Z')).resolves.toMatchObject({ rowCount: 1 })
  await expect(
    pool.query(`SELECT indexdef FROM pg_indexes WHERE schemaname = 'public'
    AND indexname = 'organization_api_minute_counters_expiry'`),
  ).resolves.toMatchObject({
    rows: [{ indexdef: expect.stringContaining('(expires_at)') }],
  })
}

async function assertProtections(pool: pg.Pool) {
  await seed(pool)
  await assertPolicy(pool)
  await assertHistory(pool)
  await assertCounters(pool)
  await expect(
    pool.query('DELETE FROM auth.organization WHERE id=$1', [org]),
  ).resolves.toMatchObject({ rowCount: 1 })
  for (const table of tables) {
    await expect(
      pool.query(`SELECT * FROM ${table} WHERE organization_id=$1`, [org]),
    ).resolves.toMatchObject({ rowCount: 0 })
  }
  await expect(
    pool.query(
      'SELECT request_count FROM organization_api_minute_counters WHERE organization_id=$1',
      [other],
    ),
  ).resolves.toMatchObject({ rows: [{ request_count: 1 }] })
}

describe.skipIf(!serverUrl)('organization entitlement migration', () => {
  const replay = useMigrationReplay(serverUrl as string, migration)

  it(
    'preserves existing organizations and branding without assigning a plan on upgrade or rerun',
    async () => {
      const upgraded = await replay.predecessor.clone(undefined, { migrate: false })
      let fresh: TestDatabase | undefined
      try {
        const { pool } = upgraded
        await seed(pool)
        const organizations = () =>
          pool.query(`SELECT to_jsonb(o) AS organization, to_jsonb(b) AS branding
        FROM auth.organization o LEFT JOIN organization_branding b ON b.organization_id=o.id ORDER BY o.id`)
        const { rows } = await organizations()
        await copyFile(join(migrationsDir, migration), join(replay.directory, migration))
        await expect(runMigrations(pool, replay.directory)).resolves.toEqual([migration])
        fresh = await createTestDatabase(serverUrl as string, undefined, { migrate: false })
        expect((await runMigrations(fresh.pool, replay.directory)).at(-1)).toBe(migration)
        expect(await snapshotSchema(pool)).toEqual(await snapshotSchema(fresh.pool))
        for (const database of [pool, fresh.pool]) {
          await expect(runMigrations(database, replay.directory)).resolves.toEqual([])
          for (const table of tables) {
            await expect(database.query(`SELECT * FROM ${table}`)).resolves.toMatchObject({
              rowCount: 0,
            })
          }
        }
        await expect(organizations()).resolves.toMatchObject({ rows })
        await expect(
          pool.query(
            `INSERT INTO organization_api_minute_counters (organization_id) VALUES ($1)
        RETURNING minute_start = date_trunc('minute',statement_timestamp(),'UTC') AS current_minute,
        (expires_at - minute_start) = interval '1 minute' AS expires, request_count`,
            [org],
          ),
        ).resolves.toMatchObject({
          rows: [{ current_minute: true, expires: true, request_count: 1 }],
        })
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
