import { sql, type Transaction } from 'kysely'
import { cloudEnabled } from './entitlements.ts'
import type { Database } from './index.ts'

type Trx = Transaction<Database>

export interface PurgeTarget {
  generation: string
  scope: 'account' | 'organization'
  userId: string | null
  organizationId: string | null
  email: string | null
}

const deletedHost = "'00000000-0000-0000-0000-000000000000'::uuid"
const owned = 'r.organization_id = s.org'
const ownedBooking = 'SELECT id FROM bookings WHERE organization_id=s.org'
const ownedEvent = 'SELECT id FROM event_types WHERE organization_id=s.org'
const ownedCalendar =
  'SELECT id FROM calendars WHERE connection_id IN (SELECT id FROM calendar_connections WHERE user_id=s.actor)'
const mapping = 'parent_organization_id=s.org OR child_organization_id=s.org'
const actor = 'r.user_id=s.actor'
const subject = (target: PurgeTarget) => sql`subject AS (
  SELECT ${target.organizationId}::uuid org, ${target.userId}::uuid actor,
    lower(btrim(${target.email}::text)) mailbox, ${target.generation}::uuid generation
), credentials AS MATERIALIZED (
  SELECT w.target_id::uuid id FROM deletion_work w JOIN deletion_requests r USING(generation),subject s
    WHERE w.kind='audit_identifier' AND r.scope='account' AND r.subject_id=s.actor::text
  UNION ALL SELECT id FROM auth.apikey,subject WHERE lower("referenceId")=actor::text
  UNION ALL SELECT id FROM auth."oauthConsent",subject WHERE "userId"=actor
  UNION ALL SELECT id FROM mcp_oauth_grants,subject WHERE user_id=actor
)`

// Resolve queue identities while all parent rows still exist. Never use a
// mailbox for ownership, and never unschedule or truncate a shared queue.
const queueTargets = `queue_targets AS MATERIALIZED (
  SELECT unnest(ARRAY[actor,org,generation])::text id FROM subject
  UNION ALL SELECT id::text FROM credentials
  UNION ALL SELECT id::text FROM bookings,subject WHERE organization_id=org
  UNION ALL SELECT id::text FROM scim_team_mappings,subject WHERE parent_organization_id=org OR child_organization_id=org
  UNION ALL SELECT id::text FROM event_types,subject WHERE organization_id=org
  UNION ALL SELECT id::text FROM group_slots,subject WHERE organization_id=org
  UNION ALL SELECT id::text FROM booking_series,subject WHERE organization_id=org
  UNION ALL SELECT id::text FROM booking_series_notifications,subject WHERE organization_id=org
  UNION ALL SELECT id::text FROM booking_scheduled_messages,subject WHERE organization_id=org
  UNION ALL SELECT id::text FROM webhook_deliveries,subject WHERE organization_id=org
  UNION ALL SELECT id::text FROM webhooks,subject WHERE organization_id=org
  UNION ALL SELECT id::text FROM workflow_runs,subject WHERE organization_id=org
  UNION ALL SELECT id::text FROM meeting_poll_deliveries,subject WHERE organization_id=org OR host_user_id=actor
  UNION ALL SELECT id::text FROM meeting_polls,subject WHERE organization_id=org
  UNION ALL SELECT id::text FROM team_booking_bulk_cancellations,subject WHERE organization_id=org OR actor_user_id=actor
  UNION ALL SELECT id::text FROM departure_handoff_runs,subject WHERE organization_id=org OR actor_user_id=actor OR departing_user_id=actor
  UNION ALL SELECT id::text FROM departure_handoff_recipients,subject WHERE organization_id=org
  UNION ALL SELECT id::text FROM organization_ownership_transfers,subject WHERE organization_id=org OR actor IN (initiator_user_id,target_user_id)
  UNION ALL SELECT id::text FROM auth.invitation,subject WHERE "organizationId"=org OR "inviterId"=actor
  UNION ALL SELECT id::text FROM auth.member,subject WHERE "organizationId"=org OR "userId"=actor
  UNION ALL SELECT id::text FROM sso_attempts,subject WHERE organization_id=org OR user_id=actor
  UNION ALL SELECT id::text FROM sso_domains,subject WHERE organization_id=org
  UNION ALL SELECT id::text FROM scim_team_mapping_intents,subject WHERE parent_organization_id=org OR child_organization_id=org
  UNION ALL SELECT id::text FROM calendar_connections,subject WHERE user_id=actor
  UNION ALL SELECT id::text FROM conference_connections,subject WHERE user_id=actor
  UNION ALL SELECT id::text FROM calendars,subject WHERE connection_id IN (SELECT id FROM calendar_connections WHERE user_id=actor)
  UNION ALL SELECT id::text FROM sso_recovery_nominations,subject WHERE organization_id=org OR user_id=actor
  UNION ALL SELECT w.target_id FROM deletion_work w,subject s
    WHERE w.kind IN ('team_pending','team_cancelled') AND w.payload->>'memberId' IN
      (SELECT id::text FROM auth.member WHERE "userId"=s.actor)
  UNION ALL SELECT p.id::text FROM deletion_proofs p,subject s WHERE p.user_id=s.actor OR p.generation=s.generation
  UNION ALL SELECT r.generation::text FROM deletion_requests r,subject s
    WHERE (r.scope='organization' AND r.subject_id=s.org::text) OR (r.scope='account' AND r.subject_id=s.actor::text)
)`

