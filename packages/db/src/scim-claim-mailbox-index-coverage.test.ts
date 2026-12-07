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
const migration = '0209_scim_claim_mailbox_index.sql'
const mailboxIndex = 'scim_claims_unfinished_mailbox_idx'
const organizationId = '00000000-0000-4000-8000-000000000901'
const connectionId = '00000000-0000-4000-8000-000000000902'
const otherOrganizationId = '00000000-0000-4000-8000-000000000903'
const otherConnectionId = '00000000-0000-4000-8000-000000000904'

// Mirror the SCIM create conflict query, including its same-scope join and limit.
const competingClaim = `
  SELECT claim.id
  FROM scim_user_claims AS claim
  INNER JOIN scim_users AS entry ON entry.id = claim.scim_user_id
    AND entry.organization_id = claim.organization_id
    AND entry.connection_id = claim.connection_id
  WHERE claim.organization_id = $1 AND claim.connection_id = $2
    AND lower(btrim(claim.work_email)) = $3
    AND claim.completed_at IS NULL AND claim.invalidated_at IS NULL
    AND entry.retired_at IS NULL AND claim.expires_at > clock_timestamp()
  LIMIT 1
`

async function seedClaims(pool: pg.Pool, count: number) {
  await expect(
    pool.query(
      `INSERT INTO auth.organization (id, name, slug, "createdAt")
       VALUES ($1, 'Large SCIM directory', 'large-scim-directory', now()),
              ($2, 'Other SCIM directory', 'other-scim-directory', now())`,
      [organizationId, otherOrganizationId],
    ),
  ).resolves.toMatchObject({ rowCount: 2 })
  await expect(
    pool.query('INSERT INTO scim_connections (id, organization_id) VALUES ($1, $2), ($3, $4)', [
      connectionId,
      organizationId,
      otherConnectionId,
      otherOrganizationId,
    ]),
  ).resolves.toMatchObject({ rowCount: 2 })
  await expect(
    pool.query(
      `INSERT INTO scim_users (organization_id, connection_id, user_name, work_email, active)
       SELECT $1, $2, 'worker-' || n, 'worker-' || n || '@example.test', n % 12 <> 0
       FROM generate_series(1, $3::int) AS n`,
      [organizationId, connectionId, count],
    ),
  ).resolves.toMatchObject({ rowCount: count })
  await expect(
    pool.query(
      `INSERT INTO scim_user_claims
         (organization_id, connection_id, scim_user_id, work_email, purpose, expires_at)
       SELECT organization_id, connection_id, id, work_email, 'sso_enrollment', now() + interval '48 hours'
       FROM scim_users WHERE organization_id = $1 AND connection_id = $2`,
      [organizationId, connectionId],
    ),
  ).resolves.toMatchObject({ rowCount: count })
}

async function seedMailboxHistory(pool: pg.Pool) {
  await pool.query(
    `WITH entries AS (
       INSERT INTO scim_users (organization_id, connection_id, user_name, work_email, active)
       VALUES ($1, $2, 'current', ' Enrollee@Example.Test ', false),
              ($1, $2, 'expired', 'enrollee@example.test', true),
              ($1, $2, 'closed', 'enrollee@example.test', true),
              ($3, $4, 'other-team', 'enrollee@example.test', true)
       RETURNING id, organization_id, connection_id, work_email, user_name
     )
     INSERT INTO scim_user_claims
       (organization_id, connection_id, scim_user_id, work_email, purpose, created_at, expires_at,
        invalidated_at)
     SELECT organization_id, connection_id, id, work_email, 'sso_enrollment',
       CASE WHEN user_name = 'expired' THEN now() - interval '72 hours' ELSE now() - interval '47 hours' END,
       CASE WHEN user_name = 'expired' THEN now() - interval '24 hours' ELSE now() + interval '1 hour' END,
       CASE WHEN user_name = 'closed' THEN now() - interval '1 hour' ELSE NULL END
     FROM entries`,
    [organizationId, connectionId, otherOrganizationId, otherConnectionId],
  )
}

