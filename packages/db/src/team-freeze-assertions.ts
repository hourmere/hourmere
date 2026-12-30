import { randomUUID } from 'node:crypto'
import type { Pool } from 'pg'
import { expect } from 'vitest'

/** Exercise each database backstop with an otherwise admissible write. */
export async function assertTeamFreeze(pool: Pool) {
  const team = randomUUID()
  const other = randomUUID()
  const user = randomUUID()
  const session = randomUUID()
  await pool.query(
    `INSERT INTO auth.organization(id,name,slug,"createdAt")
      VALUES ($1,'Frozen','freeze-guard',now()), ($2,'Active','freeze-other',now())`,
    [team, other],
  )
  await pool.query(
    `INSERT INTO auth."user"(id,name,email,"emailVerified")
      VALUES ($1,'Owner','team-freeze@example.test',true)`,
    [user],
  )
  await pool.query(
    `INSERT INTO auth.member("organizationId","userId",role,"createdAt") VALUES ($1,$2,'owner',now())`,
    [team, user],
  )
  await pool.query(
    `INSERT INTO auth.session(id,"userId",token,"updatedAt","expiresAt")
     VALUES ($1,$2,'team-session',now(),now()+interval '1 day')`,
    [session, user],
  )
  await pool.query('INSERT INTO scim_connections(organization_id) VALUES ($1)', [team])
  await pool.query(
    `WITH request AS (
      INSERT INTO deletion_requests(scope,subject_id,requested_by,requested_at,cancel_before,purge_before)
      VALUES ('organization',$1,$2,now(),now()+interval '672 hours',now()+interval '720 hours')
      RETURNING scope,subject_id,generation
    ) INSERT INTO deletion_barriers SELECT * FROM request`,
    [team, user],
  )
  const guards = [
    [`UPDATE auth.organization SET slug='released' WHERE id=$1`, [team]],
    [`DELETE FROM auth.organization WHERE id=$1`, [team]],
    [`DELETE FROM auth.member WHERE "organizationId"=$1`, [team]],
    [
      `INSERT INTO auth.invitation("organizationId",email,role,status,"expiresAt","inviterId")
      VALUES ($1,'invitee@example.test','member','pending',now()+interval '1 day',$2)`,
      [team, user],
    ],
    [`UPDATE auth.session SET "activeOrganizationId"=upper($1) WHERE id=$2`, [team, session]],
    [
      `INSERT INTO auth.apikey("configId","referenceId",key,"createdAt","updatedAt",metadata)
      VALUES ('default',$2,'digest',now(),now(),jsonb_build_object('organizationId',upper($1))::text)`,
      [team, user],
    ],
    [
      `INSERT INTO organization_ownership_transfers(organization_id,initiator_user_id,initiator_membership_id,target_user_id,target_membership_id)
      VALUES ($1,$2,gen_random_uuid(),gen_random_uuid(),gen_random_uuid())`,
      [team, user],
    ],
    [
      `INSERT INTO scim_provisioning_tokens(organization_id,name,token_hash)
      VALUES ($1,'directory',repeat('a',43))`,
      [team],
    ],
    [
      `INSERT INTO scim_team_mappings(parent_organization_id,child_organization_id,connection_id,external_id)
      SELECT organization_id,$2,id,'group' FROM scim_connections WHERE organization_id=$1`,
      [team, other],
    ],
    [
      `INSERT INTO mcp_oauth_grants(organization_id,user_id,client_id) VALUES ($1,$2,'client')`,
      [team, user],
    ],
    [
      `INSERT INTO mcp_oauth_intents(organization_id,user_id,session_id,grant_id,request_hash,expires_at)
      VALUES ($1,$2,$3,gen_random_uuid(),decode(repeat('00',32),'hex'),now()+interval '1 minute')`,
      [team, user, session],
    ],
    [
      `INSERT INTO sso_attempts(organization_id,user_id,session_id,kind,operation,browser_binding_digest,input_digest,expires_at)
      VALUES ($1,$2,$3,'fresh_proof','changePolicy',repeat('0',64),repeat('1',64),now()+interval '1 minute')`,
      [team, user, session],
    ],
  ] as const
  for (const [statement, args] of guards) {
    await expect(pool.query(statement, [...args])).rejects.toMatchObject({
      code: '23514',
      constraint: 'team_access_suspended',
    })
  }
}