type Step = { table: string; key: string; where: string; set?: string; name?: string }
function remove(table: string, where = owned, key = 'id'): Step {
  return { table, key, where }
}
function redact(table: string, where: string, set: string, key = 'id'): Step {
  return { table, key, where, set, name: `${table}-redact` }
}

const hostSnapshot = (field: string) => `${field}=jsonb_set(r.${field},'{hostUserIds}',
  (SELECT jsonb_agg(CASE WHEN h.id=s.actor::text THEN 'Deleted host' ELSE h.id END ORDER BY h.n)
   FROM jsonb_array_elements_text(r.${field}->'hostUserIds') WITH ORDINALITY h(id,n)))`
const organizer = "ical_organizer_name='Deleted host',ical_organizer_email='deleted@host.invalid'"
// A collective meeting can have a separate surviving organizer. Preserve that
// person's identity if the snapshot can still be matched to their account.
const otherOrganizer = `EXISTS (SELECT FROM auth."user" u WHERE u.id=ANY(r.required_host_user_ids)
  AND u.id<>s.actor AND lower(u.email)=lower(r.ical_organizer_email))`
const redactHost = `required_host_user_ids=array_replace(r.required_host_user_ids,s.actor,${deletedHost}),
  notification_snapshot=(r.notification_snapshot-'calendarReplyOrganizer'),
  ical_organizer_name=CASE WHEN ${otherOrganizer} THEN r.ical_organizer_name ELSE 'Deleted host' END,
  ical_organizer_email=CASE WHEN ${otherOrganizer} THEN r.ical_organizer_email ELSE 'deleted@host.invalid' END`
const credential = 'SELECT id FROM credentials'
const issuedByActor = `r.api_key_id IN (${credential}) OR r.oauth_consent_id IN (${credential})`
const cancelledByActor = `r.cancelled_api_key_id IN (${credential}) OR r.cancelled_oauth_consent_id IN (${credential})`

// Erase an account's approvals in surviving teams as well. Do not remove
// those teams' blocks, chain counts or budget evidence. The irreversible
// purge of the organization itself severs its mapping to the opaque journal
// and delivery evidence, leaving the keyed rolling limits in force.
const responsible = 's.actor IN (r.author_user_id,r.activator_user_id)'
const hostMailSteps = [
  remove(
    'host_mail_captures',
    `${owned} OR EXISTS (SELECT FROM host_mail_provenance p
      WHERE (p.organization_id,p.workflow_id,p.revision)=(r.organization_id,r.workflow_id,r.revision)
        AND s.actor IN (p.author_user_id,p.activator_user_id))`,
    'enrollment_id',
  ),
  remove(
    'host_mail_provenance',
    `${owned} OR ${responsible}`,
    'organization_id,workflow_id,revision',
  ),
  remove('host_mail_chain_counts', owned, 'root_booking_id'),
  remove(
    'host_mail_tokens',
    'r.scope_id IN (SELECT id FROM host_mail_scopes WHERE organization_id=s.org)',
    'token_hash',
  ),
  remove('host_mail_blocks', owned, 'organization_id,mailbox_hash'),
  redact('host_mail_charges', owned, 'organization_id=NULL', 'claim_id'),
]

