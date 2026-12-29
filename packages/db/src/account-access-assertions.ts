import type { Pool } from 'pg'
import { expect } from 'vitest'

/** Exercise each issuance guard with an otherwise valid credential. */
export async function assertAccountAccess(pool: Pool) {
  const {
    rows: [user],
  } = await pool.query<{ id: string }>(`
    INSERT INTO auth."user" (name, email, "emailVerified")
    VALUES ('Access fixture', 'access-guard@example.test', true) RETURNING id`)
  const userId = user?.id
  await pool.query(`
    INSERT INTO auth."oauthClient" ("clientId", "redirectUris") VALUES ('guard', '[]');
    INSERT INTO auth.organization (name, slug, "createdAt") VALUES ('Team', 'access-guard', now());`)
  await pool.query(
    `
    INSERT INTO auth.account ("userId", "accountId", "providerId", "updatedAt")
    VALUES ($1, 'existing', 'google', now())`,
    [userId],
  )
  await pool.query(
    `
    WITH request AS (
      INSERT INTO deletion_requests(scope, subject_id, requested_by, requested_at, cancel_before, purge_before)
      VALUES ('account', $1, $1, now(), now()+interval '672 hours', now()+interval '720 hours')
      RETURNING generation, scope, subject_id
    )
    INSERT INTO deletion_barriers(scope, subject_id, generation)
    SELECT scope, subject_id, generation FROM request`,
    [userId],
  )
  const writes = [
    `INSERT INTO auth."user" (name,email,"emailVerified")
      VALUES ('Conflict', 'ACCESS-GUARD@example.test', true)`,
    `INSERT INTO auth.session ("userId",token,"updatedAt","expiresAt")
      VALUES ($1, 'guard', now(), now()+interval '1 day')`,
    `INSERT INTO auth.member ("userId","organizationId",role,"createdAt")
      SELECT $1, id, 'member', now() FROM auth.organization WHERE slug='access-guard'`,
    `INSERT INTO auth.apikey ("configId","referenceId",key,"createdAt","updatedAt")
      VALUES ('default', upper($1), 'digest', now(), now())`,
    `INSERT INTO auth.account ("userId", "accountId", "providerId", "updatedAt")
      VALUES ($1, 'another', 'microsoft', now())`,
    `UPDATE auth.account SET "accessToken"='opaque' WHERE "userId"=$1`,
    `INSERT INTO auth.verification (identifier, value, "expiresAt")
      VALUES ('code', jsonb_build_object('type','authorization_code','userId',$1::uuid)::text,
        now()+interval '1 minute')`,
    `INSERT INTO auth."oauthConsent" ("clientId","userId",scopes,"createdAt","updatedAt")
      VALUES ('guard', $1, '[]', now(), now())`,
    ...['oauthAccessToken', 'oauthRefreshToken'].map(
      (
        table,
      ) => `INSERT INTO auth."${table}" ("clientId","userId",token,scopes,"createdAt","expiresAt")
        VALUES ('guard', $1, 'digest', '[]', now(), now()+interval '1 minute')`,
    ),
    `INSERT INTO mcp_oauth_grants (user_id,organization_id,client_id)
      VALUES ($1,gen_random_uuid(),'guard')`,
    `INSERT INTO mcp_oauth_intents (user_id,organization_id,grant_id,session_id,request_hash,expires_at)
      VALUES ($1,gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),decode(repeat('00',32),'hex'),now()+interval '1 minute')`,
  ]
  for (const statement of writes)
    await expect(
      pool.query(statement, statement.includes('$1') ? [userId] : []),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'account_access_suspended',
    })
  await expect(
    pool.query(`
    INSERT INTO auth.verification(identifier,value,"expiresAt")
      VALUES ('magic-link:guard', '{"type":"magic-link","email":"Access-Guard@example.test"}', now()+interval '1 minute')
      RETURNING "expiresAt" < now() AS expired`),
  ).resolves.toMatchObject({ rows: [{ expired: true }] })
}
