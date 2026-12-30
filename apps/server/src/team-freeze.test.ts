import { createHash, randomBytes, randomUUID } from 'node:crypto'
import {
  authenticateScimToken,
  ensurePersonalOrganization,
  freezeTeamAccess,
  TeamMappingDetachRequiredError,
  teamSsoAccess,
} from '@hourmere/auth'
import { createDb, type Db } from '@hourmere/db'
import { createTestDatabase, type TestDatabase } from '@hourmere/db/testing'
import { sql } from 'kysely'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  apiKey,
  bindingValues,
  freshProofValues,
  identityFixture,
  oauthGrant,
  proofValues,
  proveMailbox,
  signInValues,
} from '../../../packages/db/src/sso-identity-fixtures.ts'
import { insert } from '../../../packages/db/src/sso-storage-fixtures.ts'
import { lockOidcProvider } from './sso-oidc-attempt.ts'

const serverUrl = process.env.DATABASE_URL

describe.skipIf(!serverUrl)('pending team access', () => {
  let owned: TestDatabase
  let db: Db
  beforeAll(async () => {
    owned = await createTestDatabase(serverUrl as string)
    db = createDb(owned.pool)
  })
  afterAll(async () => {
    await owned?.drop()
  })

  async function freeze(team: string, owner: string) {
    return db.transaction().execute(async (trx) => {
      await trx
        .selectFrom('auth.organization')
        .select('id')
        .where('id', '=', team)
        .forUpdate()
        .executeTakeFirstOrThrow()
      const request = await trx
        .insertInto('deletion_requests')
        .values({
          scope: 'organization',
          subject_id: team,
          requested_by: owner,
          requested_at: sql`now()`,
          cancel_before: sql`now()+interval '672 hours'`,
          purge_before: sql`now()+interval '720 hours'`,
        })
        .returningAll()
        .executeTakeFirstOrThrow()
      await freezeTeamAccess(trx, team, request.requested_at)
      await trx
        .insertInto('deletion_barriers')
        .values({ scope: 'organization', subject_id: team, generation: request.generation })
        .execute()
      return request.generation
    })
  }

  it('holds the folded slug through pending, releasing only the live claim at root purge', async () => {
    const team = await db
      .insertInto('auth.organization')
      .values({ name: 'Slug fixture', slug: 'old-team', createdAt: new Date() })
      .returning('id')
      .executeTakeFirstOrThrow()
    await db
      .updateTable('auth.organization')
      .set({ slug: 'current-team' })
      .where('id', '=', team.id)
      .execute()
    const hold = () =>
      db
        .selectFrom('team_slug_reservations')
        .select('expires_at')
        .where('slug', '=', 'old-team')
        .executeTakeFirstOrThrow()
    const before = await hold()
    const generation = await freeze(team.id, randomUUID())
    const claim = () =>
      db
        .insertInto('auth.organization')
        .values({ name: 'Claim', slug: 'CURRENT-TEAM', createdAt: new Date() })
        .execute()
    await expect(
      db
        .updateTable('auth.organization')
        .set({ slug: 'renamed-team' })
        .where('id', '=', team.id)
        .execute(),
    ).rejects.toMatchObject({ constraint: 'team_access_suspended' })
    const remove = () => db.deleteFrom('auth.organization').where('id', '=', team.id).execute()
    await expect(remove()).rejects.toMatchObject({ constraint: 'team_access_suspended' })
    await expect(claim()).rejects.toMatchObject({ code: '23505' })
    await db
      .updateTable('deletion_requests')
      .set({ state: 'purging' })
      .where('generation', '=', generation)
      .execute()
    await expect(claim()).rejects.toMatchObject({ code: '23505' })
    await remove()
    await expect(claim()).resolves.toHaveLength(1)
    expect(await hold()).toEqual(before)
  })

  it('requires a new sign-in for the recovered team while keeping the old session elsewhere', async () => {
    const client = await owned.pool.connect()
    try {
      const f = await identityFixture(client)
      const session = f.sessions[f.member] as string
      const generation = await freeze(f.team, f.owner)
      await client.query('DELETE FROM deletion_barriers WHERE generation=$1', [generation])
      await client.query("UPDATE deletion_requests SET state='cancelled' WHERE generation=$1", [
        generation,
      ])
      await client.query(
        "INSERT INTO deletion_work(generation,kind,target_id,completed_at) VALUES ($1,'purge',$2,clock_timestamp())",
        [generation, f.team],
      )
      const selectTeam = (sessionId: string, team: string) =>
        client.query('UPDATE auth.session SET "activeOrganizationId"=$1 WHERE id=$2', [
          team,
          sessionId,
        ])
      const access = (sessionId: string) =>
        teamSsoAccess(
          { db, capabilities: { ssoOidcEnabled: false, ssoSamlEnabled: false } },
          { sessionId, userId: f.member },
          f.team,
        )
      await expect(access(session)).resolves.toMatchObject({ allowed: false })
      await expect(selectTeam(session, f.team)).rejects.toMatchObject({
        constraint: 'team_sign_in_required',
      })
      await expect(
        selectTeam(session, await ensurePersonalOrganization(db, f.member)),
      ).resolves.toMatchObject({ rowCount: 1 })
      const fresh = await db
        .insertInto('auth.session')
        .values({
          token: randomUUID(),
          userId: f.member,
          expiresAt: sql`now()+interval '1 hour'`,
          updatedAt: sql`now()`,
        })
        .returning('id')
        .executeTakeFirstOrThrow()
      await expect(access(fresh.id)).resolves.toMatchObject({ allowed: true })
      await expect(selectTeam(fresh.id, f.team)).resolves.toMatchObject({ rowCount: 1 })
    } finally {
      client.release()
    }
  })

  it('requires approved detach for either endpoint, including a suspended mapping', async () => {
    const client = await owned.pool.connect()
    try {
      const f = await identityFixture(client)
      const connection = await insert(client, 'scim_connections', { organization_id: f.team })
      const mapping = await insert(client, 'scim_team_mappings', {
        parent_organization_id: f.team,
        child_organization_id: f.otherTeam,
        connection_id: connection.id,
        external_id: 'example',
      })
      await expect(freeze(f.team, f.owner)).rejects.toBeInstanceOf(TeamMappingDetachRequiredError)
      await client.query(
        'UPDATE scim_team_mappings SET suspended_at=clock_timestamp() WHERE id=$1',
        [mapping.id],
      )
      await expect(freeze(f.otherTeam, f.otherOwner)).rejects.toBeInstanceOf(
        TeamMappingDetachRequiredError,
      )
    } finally {
      client.release()
    }
  })

  it('clears only the target team’s selections, attempts, grants, delegations and directory tokens', async () => {
    const client = await owned.pool.connect()
    try {
      const f = await identityFixture(client)
      const personal = await ensurePersonalOrganization(db, f.member)
      const session = f.sessions[f.member] as string
      await client.query('UPDATE auth.session SET "activeOrganizationId"=upper($1) WHERE id=$2', [
        f.team,
        session,
      ])
      const attempt = await insert(client, 'sso_attempts', signInValues(f))
      const otherAttempt = await insert(client, 'sso_attempts', signInValues(f, f.otherProvider))
      const recovery = await insert(client, 'sso_attempts', {
        ...freshProofValues(f),
        operation: 'useSsoRecovery',
      })
      await proveMailbox(client, recovery)
      await client.query('UPDATE sso_attempts SET consumed_at=clock_timestamp() WHERE id=$1', [
        recovery.id,
      ])
      await insert(client, 'sso_browser_proofs', proofValues(f))
      const key = await apiKey(client, f.member, f.team)
      const keeper = await apiKey(client, f.member, personal)
      const grant = await oauthGrant(client, f.member, f.team)
      const retained = await oauthGrant(client, f.member, personal)
      await oauthGrant(client, f.owner, f.team)
      await insert(client, 'sso_delegation_bindings', bindingValues(f, { api_key_id: key }))
      await insert(client, 'sso_delegation_bindings', bindingValues(f, { oauth_grant_id: grant }))
      await client.query(
        `INSERT INTO auth."oauthClient"("clientId","redirectUris") VALUES ('scoped','[]')`,
      )
      for (const id of [grant, retained]) {
        await client.query(
          `INSERT INTO auth.verification(identifier,value,"expiresAt") VALUES ($1,$2,now()+interval '1 minute')`,
          [id, { type: 'authorization_code', userId: f.member, referenceId: id }],
        )
        await client.query(
          `INSERT INTO auth."oauthConsent"("clientId","userId","referenceId",scopes,"createdAt","updatedAt")
          VALUES ('scoped',$1,$2,'[]',now(),now())`,
          [f.member, id],
        )
        for (const table of ['oauthRefreshToken', 'oauthAccessToken']) {
          await client.query(
            `INSERT INTO auth."${table}"("clientId","userId","referenceId",token,scopes,"createdAt","expiresAt")
          VALUES ('scoped',$1,$2,$3,'[]',now(),now()+interval '1 hour')`,
            [f.member, id, randomUUID()],
          )
        }
      }
      await client.query(
        `INSERT INTO auth.invitation("organizationId",email,role,status,"expiresAt","inviterId")
          VALUES ($1,'invitee@example.test','member','pending',now()+interval '1 day',$2)`,
        [f.team, f.owner],
      )
      const tokens = [f.team, f.team, f.otherTeam].map((organizationId) => {
        const credential = `scim_${randomBytes(32).toString('base64url')}`
        return {
          digest: createHash('sha256').update(credential).digest('base64url'),
          authenticate: () =>
            authenticateScimToken(db, {
              organizationId,
              enabled: true,
              path: `/scim/v2/${organizationId}/Users`,
              authorization: `Bearer ${credential}`,
            }),
        }
      })
      await client.query(
        `INSERT INTO scim_provisioning_tokens(organization_id,name,token_hash,previous_token_hash,previous_valid_until)
        VALUES ($1,'Directory',$3,$4,now()+interval '1 hour'), ($2,'Other',$5,null,null)`,
        [f.team, f.otherTeam, ...tokens.map((t) => t.digest)],
      )
      for (const token of tokens) expect(await token.authenticate()).not.toBeNull()
      await client.query(
        `WITH entry AS (
        INSERT INTO scim_users(organization_id,connection_id,user_name,work_email)
        SELECT organization_id,id,'new','new@example.test' FROM scim_connections WHERE organization_id=$1
        RETURNING organization_id,connection_id,id,work_email
      ) INSERT INTO scim_user_claims(organization_id,connection_id,scim_user_id,work_email,expires_at,purpose)
        SELECT organization_id,connection_id,id,work_email,now()+interval '1 hour','sso_enrollment' FROM entry`,
        [f.team],
      )
      const access = () =>
        teamSsoAccess(
          { db, capabilities: { ssoOidcEnabled: true, ssoSamlEnabled: false } },
          { sessionId: session, userId: f.member },
          f.team,
        )
      const start = () =>
        db.transaction().execute((trx) =>
          lockOidcProvider(trx, {
            organizationId: f.team,
            providerId: String(f.provider.id),
            revision: Number(f.provider.revision),
          }),
        )
      await expect(access()).resolves.toMatchObject({ allowed: true })
      await expect(start()).resolves.toBeDefined()
      await freeze(f.team, f.owner)
      await expect(access()).resolves.toMatchObject({ allowed: false, suspended: true })
      await expect(start()).rejects.toThrow()
      expect(await Promise.all(tokens.map((t) => t.authenticate()))).toEqual([
        null,
        null,
        expect.objectContaining({ organizationId: f.otherTeam }),
      ])
      expect(
        (
          await client.query(
            'SELECT invalidated_at FROM scim_user_claims WHERE organization_id=$1',
            [f.team],
          )
        ).rows,
      ).toEqual([{ invalidated_at: expect.any(Date) }])
      await expect(insert(client, 'sso_attempts', signInValues(f))).rejects.toMatchObject({
        constraint: 'team_access_suspended',
      })
      expect(
        (
          await client.query('SELECT "activeOrganizationId" FROM auth.session WHERE id=$1', [
            session,
          ])
        ).rows,
      ).toEqual([{ activeOrganizationId: null }])
      for (const table of ['sso_browser_proofs', 'sso_delegation_bindings', 'mcp_oauth_grants']) {
        expect(
          (await client.query(`SELECT FROM ${table} WHERE organization_id=$1`, [f.team])).rowCount,
        ).toBe(0)
      }
      for (const table of ['oauthRefreshToken', 'oauthAccessToken', 'oauthConsent']) {
        expect(
          (
            await client.query(`SELECT "referenceId" FROM auth."${table}" WHERE "userId"=$1`, [
              f.member,
            ])
          ).rows,
        ).toEqual([{ referenceId: retained }])
      }
      expect(
        (
          await client.query(
            'SELECT identifier FROM auth.verification WHERE identifier IN ($1,$2)',
            [grant, retained],
          )
        ).rows,
      ).toEqual([{ identifier: retained }])
      expect(
        (await client.query('SELECT id FROM auth.apikey WHERE "referenceId"=$1', [f.member])).rows,
      ).toEqual([{ id: keeper }])
      expect(
        (
          await client.query('SELECT status FROM auth.invitation WHERE "organizationId"=$1', [
            f.team,
          ])
        ).rows,
      ).toEqual([{ status: 'canceled' }])
      expect(
        (
          await client.query('SELECT id FROM sso_attempts WHERE id IN ($1,$2,$3)', [
            attempt.id,
            otherAttempt.id,
            recovery.id,
          ])
        ).rows,
      ).toEqual([{ id: otherAttempt.id }])
      expect(
        (await client.query('SELECT id FROM sso_domains WHERE organization_id=$1', [f.team])).rows,
      ).toEqual([{ id: f.domain.id }])
      expect(
        (
          await client.query(
            'SELECT token_hash,previous_token_hash,previous_valid_until,revoked_at FROM scim_provisioning_tokens WHERE organization_id=$1',
            [f.team],
          )
        ).rows,
      ).toEqual([
        {
          token_hash: null,
          previous_token_hash: null,
          previous_valid_until: null,
          revoked_at: expect.any(Date),
        },
      ])
      expect(
        (
          await client.query(
            'SELECT FROM scim_provisioning_tokens WHERE organization_id=$1 AND revoked_at IS NULL',
            [f.otherTeam],
          )
        ).rowCount,
      ).toBe(1)
    } finally {
      client.release()
    }
  })
})