// SQL fragments are fixed here. Neither a stored checkpoint nor an operator
// argument is ever interpolated as a table, column, or predicate.
const steps: Step[] = [
  remove(
    'pgboss.job',
    `EXISTS (SELECT FROM jsonb_each_text(CASE WHEN jsonb_typeof(r.data)='object'
    THEN r.data ELSE '{}'::jsonb END) j WHERE j.value IN (SELECT id FROM queue_targets))
    OR r.data #>> '{actor,userId}'=s.actor::text
    OR r.singleton_key IN (SELECT id FROM queue_targets)`,
    'name,id',
  ),
  remove(
    'deletion_work',
    `r.kind IN ('team_pending','team_cancelled') AND r.payload->>'memberId' IN
      (SELECT id::text FROM auth.member WHERE "userId"=s.actor)`,
    'generation,kind,target_id',
  ),
  ...hostMailSteps,
  // Strip a revoked credential's replay binding while the identifier is
  // still available, including restored snapshots taken before revocation.
  {
    ...redact(
      'bookings',
      issuedByActor,
      `api_key_id=NULL,oauth_consent_id=NULL,idempotency_key=NULL,
       idempotency_fingerprint=CASE WHEN r.payment_idempotency_key IS NOT NULL THEN r.idempotency_fingerprint END`,
    ),
    name: 'booking-issuer',
  },
  {
    ...redact(
      'bookings',
      cancelledByActor,
      'cancelled_api_key_id=NULL,cancelled_oauth_consent_id=NULL',
    ),
    name: 'booking-canceller',
  },
  {
    ...redact('meeting_polls', `r.api_key_id IN (${credential})`, 'api_key_id=NULL'),
    name: 'poll-issuer',
  },
  remove(
    'routing_form_operations',
    `${owned} OR (r.actor_kind='session' AND r.actor_id=s.actor) OR r.actor_id IN (${credential})`,
  ),
  remove(
    'auth.verification',
    `CASE WHEN pg_input_is_valid(r.value,'jsonb') THEN
      r.value::jsonb->>'userId'=s.actor::text OR lower(r.value::jsonb->>'email')=s.mailbox
      OR r.value::jsonb->>'organizationId'=s.org::text ELSE false END`,
  ),
  remove(
    'auth."oauthAccessToken"',
    'r."userId"=s.actor OR r."referenceId" IN (SELECT id::text FROM mcp_oauth_grants WHERE organization_id=s.org)',
  ),
  remove(
    'auth."oauthRefreshToken"',
    'r."userId"=s.actor OR r."referenceId" IN (SELECT id::text FROM mcp_oauth_grants WHERE organization_id=s.org)',
  ),
  remove(
    'auth."oauthConsent"',
    'r."userId"=s.actor OR r."referenceId" IN (SELECT id::text FROM mcp_oauth_grants WHERE organization_id=s.org)',
  ),
  remove('mcp_oauth_intents', `${owned} OR ${actor}`),
  remove('mcp_oauth_grants', `${owned} OR ${actor}`),
  remove(
    'auth.apikey',
    'lower(r."referenceId")=s.actor::text OR auth.scim_api_key_organization_id(r.metadata)=s.org::text',
  ),
  remove('auth.account', 'r."userId"=s.actor'),
  remove('auth.session', 'r."userId"=s.actor'),
  redact(
    'auth.session',
    'lower(r."activeOrganizationId")=s.org::text',
    '"activeOrganizationId"=NULL',
  ),
  remove('sso_attempts', `${owned} OR ${actor} OR lower(r.mailbox)=s.mailbox`),
  remove(
    'scim_team_mapping_consents',
    'r.owner_id=s.actor OR r.organization_id=s.org',
    'intent_id,organization_id',
  ),
  remove('scim_team_mapping_intents', mapping),
  remove('scim_groups', `r.mapping_id IN (SELECT id FROM scim_team_mappings WHERE ${mapping})`),
  remove('scim_team_mappings', mapping),
  remove('scim_user_claims'),
  remove('scim_provisioning_tokens'),
  remove('auth.invitation', 'r."organizationId"=s.org OR r."inviterId"=s.actor'),
  redact(
    'invitation_deliveries',
    'r.authorized_by_user_id=s.actor',
    'authorized_by_user_id=NULL',
    'invitation_id',
  ),
  remove('organization_ownership_transfers', 's.actor IN (r.initiator_user_id,r.target_user_id)'),
  remove('team_booking_bulk_request_limits', `${owned} OR r.actor_user_id=s.actor`),
  remove('team_booking_bulk_cancellations', `${owned} OR r.actor_user_id=s.actor`),
  remove('organization_operations', `${owned} OR s.actor IN (r.actor_user_id,r.target_user_id)`),
  remove(
    'departure_handoff_runs',
    `${owned} OR s.actor IN (r.actor_user_id,r.departing_user_id)`,
    'organization_id,id',
  ),
  remove(
    'departure_handoff_calendar_cleanup',
    `r.source_booking_id IN (${ownedBooking}) OR
    r.connection_id IN (SELECT id FROM calendar_connections WHERE user_id=s.actor)
    OR r.connection_id IN (${credential})`,
    'source_booking_id,calendar_id',
  ),
  redact(
    'departure_handoff_offers',
    's.actor IN (r.departing_user_id,r.proposer_user_id)',
    `departing_user_id=CASE WHEN r.departing_user_id=s.actor THEN ${deletedHost} ELSE r.departing_user_id END,
     proposer_user_id=CASE WHEN r.proposer_user_id=s.actor THEN ${deletedHost} ELSE r.proposer_user_id END`,
    'organization_id,source_booking_id,id,version',
  ),
  redact(
    'departure_booking_handoffs',
    'r.applying_user_id=s.actor',
    `applying_user_id=${deletedHost}`,
    'source_booking_id',
  ),
  redact(
    'custom_role_assignments',
    'r.assigned_by_user_id=s.actor',
    `assigned_by_user_id=${deletedHost}`,
    'organization_id,member_id',
  ),
  redact(
    'sso_recovery_owners',
    'r.nominated_by_user_id=s.actor',
    `nominated_by_user_id=${deletedHost}`,
    'organization_id,user_id',
  ),
  redact(
    'sso_recovery_nominations',
    'r.nominated_by_user_id=s.actor',
    `nominated_by_user_id=${deletedHost}`,
  ),
  remove('routing_receipts'),
  remove('routing_forms'),
  redact('routing_forms', 'r.created_by_user_id=s.actor', `created_by_user_id=${deletedHost}`),
  redact(
    'routing_form_versions',
    'r.published_by_user_id=s.actor',
    `published_by_user_id=${deletedHost}`,
  ),
  remove('webhook_deliveries', `${owned} OR strpos(r.payload,s.actor::text)>0`),
  remove('webhooks'),
  // Retain only the existing SMS idempotency tombstone. A replay must
  // never reserve a second send, even when the organization is gone.
  redact(
    'sms_deliveries',
    owned,
    `status='expired',request_hash=NULL,recipient_hash=NULL,
    recipient_mask=NULL,organization_id=NULL,provider_message_id=NULL,retry_not_before=NULL,
    updated_at=clock_timestamp()`,
    'key_hash',
  ),
  remove('workflow_creation_keys', 'r.actor_user_id=s.actor', 'organization_id,workflow_id'),
  remove('workflow_recipient_claims', "r.recipient='host:'||s.actor::text"),
  remove('workflow_run_history', owned, 'run_id'),
  remove('one_time_booking_links', `${owned} OR r.creator_user_id=s.actor`),
  remove('meeting_poll_operations'),
  remove('meeting_poll_deliveries', `${owned} OR r.host_user_id=s.actor`),
  remove('meeting_poll_voters'),
  remove('meeting_polls'),
  redact(
    'meeting_polls',
    "(r.settings_snapshot->'hostUserIds') ? s.actor::text",
    hostSnapshot('settings_snapshot'),
  ),
  remove('waitlist_entries'),
  remove('waitlist_scan_signals', `r.event_type_id IN (${ownedEvent})`),
  remove('waitlist_verification_requests', `r.event_type_id IN (${ownedEvent})`),
  remove(
    'waitlist_slot_tombstones',
    `r.event_type_id IN (${ownedEvent})`,
    'event_type_id,recipient_hash,start_at,end_at',
  ),
  remove(
    'booking_notifications',
    `r.booking_id IN (${ownedBooking}) OR r.recipient='host:'||s.actor::text`,
    'booking_id,kind,message_key,recipient',
  ),
  remove(
    'booking_series_notifications',
    `${owned} OR (r.recipient_role='host' AND r.recipient_id=s.actor)`,
  ),
  remove('booking_series_receipts'),
  remove('booking_scheduled_messages'),
  remove(
    'booking_conference_mirrors',
    `r.user_id=s.actor OR r.root_booking_id IN (${ownedBooking})`,
    'root_booking_id,user_id',
  ),
  remove('booking_conferences', `${owned} OR r.organizer_user_id=s.actor`, 'root_booking_id'),
  remove('group_slot_conferences', `${owned} OR r.organizer_user_id=s.actor`, 'group_slot_id'),
  remove(
    'booking_calendar_targets',
    `r.user_id=s.actor OR r.root_booking_id IN (${ownedBooking})`,
    'root_booking_id,user_id',
  ),
  remove('booking_attendee_replies', owned, 'organization_id,booking_id,attendee_id'),
  remove(
    'booking_attendees',
    'r.booking_id IN (SELECT id FROM bookings WHERE organization_id=s.org AND group_slot_id IS NULL)',
  ),
  redact('booking_attendees', 'r.no_show_marked_by=s.actor', `no_show_marked_by=${deletedHost}`),
  remove('booking_routing', owned, 'booking_id'),
  remove('group_booking_move_receipts'),
  remove('group_slot_cancel_receipts'),
  remove(
    'group_slot_host_messages',
    'r.group_slot_id IN (SELECT id FROM group_slots WHERE organization_id=s.org OR host_user_id=s.actor)',
  ),
  // A series and a group slot have deferred, bidirectional constraints.
  // Each is an indivisible unit. Remove the seats/occurrences in the same
  // transaction as the parent instead of ever committing a broken chain.
  remove('booking_series'),
  redact(
    'booking_series',
    "(r.host_policy_snapshot->'hostUserIds') ? s.actor::text",
    hostSnapshot('host_policy_snapshot'),
  ),
  remove('group_slots'),
  redact(
    'group_slots',
    'r.host_user_id=s.actor',
    `host_user_id=${deletedHost},host_schedule_id=NULL,
    host_schedule_uses_default=true,host_time_zone='UTC',organizer_user_id=NULL,conference_organizer_user_id=NULL,
    destination_calendar_id=NULL,zoom_connection_id=NULL,${organizer}`,
  ),
  remove('bookings'),
  redact('bookings', 's.actor=ANY(r.required_host_user_ids)', redactHost),
  remove('booking_hosts', actor),
  redact(
    'workflow_definitions',
    `${owned} AND r.deleted_at IS NULL`,
    'enabled=false,deleted_at=clock_timestamp()',
  ),
  remove('workflow_definitions'),
  remove('event_types'),
  redact(
    'event_types',
    'r.conference_organizer_user_id=s.actor OR r.zoom_connection_id IN (SELECT id FROM conference_connections WHERE user_id=s.actor)',
    'conference_organizer_user_id=NULL,zoom_connection_id=NULL,is_active=false',
  ),
  remove('event_type_hosts', actor, 'event_type_id,user_id'),
  remove('calendar_busy', `r.calendar_id IN (${ownedCalendar})`, 'calendar_id,external_event_id'),
  remove('calendar_connections', actor),
  remove('conference_connections', actor),
  remove('schedules', actor),
  remove('profiles', actor, 'user_id'),
  remove('organization_branding', owned, 'organization_id'),
  remove('organization_brand_logos', owned, 'organization_id'),
]