async function directoryRows(pool: pg.Pool) {
  return (
    await pool.query(`
      SELECT 'entry' AS kind, id, to_jsonb(entry)::text AS data, xmin::text, ctid::text
      FROM scim_users AS entry
      UNION ALL
      SELECT 'claim', id, to_jsonb(claim)::text, xmin::text, ctid::text
      FROM scim_user_claims AS claim
      ORDER BY kind, id
    `)
  ).rows
}

async function explainMailboxMiss(pool: pg.Pool) {
  await pool.query('ANALYZE scim_users; ANALYZE scim_user_claims')
  const result = await pool.query<{ 'QUERY PLAN': string }>(
    `EXPLAIN (ANALYZE, BUFFERS) ${competingClaim}`,
    [organizationId, connectionId, 'new-hire@example.test'],
  )
  return result.rows.map((row) => row['QUERY PLAN']).join('\n')
}

describe.skipIf(!serverUrl)('SCIM unfinished claim mailbox index', () => {
  const replay = useMigrationReplay(serverUrl as string, migration)

  it(
    'preserves predecessor rows and matching behavior, matches fresh install and reruns as a no-op',
    async () => {
      const { directory, predecessor } = replay
      const upgraded = await predecessor.clone(undefined, { migrate: false })
      let fresh: TestDatabase | undefined
      try {
        const { pool } = upgraded
        await seedClaims(pool, 2)
        await seedMailboxHistory(pool)
        const before = await directoryRows(pool)
        expect(before).toHaveLength(12)
        const currentClaim = await pool.query(
          "SELECT id FROM scim_user_claims WHERE work_email = ' Enrollee@Example.Test '",
        )
        expect(currentClaim.rowCount).toBe(1)
        const match = () =>
          pool.query(competingClaim, [organizationId, connectionId, 'enrollee@example.test'])
        expect((await match()).rows).toEqual(currentClaim.rows)

        await copyFile(join(migrationsDir, migration), join(directory, migration))
        expect(await runMigrations(pool, directory)).toEqual([migration])
        expect((await match()).rows).toEqual(currentClaim.rows)
        expect(await directoryRows(pool)).toEqual(before)

        fresh = await createTestDatabase(serverUrl as string, undefined, { migrate: false })
        expect((await runMigrations(fresh.pool, directory)).at(-1)).toBe(migration)
        expect(await snapshotSchema(fresh.pool)).toEqual(await snapshotSchema(pool))
        expect(await runMigrations(fresh.pool, directory)).toEqual([])
        expect(await runMigrations(pool, directory)).toEqual([])
        expect(await directoryRows(pool)).toEqual(before)
      } finally {
        await Promise.all([fresh?.drop(), upgraded.drop()])
      }
    },
    MIGRATION_REPLAY_TIMEOUT,
  )

  it(
    'replaces the scan of 50,000 claims with a scoped mailbox lookup',
    async () => {
      const { directory, predecessor } = replay
      const upgraded = await predecessor.clone(undefined, { migrate: false })
      try {
        await seedClaims(upgraded.pool, 50_000)
        const before = await explainMailboxMiss(upgraded.pool)
        expect(before).toContain('Seq Scan on scim_user_claims claim')
        expect(before).toContain('Rows Removed by Filter: 50000')

        await copyFile(join(migrationsDir, migration), join(directory, migration))
        expect(await runMigrations(upgraded.pool, directory)).toEqual([migration])
        const after = await explainMailboxMiss(upgraded.pool)
        expect(after).toContain(mailboxIndex)
        expect(after).not.toContain('Seq Scan on scim_user_claims claim')
      } finally {
        await upgraded.drop()
      }
    },
    MIGRATION_REPLAY_TIMEOUT,
  )

  it(
    'fails the lookup plan assertion when the mailbox index is dropped',
    async () => {
      const report = await checkConstraintCoverage({
        serverUrl: serverUrl as string,
        migration,
        predecessorTemplate: replay.predecessor,
        assertions: async (pool) => {
          await seedClaims(pool, 5_000)
          expect(await explainMailboxMiss(pool)).toContain(mailboxIndex)
        },
      })
      expect(report.problems).toEqual([])
      expect(report.results.map(({ status }) => status)).toEqual(['covered'])
    },
    MIGRATION_COVERAGE_TIMEOUT,
  )
})
