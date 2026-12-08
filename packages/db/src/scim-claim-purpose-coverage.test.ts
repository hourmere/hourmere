import { copyFile } from 'node:fs/promises'
import { join } from 'node:path'
import type pg from 'pg'
import { describe, expect, it } from 'vitest'
import { migrationsDir, runMigrations } from './migrate.ts'
import {
  account,
  claim,
  connection,
  id,
  invitation,
  member,
  org,
} from './scim-identity-protections.ts'
import { checkConstraintCoverage } from './testing/constraint-coverage.ts'
import {
  MIGRATION_COVERAGE_TIMEOUT,
  MIGRATION_REPLAY_TIMEOUT,
  useMigrationReplay,
} from './testing/migration-replay.ts'
import { createTestDatabase, type TestDatabase } from './testing.ts'
import { snapshotSchema } from './upgrade-schema-snapshot.ts'

const serverUrl = process.env.DATABASE_URL
const migration = '0207_scim_claim_purpose.sql'
const invitedUser = id(90)
const retiredUser = id(91)
const replacementUser = id(92)
const replacementClaim = id(93)
const retainedAccount = id(94)
const retainedMember = id(95)

async function seedDirectory(pool: pg.Pool) {
  await expect(
    pool.query(`
      INSERT INTO auth.organization (id, name, slug, "createdAt") VALUES
        ('${org}', 'Directory team', 'claim-purpose-team', now());
      INSERT INTO auth."user" (id, name, email, "emailVerified") VALUES
        ('${account}', 'Directory owner', 'owner@example.test', true),
        ('${retainedAccount}', 'Retained member', 'retained@example.test', true);
      INSERT INTO auth.member (id, "organizationId", "userId", role, "createdAt") VALUES
        ('${member}', '${org}', '${account}', 'owner', now()),
        ('${retainedMember}', '${org}', '${retainedAccount}', 'member', now());
      INSERT INTO auth.invitation (id, "organizationId", email, role, status, "expiresAt", "inviterId") VALUES
        ('${invitation}', '${org}', 'invitee@example.test', 'member', 'pending', now() + interval '48 hours', '${account}');
      INSERT INTO scim_connections (id, organization_id) VALUES ('${connection}', '${org}');
      INSERT INTO scim_users (id, organization_id, connection_id, user_name, work_email, external_id) VALUES
        ('${invitedUser}', '${org}', '${connection}', 'Invitee', 'invitee@example.test', 'invitee-42');
    `),
  ).resolves.toBeDefined()
}

async function seedHistoricalClaims(pool: pg.Pool) {
  await seedDirectory(pool)
  await pool.query(`
    INSERT INTO scim_users (id, organization_id, connection_id, user_name, work_email, external_id,
                            active, retired_at, linked_user_id, linked_member_id) VALUES
      ('${retiredUser}', '${org}', '${connection}', 'Retained', 'retained@example.test', 'employee-17',
       false, now() - interval '1 day', '${retainedAccount}', '${retainedMember}'),
      ('${replacementUser}', '${org}', '${connection}', 'Retained', 'retained@example.test', 'employee-17',
       true, NULL, NULL, NULL);
    INSERT INTO scim_membership_blocks (organization_id, user_id, identity_email, source, kind, connection_id, scim_user_id)
      VALUES ('${org}', '${retainedAccount}', 'retained@example.test', 'scim', 'suspension', '${connection}', '${retiredUser}');
    INSERT INTO scim_user_claims (id, organization_id, connection_id, scim_user_id, invitation_id, work_email, expires_at) VALUES
      ('${claim}', '${org}', '${connection}', '${invitedUser}', '${invitation}', 'invitee@example.test', now() + interval '48 hours'),
      ('${replacementClaim}', '${org}', '${connection}', '${replacementUser}', NULL, 'retained@example.test', now() + interval '48 hours');
  `)
}

async function predecessorRows(pool: pg.Pool) {
  return (
    await pool.query(`
      SELECT 'user' AS kind, to_jsonb(u) - 'admission_revision' AS data, xmin::text, ctid::text FROM scim_users u
      UNION ALL SELECT 'claim', to_jsonb(c) - 'purpose', xmin::text, ctid::text FROM scim_user_claims c
      UNION ALL SELECT 'invitation', to_jsonb(i), xmin::text, ctid::text FROM auth.invitation i
      UNION ALL SELECT 'member', to_jsonb(m), xmin::text, ctid::text FROM auth.member m
      UNION ALL SELECT 'block', to_jsonb(b), xmin::text, ctid::text FROM scim_membership_blocks b
      ORDER BY kind, data`)
  ).rows
}

function insertClaim(pool: pg.Pool, purpose: string | null, invitationId: string | null) {
  return pool.query(
    `INSERT INTO scim_user_claims (id, organization_id, connection_id, scim_user_id, invitation_id, work_email, expires_at, purpose)
     VALUES ($1, $2, $3, $4, $5, 'invitee@example.test', now() + interval '48 hours', $6) RETURNING purpose`,
    [claim, org, connection, invitedUser, invitationId, purpose],
  )
}