async function availableSteps(trx: Trx) {
  const result = await sql<{
    installed: boolean
  }>`SELECT to_regclass('pgboss.job') IS NOT NULL AS installed`.execute(trx)
  const plan = result.rows[0]?.installed ? steps : steps.slice(1)
  return cloudEnabled(trx) ? plan : plan.filter((step) => !hostMailSteps.includes(step))
}

function checkpoint(step: Step) {
  return `erase:${step.name ?? step.table}`
}

// All child selections are ordered by their complete primary key. Include
// every component (e.g. notification recipient), never an offset or ctid.
async function applyStep(
  trx: Trx,
  target: PurgeTarget,
  step: Step,
  cursor: string | null,
  limit: number,
) {
  const table = sql.raw(step.table)
  const fields = step.key.split(',')
  const key = sql.raw(
    fields.length === 1
      ? `r.${step.key}::text`
      : `jsonb_build_array(${fields.map((field) => `r.${field}`).join(',')})::text`,
  )
  const targets = step.table === 'pgboss.job' ? sql`, ${sql.raw(queueTargets)}` : sql``
  const change = step.set
    ? sql`UPDATE ${table} r SET ${sql.raw(step.set)} FROM subject s, batch`
    : sql`DELETE FROM ${table} r USING subject s, batch`
  const join = sql.raw(fields.map((field) => `r.${field}=batch.${field}`).join(' AND '))
  const rows = await sql<{
    cursor: string
  }>`WITH ${subject(target)}${targets}, batch AS MATERIALIZED (
    SELECT ${sql.raw(fields.map((field) => `r.${field}`).join(','))}, ${key} AS cursor
    FROM ${table} r CROSS JOIN subject s
    WHERE (${sql.raw(step.where)}) ${cursor === null ? sql`` : sql`AND ${key} COLLATE "C" > ${cursor}`}
    ORDER BY ${key} COLLATE "C" LIMIT ${limit} FOR UPDATE OF r
  ) SELECT cursor FROM batch ORDER BY cursor COLLATE "C"`.execute(trx)
  if (!rows.rows.length) return rows.rows
  const ids = rows.rows.map((row) => row.cursor)
  if (step.table === 'group_slots' && !step.set) {
    await sql`DELETE FROM bookings WHERE group_slot_id=ANY(${ids}::uuid[])`.execute(trx)
  } else if (step.table === 'booking_series' && !step.set) {
    await sql`DELETE FROM bookings WHERE series_occurrence_id IN (
      SELECT id FROM booking_series_occurrences WHERE series_id=ANY(${ids}::uuid[]))`.execute(trx)
  }
  const changed = await sql`WITH ${subject(target)}, batch AS (
    SELECT ${sql.raw(fields.map((field) => `r.${field}`).join(','))} FROM ${table} r
    WHERE ${key}=ANY(${ids}::text[])
  ) ${change} WHERE ${join}`.execute(trx)
  if (step.table === 'group_slots' && step.set) {
    await sql`WITH ${subject(target)} UPDATE bookings r SET ${sql.raw(redactHost)}
      FROM subject s WHERE r.group_slot_id=ANY(${ids}::uuid[])`.execute(trx)
  }
  // Fail before removing a parent if a trigger suppressed the operation.
  // An orphaned wake may be identifiable only while its parent still exists.
  if (Number(changed.numAffectedRows) !== ids.length) throw new Error('Incomplete deletion batch')
  return rows.rows
}

