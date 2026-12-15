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
  otherOrg,
  token,
  user,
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
const migration = '0208_scim_sso_binding.sql'
const provider = id(101)
const foreignProvider = id(102)
const domain = id(103)
const secondInvitation = id(104)
const invitedUser = id(105)
const invitedClaim = id(106)

async function seed(pool: pg.Pool) {
  await expect(
    pool.query(`
      INSERT INTO auth.organization (id, name, slug, "createdAt") VALUES
        ('${org}', 'Directory team', 'binding-team', now()),
        ('${otherOrg}', 'Other team', 'binding-other-team', now());
      INSERT INTO auth."user" (id, name, email, "emailVerified") VALUES
        ('${account}', 'Directory owner', 'owner@example.test', true);
      INSERT INTO auth.member (id, "organizationId", "userId", role, "createdAt") VALUES
        ('${member}', '${org}', '${account}', 'owner', now());
      INSERT INTO auth.invitation (id, "organizationId", email, role, status, "expiresAt", "inviterId") VALUES
        ('${invitation}', '${org}', 'invitee@example.test', 'member', 'pending', now() + interval '48 hours', '${account}'),
        ('${secondInvitation}', '${org}', 'new@example.test', 'member', 'pending', now() + interval '48 hours', '${account}');
      INSERT INTO scim_connections (id, organization_id) VALUES ('${connection}', '${org}');
      INSERT INTO scim_provisioning_tokens (id, organization_id, name, token_hash) VALUES
        ('${token}', '${org}', 'Synthetic token', repeat('a', 43));
      INSERT INTO scim_users (id, organization_id, connection_id, user_name, work_email) VALUES
        ('${user}', '${org}', '${connection}', 'New', 'new@example.test'),
        ('${invitedUser}', '${org}', '${connection}', 'Invitee', 'invitee@example.test');
      INSERT INTO sso_providers (id, organization_id, protocol, display_name, issuer, client_id, configuration, enabled) VALUES
        ('${provider}', '${org}', 'oidc', 'Same team', 'https://idp.example.test', 'team', decode('01' || repeat('00', 29), 'hex'), true),
        ('${foreignProvider}', '${otherOrg}', 'oidc', 'Other team', 'https://idp.other.test', 'other', decode('01' || repeat('00', 29), 'hex'), true);
      INSERT INTO sso_domains (id, organization_id, name, challenge_digest, challenge_expires_at, claimed_at,
                               verified_at, verification_expires_at, last_checked_at, last_check_outcome)
        VALUES ('${domain}', '${org}', 'example.test', repeat('a', 64), now() + interval '1 day', now(),
                now(), now() + interval '30 days', now(), 'positive');
      INSERT INTO sso_provider_domains (organization_id, provider_id, domain_id)
        VALUES ('${org}', '${provider}', '${domain}');
    `),
  ).resolves.toBeDefined()
}

async function predecessorRows(pool: pg.Pool) {
  return (
    await pool.query(`
      SELECT 'connection' AS kind, to_jsonb(c) - ARRAY['sso_provider_id', 'sso_binding_revision'] AS data,
        xmin::text, ctid::text FROM scim_connections c
      UNION ALL SELECT 'token', to_jsonb(t), xmin::text, ctid::text FROM scim_provisioning_tokens t
      UNION ALL SELECT 'token_scope', to_jsonb(t), xmin::text, ctid::text FROM scim_token_connections t
      UNION ALL SELECT 'user', to_jsonb(u), xmin::text, ctid::text FROM scim_users u
      UNION ALL SELECT 'claim', to_jsonb(c), xmin::text, ctid::text FROM scim_user_claims c
      UNION ALL SELECT 'invitation', to_jsonb(i), xmin::text, ctid::text FROM auth.invitation i
      UNION ALL SELECT 'provider', to_jsonb(p), xmin::text, ctid::text FROM sso_providers p
      UNION ALL SELECT 'domain', to_jsonb(d), xmin::text, ctid::text FROM sso_domains d
      UNION ALL SELECT 'provider_domain', to_jsonb(d), xmin::text, ctid::text FROM sso_provider_domains d
      ORDER BY kind, data`)
  ).rows
}

const readBinding = (pool: pg.Pool) =>
  pool.query('SELECT sso_provider_id, sso_binding_revision FROM scim_connections WHERE id = $1', [
    connection,
  ])

const setBinding = (pool: pg.Pool, providerId: string | null) =>
  pool.query(
    `UPDATE scim_connections SET sso_provider_id = $2 WHERE id = $1
     RETURNING sso_provider_id, sso_binding_revision`,
    [connection, providerId],
  )

const invitationWrite = (pool: pg.Pool, claimId: string, invitationId: string) =>
  pool.query('UPDATE scim_user_claims SET invitation_id = $2 WHERE id = $1', [
    claimId,
    invitationId,
  ])

const insertClaim = (
  pool: pg.Pool,
  claimId: string,
  userId: string,
  mailbox: string,
  purpose: string | null,
  invitationId: string | null,
) =>
  pool.query(
    `INSERT INTO scim_user_claims (id, organization_id, connection_id, scim_user_id, work_email,
                                  expires_at, purpose, invitation_id)
     VALUES ($1, $2, $3, $4, $5, now() + interval '48 hours', $6, $7)`,
    [claimId, org, connection, userId, mailbox, purpose, invitationId],
  )

