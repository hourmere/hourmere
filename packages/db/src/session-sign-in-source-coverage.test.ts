import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type pg from 'pg'
import { describe, expect, it } from 'vitest'
import { migrationsDir, runMigrations } from './migrate.ts'
import { identityFixture, proofValues } from './sso-identity-fixtures.ts'
import { insert } from './sso-storage-fixtures.ts'
import { checkConstraintCoverage } from './testing/constraint-coverage.ts'
import {
  MIGRATION_COVERAGE_TIMEOUT,
  MIGRATION_REPLAY_TIMEOUT,
  useMigrationReplay,
} from './testing/migration-replay.ts'
import { createTestDatabase, type TestDatabase } from './testing.ts'
import { snapshotSchema } from './upgrade-schema-snapshot.ts'

const serverUrl = process.env.DATABASE_URL
const migration = '0210_session_sign_in_source.sql'

async function seedPredecessor(pool: pg.Pool) {
  const client = await pool.connect()
  try {
    const fixture = await identityFixture(client)
    await client.query('UPDATE auth.session SET "activeOrganizationId" = $1 WHERE id = $2', [
      fixture.team,
      fixture.sessions[fixture.member],
    ])
    await client.query('UPDATE auth.session SET "activeOrganizationId" = $1 WHERE id = $2', [
      fixture.personal,
      fixture.sessions[fixture.personalUser],
    ])
    await insert(client, 'sso_browser_proofs', proofValues(fixture))
  } finally {
    client.release()
  }
}

async function historicalRows(pool: pg.Pool) {
  const { rows } = await pool.query(`
    SELECT 'session' AS kind, id, md5((to_jsonb(s) - 'sign_in_source')::text) AS data,
      xmin::text, ctid::text
    FROM auth.session s
    UNION ALL
    SELECT 'proof', id, md5(to_jsonb(p)::text), xmin::text, ctid::text FROM sso_browser_proofs p
    ORDER BY 1, 2`)
  return rows
}

async function storageAssertions(pool: pg.Pool) {
  const users = pool.query<{ id: string }>(
    `INSERT INTO auth."user" (email,name,"emailVerified")
     VALUES ('session-origin@example.test','Session origin fixture',true) RETURNING id`,
  )
  await expect(users).resolves.toMatchObject({ rowCount: 1 })
  const userId = (await users).rows[0]?.id
  const write = (token: string, source: string | null) =>
    pool.query(
      `INSERT INTO auth.session ("userId",token,"updatedAt","expiresAt",sign_in_source)
       VALUES ($1,$2,now(),now() + interval '7 days',$3) RETURNING sign_in_source`,
      [userId, token, source],
    )
  await expect(write('invalid-source', 'not-a-method')).rejects.toMatchObject({
    code: '23514',
    constraint: 'session_sign_in_source_check',
  })
  await expect(write('null-source', null)).rejects.toMatchObject({
    code: '23502',
    column: 'sign_in_source',
  })
  for (const source of ['unknown', 'mailbox', 'google', 'microsoft', 'oidc', 'saml'])
    await expect(write(source, source)).resolves.toMatchObject({
      rows: [{ sign_in_source: source }],
    })
  await expect(
    pool.query(
      `
      INSERT INTO auth.session ("userId",token,"updatedAt","expiresAt")
      VALUES ($1,'omitted-source',now(),now() + interval '7 days') RETURNING sign_in_source`,
      [userId],
    ),
  ).resolves.toMatchObject({ rows: [{ sign_in_source: 'unknown' }] })
  await expect(
    pool.query(`UPDATE auth.session SET "expiresAt" = "expiresAt" + interval '1 hour'
      WHERE token = 'oidc' RETURNING sign_in_source`),
  ).resolves.toMatchObject({ rows: [{ sign_in_source: 'oidc' }] })
  for (const from of ['unknown', 'oidc', 'saml'])
    await expect(
      pool.query(`UPDATE auth.session SET sign_in_source = 'mailbox' WHERE token = $1`, [from]),
    ).rejects.toMatchObject({ code: '23514', constraint: 'session_sign_in_source_immutable' })
}

describe.skipIf(!serverUrl)('session sign-in source migration', () => {
  const replay = useMigrationReplay(serverUrl as string, migration)

  it(
    'resumes validation with a writer present, preserves populated rows and matches a fresh install',
    async () => {
      const { directory, predecessor } = replay
      const upgraded = await predecessor.clone(undefined, { migrate: false })
      let fresh: TestDatabase | undefined
      try {
        await seedPredecessor(upgraded.pool)
        const before = await historicalRows(upgraded.pool)
        expect(before).toHaveLength(7)
        const stagedMigration = join(directory, migration)
        const source = await readFile(join(migrationsDir, migration), 'utf8')
        const readConstraint = () =>
          upgraded.pool.query(`SELECT convalidated FROM pg_catalog.pg_constraint
            WHERE conrelid = 'auth.session'::regclass AND conname = 'session_sign_in_source_check'`)
        // Fail the validation transaction after the scan, before the runner records success.
        await writeFile(stagedMigration, `${source}\nSELECT 1 / 0;\n`)
        try {
          await expect(runMigrations(upgraded.pool, directory)).rejects.toMatchObject({
            cause: { code: '22012' },
          })
        } finally {
          await writeFile(stagedMigration, source)
        }
        await expect(readConstraint()).resolves.toMatchObject({ rows: [{ convalidated: false }] })

        const writer = await upgraded.pool.connect()
        try {
          await writer.query('BEGIN')
          await writer.query('LOCK TABLE auth.session IN ROW EXCLUSIVE MODE')
          expect(await runMigrations(upgraded.pool, directory)).toEqual([migration])
        } finally {
          await writer.query('ROLLBACK').finally(() => writer.release())
        }
        await expect(readConstraint()).resolves.toMatchObject({ rows: [{ convalidated: true }] })
        expect(await historicalRows(upgraded.pool)).toEqual(before)
        await expect(
          upgraded.pool.query('SELECT DISTINCT sign_in_source FROM auth.session'),
        ).resolves.toMatchObject({ rows: [{ sign_in_source: 'unknown' }] })

        fresh = await createTestDatabase(serverUrl as string, undefined, { migrate: false })
        expect((await runMigrations(fresh.pool, directory)).at(-1)).toBe(migration)
        expect(await snapshotSchema(fresh.pool)).toEqual(await snapshotSchema(upgraded.pool))
        expect(await runMigrations(fresh.pool, directory)).toEqual([])
        expect(await runMigrations(upgraded.pool, directory)).toEqual([])
        expect(await historicalRows(upgraded.pool)).toEqual(before)
      } finally {
        await Promise.all([fresh?.drop(), upgraded.drop()])
      }
    },
    MIGRATION_REPLAY_TIMEOUT,
  )

  it(
    'fails an assertion when any session-source protection is dropped',
    async () => {
      const report = await checkConstraintCoverage({
        serverUrl: serverUrl as string,
        migration,
        predecessorTemplate: replay.predecessor,
        assertions: storageAssertions,
      })
      expect(report.problems).toEqual([])
    },
    MIGRATION_COVERAGE_TIMEOUT,
  )
})