export async function eraseBatch(
  trx: Trx,
  target: PurgeTarget,
  phase: string,
  cursor: string | null,
  limit: number,
) {
  if (!Number.isSafeInteger(limit) || limit <= 0) throw new Error('Invalid deletion batch size')
  await sql`SELECT set_config('hourmere.deletion_generation',${target.generation}, true)`.execute(
    trx,
  )
  const plan = await availableSteps(trx)
  const start = phase === 'erase' ? 0 : plan.findIndex((step) => checkpoint(step) === phase)
  if (start < 0) throw new Error('Invalid deletion checkpoint')
  let count = 0
  for (const step of plan.slice(start)) {
    const rows = await applyStep(trx, target, step, cursor, limit - count)
    count += rows.length
    if (count === limit)
      return { phase: checkpoint(step), cursor: rows.at(-1)?.cursor ?? null, count, done: false }
    cursor = null
  }
  return { phase: 'roots', cursor: null, count, done: true }
}

// Terminal transaction only. Keep team membership and protected admission /
// identity records until root deletion so the native FK guards remain intact.
export async function eraseRoots(trx: Trx, target: PurgeTarget) {
  await sql`DELETE FROM invitation_email_requests WHERE organization_id=${target.organizationId} OR user_id=${target.userId}`.execute(
    trx,
  )
  // The organization DELETE trigger acquires this same lock. Take it
  // explicitly even on replay of backups predating the deletion barrier.
  await sql`SELECT pg_advisory_xact_lock(hashtextextended(
    'hourmere.team-slug:'||lower(slug COLLATE pg_catalog.pg_unicode_fast),0))
    FROM auth.organization WHERE id=${target.organizationId}`.execute(trx)
  await sql`DELETE FROM auth.organization WHERE id=${target.organizationId}`.execute(trx)
  await sql`DELETE FROM auth."user" WHERE id=${target.userId}`.execute(trx)
}

