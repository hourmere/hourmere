import { randomUUID } from 'node:crypto'
import type { Pool } from 'pg'
import { expect } from 'vitest'
import { groupFixture, occupiedSlot } from './group-seats-fixtures.ts'
import { reuseConnectionsAfterErrors } from './testing.ts'
import { executionFixture } from './workflow-storage-execution-protections.ts'

// Ordinary operations retain the existing immutable-history and admission
// guards. A forged anonymous marker must not substitute for an erasure lease.
export async function assertErasureProtections(database: Pool) {
  const pool = reuseConnectionsAfterErrors(database)
  const marker = '00000000-0000-0000-0000-000000000000'
  const rejected = async (statement: string, values: string[], constraint?: string) => {
    await expect(pool.query(statement, values)).rejects.toMatchObject({
      code: '23514',
      ...(constraint && { constraint }),
    })
  }
  await rejected(
    `INSERT INTO auth."user"(id,email,name,"emailVerified")
    VALUES ($1,'reserved@example.test','Fake',true)`,
    [marker],
    'user_reserved_deleted_host',
  )
  const f = await groupFixture(pool)
  await rejected(
    `INSERT INTO bookings(organization_id,event_type_id,title,start_at,end_at,source)
      VALUES ($1,$2,'Unbound group seat',now(),now()+interval '30 minutes','web')`,
    [f.organization, f.event],
    'bookings_group_binding_required',
  )
  const { slot, bookings } = await occupiedSlot(f)
  await rejected(
    'UPDATE group_slots SET host_user_id=$2 WHERE id=$1',
    [slot, marker],
    'group_slots_snapshot_immutable',
  )
  await rejected(
    'DELETE FROM bookings WHERE id=$1',
    [bookings[0] as string],
    'bookings_group_confirmed_delete',
  )
  const workflow = await executionFixture(database)
  const { organization, booking, claim, workflow: definition } = await workflow.capture()
  await rejected('UPDATE bookings SET required_host_user_ids=ARRAY[$2]::uuid[] WHERE id=$1', [
    booking,
    marker,
  ])
  await rejected(
    'DELETE FROM workflow_recipient_claims WHERE id=$1',
    [claim],
    'workflow_recipient_claims_retained',
  )
  await pool.query(
    `INSERT INTO workflow_creation_keys(organization_id,workflow_id,actor_user_id,credential_kind,idempotency_key,request_fingerprint)
    VALUES($1,$2,$3,'session','creation',decode(repeat('00',32),'hex'))`,
    [organization, definition, f.host],
  )
  await rejected(
    'DELETE FROM workflow_creation_keys WHERE workflow_id=$1',
    [definition],
    'workflow_creation_keys_retained',
  )
  const transfer = randomUUID()
  await expect(
    pool.query(
      `INSERT INTO organization_ownership_transfers(id,organization_id,initiator_user_id,initiator_membership_id,target_user_id,target_membership_id)
    VALUES ($1,$2,$3,gen_random_uuid(),$4,gen_random_uuid())`,
      [transfer, organization, f.host, f.otherHost],
    ),
  ).resolves.toMatchObject({ rowCount: 1 })
  await rejected(
    'DELETE FROM organization_ownership_transfers WHERE id=$1',
    [transfer],
    'organization_ownership_transfers_delete_guard',
  )
  const form = randomUUID()
  await pool.query(
    `INSERT INTO routing_forms(id,organization_id,slug,created_by_user_id,draft) VALUES($1,$2,'erasure',$3,'{}')`,
    [form, organization, f.host],
  )
  await pool.query(
    `INSERT INTO routing_form_versions(form_id,organization_id,version_number,published_by_user_id,questions,rules,fallback)
    VALUES ($1,$2,1,$3,'[]','[]','{}')`,
    [form, organization, f.host],
  )
  await rejected(
    'UPDATE routing_forms SET created_by_user_id=$2 WHERE id=$1',
    [form, marker],
    'routing_forms_identity_immutable',
  )
  await rejected(
    'UPDATE routing_form_versions SET published_by_user_id=$2 WHERE form_id=$1',
    [form, marker],
    'routing_form_versions_immutable',
  )
  const member = randomUUID()
  await pool.query(
    `INSERT INTO auth.member(id,"organizationId","userId",role,"createdAt") VALUES($1,$2,$3,'owner',now())`,
    [member, organization, f.otherHost],
  )
  await pool.query(
    `INSERT INTO sso_recovery_owners(organization_id,member_id,user_id,nominated_by_user_id)
    VALUES($1,$2,$3,$4)`,
    [organization, member, f.otherHost, f.host],
  )
  await pool.query(
    `INSERT INTO sso_recovery_nominations(organization_id,member_id,user_id,nominated_by_user_id,expires_at)
    VALUES($1,$2,$3,$4,now()+interval '1 hour')`,
    [organization, member, f.otherHost, f.host],
  )
  for (const table of ['sso_recovery_owners', 'sso_recovery_nominations']) {
    await rejected(
      `UPDATE ${table} SET nominated_by_user_id=$2 WHERE member_id=$1`,
      [member, marker],
      'sso_recovery_immutable',
    )
  }
  const mapping = randomUUID()
  await pool.query('INSERT INTO scim_connections(organization_id) VALUES ($1)', [organization])
  await pool.query(
    `INSERT INTO scim_team_mappings(id,parent_organization_id,child_organization_id,connection_id,external_id)
    SELECT $1,$2,$3,id,'erasure-group' FROM scim_connections WHERE organization_id=$2`,
    [mapping, organization, f.organization],
  )
  await pool.query('INSERT INTO scim_groups(mapping_id) VALUES ($1)', [mapping])
  await pool.query('UPDATE scim_team_mappings SET retired_at=clock_timestamp() WHERE id=$1', [
    mapping,
  ])
  await rejected('DELETE FROM scim_groups WHERE mapping_id=$1', [mapping], 'scim_groups_identity')
  await rejected(
    "UPDATE scim_team_mappings SET external_id='changed' WHERE id=$1",
    [mapping],
    'scim_team_mappings_identity',
  )
  const offer = randomUUID()
  const recipient = randomUUID()
  const replacement = await workflow.booking(organization)
  await pool.query(
    `INSERT INTO departure_handoff_offers(id,organization_id,source_booking_id,version,proposer_user_id,departing_user_id,
    target_start_at,duration_minutes,terms_digest,issued_at,expires_at)
    VALUES ($1,$2,$3,1,$4,$5,now()+interval '2 days',30,repeat('a',64),now()-interval '1 hour',now()+interval '1 hour')`,
    [offer, organization, booking, f.host, f.otherHost],
  )
  await pool.query(
    `INSERT INTO departure_handoff_recipients(id,organization_id,source_booking_id,offer_id,offer_version,recipient_key,decision,decided_at)
    VALUES ($1,$2,$3,$4,1,'consent@example.test','approved',now())`,
    [recipient, organization, booking, offer],
  )
  await pool.query(
    `INSERT INTO departure_booking_handoffs(organization_id,source_booking_id,replacement_booking_id,offer_id,offer_version,applying_user_id,
    applied_at,recipient_ids) VALUES($1,$2,$3,$4,1,$5,now(),ARRAY[$6]::uuid[])`,
    [organization, booking, replacement, offer, f.host, recipient],
  )
  await rejected(
    'UPDATE departure_handoff_offers SET proposer_user_id=$2 WHERE id=$1',
    [offer, marker],
    'departure_handoff_offers_immutable',
  )
  await rejected(
    'UPDATE departure_booking_handoffs SET applying_user_id=$2 WHERE source_booking_id=$1',
    [booking, marker],
    'departure_booking_handoffs_immutable',
  )
}