async function assertInvitationPurpose(pool: pg.Pool) {
  await expect(insertClaim(pool, 'invitation', invitation)).resolves.toMatchObject({
    rows: [{ purpose: 'invitation' }],
  })
  await expect(
    pool.query('DELETE FROM auth.invitation WHERE id = $1', [invitation]),
  ).resolves.toMatchObject({
    rowCount: 1,
  })
  const readPurpose = () =>
    pool.query('SELECT invitation_id, purpose FROM scim_user_claims WHERE id = $1', [claim])
  await expect(readPurpose()).resolves.toMatchObject({
    rows: [{ invitation_id: null, purpose: 'invitation' }],
  })
  for (const purpose of ['sso_enrollment', 'retained_member_readmission', null]) {
    await expect(
      pool.query('UPDATE scim_user_claims SET purpose = $2 WHERE id = $1', [claim, purpose]),
      `a deleted invitation cannot convert its claim to ${purpose}`,
    ).rejects.toMatchObject({ code: '23514', constraint: 'scim_claims_preserve_purpose' })
  }
  await expect(readPurpose()).resolves.toMatchObject({
    rows: [{ invitation_id: null, purpose: 'invitation' }],
  })
}

async function assertStorageProtections(pool: pg.Pool) {
  await seedDirectory(pool)
  for (const [purpose, invitationId] of [
    ['unknown', null],
    ['sso_enrollment', invitation],
    ['retained_member_readmission', invitation],
  ] as const) {
    await expect(insertClaim(pool, purpose, invitationId)).rejects.toMatchObject({
      code: '23514',
      constraint: 'scim_claims_purpose_check',
    })
  }
  await assertInvitationPurpose(pool)

  const insertUser = (revision: number | null) =>
    pool.query(
      `INSERT INTO scim_users (organization_id, connection_id, user_name, admission_revision)
                VALUES ($1, $2, 'New User', $3)`,
      [org, connection, revision],
    )
  await expect(insertUser(null)).rejects.toMatchObject({
    code: '23502',
    column: 'admission_revision',
  })
  await expect(insertUser(0)).rejects.toMatchObject({
    code: '23514',
    constraint: 'scim_users_admission_revision_check',
  })
  await expect(
    pool.query('SELECT admission_revision FROM scim_users WHERE id = $1', [invitedUser]),
  ).resolves.toMatchObject({ rows: [{ admission_revision: 1 }] })
  for (const [change, admission_revision] of [
    ["display_name = 'New Display Name', admission_revision = 123", 1],
    ["work_email = ' INVITEE@example.test '", 1],
    ['active = false', 2],
    ['active = true', 3],
    ["work_email = 'changed@example.test'", 4],
    ['work_email = NULL', 5],
    ['active = false', 6],
    ['retired_at = clock_timestamp()', 7],
  ] as const) {
    await expect(
      pool.query(`UPDATE scim_users SET ${change} WHERE id = $1 RETURNING admission_revision`, [
        invitedUser,
      ]),
    ).resolves.toMatchObject({ rows: [{ admission_revision }] })
  }
}

describe.skipIf(!serverUrl)('SCIM claim purpose migration', () => {
  const replay = useMigrationReplay(serverUrl as string, migration)

  it(
    'preserves populated predecessor rows, matches a fresh install and reapplies nothing',
    async () => {
      const { directory, predecessor } = replay
      const upgraded = await predecessor.clone(undefined, { migrate: false })
      let fresh: TestDatabase | undefined
      try {
        await seedHistoricalClaims(upgraded.pool)
        const before = await predecessorRows(upgraded.pool)
        expect(before).toHaveLength(9)
        await copyFile(join(migrationsDir, migration), join(directory, migration))
        expect(await runMigrations(upgraded.pool, directory)).toEqual([migration])
        expect(await predecessorRows(upgraded.pool)).toEqual(before)
        await expect(
          upgraded.pool.query('SELECT purpose FROM scim_user_claims'),
        ).resolves.toMatchObject({
          rows: [{ purpose: null }, { purpose: null }],
        })
        await expect(
          upgraded.pool.query(
            "UPDATE scim_user_claims SET purpose = 'sso_enrollment' WHERE id = $1",
            [replacementClaim],
          ),
        ).rejects.toMatchObject({ code: '23514', constraint: 'scim_claims_preserve_purpose' })
        await expect(
          upgraded.pool.query('SELECT admission_revision FROM scim_users'),
        ).resolves.toMatchObject({
          rows: [{ admission_revision: 1 }, { admission_revision: 1 }, { admission_revision: 1 }],
        })

        fresh = await createTestDatabase(serverUrl as string, undefined, { migrate: false })
        expect((await runMigrations(fresh.pool, directory)).at(-1)).toBe(migration)
        expect(await snapshotSchema(fresh.pool)).toEqual(await snapshotSchema(upgraded.pool))
        expect(await runMigrations(fresh.pool, directory)).toEqual([])
        expect(await runMigrations(upgraded.pool, directory)).toEqual([])
        expect(await predecessorRows(upgraded.pool)).toEqual(before)
      } finally {
        await Promise.all([fresh?.drop(), upgraded.drop()])
      }
    },
    MIGRATION_REPLAY_TIMEOUT,
  )

  it(
    'keeps the invitation purpose after deletion and refuses claim conversion',
    async () => {
      const db = await createTestDatabase(serverUrl as string, undefined, { tag: 'scim_purpose' })
      try {
        await seedDirectory(db.pool)
        await assertInvitationPurpose(db.pool)
      } finally {
        await db.drop()
      }
    },
    MIGRATION_REPLAY_TIMEOUT,
  )

  it(
    'fails a storage assertion when any migration object is dropped',
    async () => {
      const report = await checkConstraintCoverage({
        serverUrl: serverUrl as string,
        migration,
        predecessorTemplate: replay.predecessor,
        assertions: assertStorageProtections,
      })
      expect(report.problems).toEqual([])
      expect(report.results.map(({ status }) => status)).toEqual(Array(5).fill('covered'))
    },
    MIGRATION_COVERAGE_TIMEOUT,
  )
})