const roots = [
  remove('auth.organization', 'r.id=s.org'),
  remove('auth."user"', 'r.id=s.actor'),
  remove('auth.member', 'r."organizationId"=s.org OR r."userId"=s.actor'),
  remove('invitation_email_requests', `${owned} OR ${actor}`),
  remove('scim_users', `${owned} OR r.linked_user_id=s.actor`),
  remove('scim_membership_blocks', `${owned} OR ${actor}`),
  remove('sso_identity_links', `${owned} OR ${actor}`),
  remove('sso_providers'),
  remove('sso_domains'),
  // Root deletion detaches held names for cleanup. Check only for remaining
  // tenant references here, never delete operational quarantine records.
  remove('booking_domains'),
  remove('personal_organizations', `${owned} OR ${actor}`),
  remove('import_items', "r.entity_kind IN ('user','profile') AND r.target_id=s.actor"),
]

async function inspect(trx: Trx, target: PurgeTarget, existsOnly: boolean, childrenOnly = false) {
  const plan = await availableSteps(trx)
  const targets = plan[0]?.table === 'pgboss.job' ? sql`, ${sql.raw(queueTargets)}` : sql``
  const checks = childrenOnly ? plan : [...plan, ...roots]
  if (!childrenOnly && cloudEnabled(trx)) checks.push(remove('host_mail_scopes'))
  const parts = checks.map(
    (step) => sql`(SELECT 1 FROM ${sql.raw(step.table)} r
    CROSS JOIN subject s WHERE ${sql.raw(step.where)} ${existsOnly ? sql`LIMIT 1` : sql``})`,
  )
  const union = sql.join(parts, sql` UNION ALL `)
  const result = await sql<{ n: string }>`WITH ${subject(target)}${targets}
    SELECT count(*) AS n FROM (${union} ${existsOnly ? sql`LIMIT 1` : sql``}) residual`.execute(trx)
  return Number(result.rows[0]?.n)
}

export async function hasChildResidue(trx: Trx, target: PurgeTarget) {
  return (await inspect(trx, target, true, true)) > 0
}

export async function hasErasureResidue(trx: Trx, target: PurgeTarget) {
  return (await inspect(trx, target, true)) > 0
}

export function countDeletionData(trx: Trx, target: PurgeTarget) {
  return inspect(trx, target, false)
}