async function assertStorageProtections(pool: pg.Pool) {
  await seed(pool)
  await expect(readBinding(pool)).resolves.toMatchObject({
    rows: [{ sso_provider_id: null, sso_binding_revision: 1 }],
  })
  for (const [revision, error] of [
    [null, { code: '23502', column: 'sso_binding_revision' }],
    [0, { code: '23514', constraint: 'scim_connections_sso_binding_revision_check' }],
  ] as const) {
    await expect(
      pool.query(
        'INSERT INTO scim_connections (organization_id, sso_binding_revision) VALUES ($1, $2)',
        [otherOrg, revision],
      ),
    ).rejects.toMatchObject(error)
  }
  await expect(setBinding(pool, foreignProvider)).rejects.toMatchObject({
    code: '23503',
    constraint: 'scim_connections_sso_provider_scope',
  })
  for (const [providerId, revision] of [
    [provider, 2],
    [provider, 2],
    [null, 3],
    [provider, 4],
  ] as const) {
    await expect(setBinding(pool, providerId)).resolves.toMatchObject({
      rows: [{ sso_provider_id: providerId, sso_binding_revision: revision }],
    })
  }
  await expect(
    pool.query('UPDATE scim_connections SET sso_binding_revision = 1 WHERE id = $1', [connection]),
  ).resolves.toMatchObject({ rowCount: 1 })
  await expect(readBinding(pool)).resolves.toMatchObject({
    rows: [{ sso_provider_id: provider, sso_binding_revision: 4 }],
  })
  await expect(
    pool.query(
      'UPDATE sso_providers SET retired_at = clock_timestamp(), enabled = false WHERE id = $1',
      [provider],
    ),
  ).resolves.toMatchObject({ rowCount: 1 })
  await expect(readBinding(pool)).resolves.toMatchObject({
    rows: [{ sso_provider_id: null, sso_binding_revision: 5 }],
  })

  await expect(
    insertClaim(pool, claim, user, 'new@example.test', null, null),
  ).rejects.toMatchObject({ code: '23514', constraint: 'scim_claims_require_purpose' })
  await expect(
    insertClaim(pool, claim, user, 'new@example.test', 'sso_enrollment', null),
  ).resolves.toMatchObject({ rowCount: 1 })
  await expect(
    insertClaim(pool, invitedClaim, invitedUser, 'invitee@example.test', 'invitation', invitation),
  ).resolves.toMatchObject({ rowCount: 1 })
  await expect(invitationWrite(pool, invitedClaim, secondInvitation)).rejects.toMatchObject({
    code: '23514',
    constraint: 'scim_claims_preserve_invitation',
  })
  await expect(
    pool.query('DELETE FROM auth.invitation WHERE id = $1', [invitation]),
  ).resolves.toMatchObject({ rowCount: 1 })
  await expect(
    pool.query('SELECT invitation_id, purpose FROM scim_user_claims WHERE id = $1', [invitedClaim]),
  ).resolves.toMatchObject({ rows: [{ invitation_id: null, purpose: 'invitation' }] })
  await expect(invitationWrite(pool, invitedClaim, secondInvitation)).rejects.toMatchObject({
    code: '23514',
    constraint: 'scim_claims_preserve_invitation',
  })
}

describe.skipIf(!serverUrl)('SCIM-to-SSO provider binding storage', () => {
  const replay = useMigrationReplay(serverUrl as string, migration)

  it(
    'preserves the populated predecessor, matches fresh install and reapplies nothing',
    async () => {
      const { directory, predecessor } = replay
      const upgraded = await predecessor.clone(undefined, { migrate: false })
      let fresh: TestDatabase | undefined
      try {
        await seed(upgraded.pool)
        await insertClaim(upgraded.pool, claim, user, 'new@example.test', null, null)
        await insertClaim(
          upgraded.pool,
          invitedClaim,
          invitedUser,
          'invitee@example.test',
          'invitation',
          invitation,
        )
        const before = await predecessorRows(upgraded.pool)
        expect(before).toHaveLength(13)
        await copyFile(join(migrationsDir, migration), join(directory, migration))
        expect(await runMigrations(upgraded.pool, directory)).toEqual([migration])
        expect(await predecessorRows(upgraded.pool)).toEqual(before)
        await expect(readBinding(upgraded.pool)).resolves.toMatchObject({
          rows: [{ sso_provider_id: null, sso_binding_revision: 1 }],
        })
        // The same team's otherwise valid invitation must not acquire a historical claim.
        await expect(invitationWrite(upgraded.pool, claim, secondInvitation)).rejects.toMatchObject(
          {
            code: '23514',
            constraint: 'scim_claims_preserve_invitation',
          },
        )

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
    'fails a storage assertion when any migration object is dropped',
    async () => {
      const report = await checkConstraintCoverage({
        serverUrl: serverUrl as string,
        migration,
        predecessorTemplate: replay.predecessor,
        assertions: assertStorageProtections,
      })
      expect(report.problems).toEqual([])
      expect(report.results.map(({ status }) => status)).toEqual(Array(7).fill('covered'))
    },
    MIGRATION_COVERAGE_TIMEOUT,
  )
})
