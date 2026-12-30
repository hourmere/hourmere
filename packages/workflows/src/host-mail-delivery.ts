import { createHmac, randomUUID } from 'node:crypto'
import {
  type Db,
  type HostMailAlert,
  hostMailCorrelation,
  hostMailDispatchReady,
  lockHostMailMonitor,
  lockMailRecipient,
  mailFeedbackRecipientHash,
} from '@hourmere/db'
import { cloudEnabled, optionalAdmission } from '@hourmere/db/entitlements'
import type { Mailer } from '@hourmere/mail'
import type { WorkflowMailLimits } from '@hourmere/notifications/workflow-mail'
import { matchesInstallationKey } from '@hourmere/scheduling'
import { sql } from 'kysely'
import type { lockedWorkflowRun } from './dispatcher.ts'
import { hostClaimId } from './host-mail-capture.ts'
import { issueHostMailControls } from './host-mail-controls.ts'
import type { WorkflowSettings } from './operator-settings.ts'

export interface HostMailSender {
  mailer: Mailer
  publicUrl: string
  agentId: string
  agentTag: string | undefined
}

type Context = WorkflowSettings & {
  hostMail?: HostMailSender | undefined
  mailer?: Mailer
  budget: WorkflowMailLimits & { secret: string }
}
type Locked = NonNullable<Awaited<ReturnType<typeof lockedWorkflowRun>>>
type Recipient = { id: string; recipient: string; recipient_hash: Buffer; attempts: number }
type Approval = {
  scope: string
  generation: number
  root: string
  young: boolean
  author: string
  activator: string
}

function digest(key: string, purpose: string, value: string) {
  return createHmac('sha256', key).update(`hourmere/host-mail/${purpose}/v1\0${value}`).digest()
}

export async function hostJournal(
  trx: Db,
  scope: string,
  claim: string,
  event: 'fallback' | 'denial' | 'attempt' | 'outcome',
  reason: string,
  generation?: number,
) {
  await trx
    .insertInto('host_mail_journal')
    .values({
      scope_id: scope,
      evidence_id: claim,
      event,
      reason,
      actor: 'worker',
      generation: generation ?? null,
    })
    .execute()
}

/** Read both people under the identity locks. The organization lock also
 * fences membership changes, SCIM, deletion and entitlement writes. */
async function approvalFor(trx: Db, locked: Locked, recipient: Recipient, secret: string) {
  const { run, booking } = locked
  if (!booking || booking.series_occurrence_id !== null) return
  const organization = run.organization_id
  const grant = await optionalAdmission(trx, organization, 'workflows', 'mail.templates')
  if (!grant) return
  const approval = (
    await sql<{
      activation_id: string
      author: string
      activator: string
      scope: string
      generation: number
    }>`SELECT p.activation_id, p.author_user_id AS author, p.activator_user_id AS activator,
            org.id AS scope, org.generation
      FROM host_mail_captures c
      JOIN host_mail_provenance p USING (organization_id, workflow_id, revision, activation_id,
        organization_generation, instance_generation)
      JOIN host_mail_scopes org ON org.organization_id=c.organization_id
        AND org.generation=c.organization_generation AND org.pilot_approved AND NOT org.suspended
      JOIN host_mail_scopes instance ON instance.organization_id IS NULL
        AND instance.generation=c.instance_generation AND NOT instance.suspended
      WHERE c.enrollment_id=${run.enrollment_id} AND c.organization_id=${organization}
        AND c.booking_id=${booking.id}
      FOR SHARE OF p, instance, org`.execute(trx)
  ).rows[0]
  if (!approval) return

  const hosts = await trx
    .selectFrom('booking_hosts')
    .select('user_id')
    .where('booking_id', '=', booking.id)
    .orderBy('user_id')
    .forShare()
    .execute()
  const ids = hosts.map((row) => row.user_id)
  if (
    !ids.length ||
    ids.join() !== booking.required_host_user_ids.toSorted().join() ||
    recipient.id !==
      hostClaimId(
        secret,
        run.enrollment_id,
        approval.activation_id,
        recipient.recipient,
        recipient.recipient_hash,
        ids,
      )
  )
    return

  const writers = await sql<{ id: string }>`
    SELECT u.id FROM auth."user" u
    JOIN auth.member m ON m."userId"=u.id AND m."organizationId"=${organization}
    WHERE u.id IN (${approval.author},${approval.activator}) AND u."emailVerified"
      AND (CASE WHEN ${locked.auditIdentity.owner.kind}='personal'
        THEN u.id=${locked.definition?.owner_user_id ?? null}::uuid
        ELSE regexp_split_to_array(trim(m.role),'[[:space:]]*,[[:space:]]*') && ARRAY['owner','admin'] END)
      AND NOT EXISTS (SELECT FROM deletion_barriers WHERE scope='account' AND subject_id=u.id::text)
      AND NOT EXISTS (SELECT FROM scim_membership_blocks WHERE organization_id=m."organizationId"
                      AND user_id=u.id AND cleared_at IS NULL)
      AND (NOT EXISTS (SELECT FROM sso_policies WHERE organization_id=m."organizationId" AND require_sso)
        OR EXISTS (SELECT FROM sso_identity_links l JOIN sso_providers p ON p.id=l.provider_id
          AND p.organization_id=l.organization_id AND p.enabled AND p.retired_at IS NULL
          JOIN sso_provider_domains pd ON pd.provider_id=p.id AND pd.organization_id=p.organization_id
          JOIN sso_domains d ON d.id=pd.domain_id AND d.organization_id=pd.organization_id
            AND d.name=split_part(l.proven_email,'@',2) AND d.retired_at IS NULL AND d.verified_at IS NOT NULL
            AND d.verification_expires_at>statement_timestamp()
          WHERE ((p.protocol='oidc' AND ${grant.features['identity.oidc']})
            OR (p.protocol='saml' AND ${grant.features['identity.saml']}))
            AND l.organization_id=m."organizationId" AND l.user_id=u.id AND l.retired_at IS NULL
            AND l.proven_email=lower(trim(u.email))))
    ORDER BY u.id FOR SHARE OF m, u`.execute(trx)
  if (
    ![approval.author, approval.activator].every((id) => writers.rows.some((row) => row.id === id))
  )
    return

  // Use plan transitions, not unrelated edits to other entitlement overrides.
  // A missing history (including a missing intermediate revision) is not proof of age.
  const evidence = (
    await sql<{ cooled: boolean; young: boolean }>`
    WITH history AS (
      SELECT revision, before_policy, after_policy, created_at,
        lag(after_policy) OVER (ORDER BY revision) AS previous
      FROM organization_entitlement_history WHERE organization_id=${organization}
    ), transition AS (
      SELECT count(*) AS revisions, bool_and(revision=1 OR previous=before_policy) AS intact,
        max(created_at) FILTER (WHERE before_policy->'plan' IS DISTINCT FROM after_policy->'plan'
          OR (before_policy->'overrides' ?| ARRAY['workflows','mail.templates']
            AND NOT (after_policy->'overrides' ?| ARRAY['workflows','mail.templates']))) AS changed
      FROM history
    ), age AS (
      SELECT greatest(a."createdAt", b."createdAt", o."createdAt", t.changed, s.changed_at,
               CASE WHEN g.generation>1 THEN g.changed_at END) AS since
      FROM transition t, auth."user" a, auth."user" b, auth.organization o,
        host_mail_scopes s, host_mail_scopes g, organization_entitlements e, history h
      WHERE a.id=${approval.author} AND b.id=${approval.activator} AND o.id=${organization}
        AND s.id=${approval.scope} AND g.organization_id IS NULL AND e.organization_id=o.id
        AND e.plan IN ('pro','team') AND t.changed IS NOT NULL AND t.intact
        AND e.revision=t.revisions AND e.revision=h.revision
        AND h.after_policy=jsonb_build_object('plan', e.plan, 'revision', e.revision, 'overrides', e.overrides)
        AND isfinite(a."createdAt") AND isfinite(b."createdAt") AND isfinite(o."createdAt") AND isfinite(t.changed)
    ) SELECT since <= statement_timestamp() - interval '24 hours' AS cooled,
             since > statement_timestamp() - interval '168 hours' AS young FROM age
    `.execute(trx)
  ).rows[0]
  if (!evidence?.cooled) return

  const root = (
    await sql<{ id: string }>`
    WITH RECURSIVE chain AS (
      SELECT id, rescheduled_from_id FROM bookings WHERE id=${booking.id}
      UNION
      SELECT b.id, b.rescheduled_from_id FROM bookings b JOIN chain c ON c.rescheduled_from_id=b.id
      WHERE b.organization_id=${organization}
    ) SELECT id FROM chain WHERE rescheduled_from_id IS NULL
      AND NOT EXISTS (SELECT FROM departure_booking_handoffs h JOIN chain c ON h.replacement_booking_id=c.id)
    `.execute(trx)
  ).rows[0]
  if (root) return { ...approval, root: root.id, young: evidence.young }
}

function ready(ctx: Context): ctx is Context & { hostMail: HostMailSender } {
  const sender = ctx.hostMail
  const caps = [
    ctx.budget.mailMaxPerHour ?? 100,
    ctx.budget.workflowMailMaxPerHour ?? 20,
    ctx.budget.workflowOwnerMailMaxPerHour ?? 5,
  ]
  return (
    ctx.workflowsEnabled === true &&
    ctx.workflowTemplates?.mode === 'cloud' &&
    ctx.workflowTemplates.enabled &&
    !!sender &&
    sender.mailer !== ctx.mailer &&
    !!sender.mailer.sendWorkflowAttempt &&
    sender.mailer.deliveryAvailable !== false &&
    !!sender.agentId &&
    !!sender.agentTag &&
    ctx.budget.secret.length >= 32 &&
    URL.canParse(sender.publicUrl) &&
    new URL(sender.publicUrl).origin === sender.publicUrl &&
    sender.publicUrl.startsWith('https://') &&
    ctx.budget.mailSuppressionEnabled === true &&
    caps.every((cap) => Number.isSafeInteger(cap) && cap > 0 && cap <= 2147483647)
  )
}

function hashes(key: string, approval: Approval, email: string) {
  return {
    author_hash: digest(key, 'account', approval.author),
    activator_hash: digest(key, 'account', approval.activator),
    mailbox_hash: digest(key, 'mailbox', email.trim().toLowerCase()),
  }
}

type Charge = ReturnType<typeof hashes> & {
  scope_id: string
  claim_id: string
  organization_id: string
}
type Reservation = { charge: Charge; approval: Approval; sender: HostMailSender; retry: boolean }

/** Both callers hold the ordered parent locks. New admissions and retries
 * additionally hold the shared mail ledger lock until the marker commits. */
export async function hostMailPermission(
  trx: Db,
  ctx: Context,
  locked: Locked,
  recipient: Recipient,
  email: string,
  custom: boolean,
  alerts: HostMailAlert[],
  final = false,
): Promise<Reservation | 'skip' | 'builtin'> {
  const organization = locked.run.organization_id
  const retry = recipient.attempts > 0
  const existing = retry
    ? await trx
        .selectFrom('host_mail_charges')
        .selectAll()
        .where('claim_id', '=', recipient.id)
        .executeTakeFirst()
    : undefined
  if (retry && !existing) return final ? 'skip' : 'builtin'
  const fallback = async () => {
    if (final) return 'skip' as const
    const scope = await trx
      .selectFrom('host_mail_scopes')
      .select('id')
      .where('organization_id', '=', organization)
      .executeTakeFirst()
    if (scope)
      await hostJournal(
        trx,
        scope.id,
        recipient.id,
        existing ? 'denial' : 'fallback',
        existing ? 'retry_ineligible' : 'ineligible',
      )
    return existing ? ('skip' as const) : ('builtin' as const)
  }
  if (!custom || !ready(ctx) || !(await matchesInstallationKey(trx, ctx.budget.secret)))
    return fallback()
  // Lock the instance before the organization scope and suppression lock.
  // Re-read freshness after any waits, immediately before final authorization.
  await lockHostMailMonitor(trx)
  const approval = await approvalFor(trx, locked, recipient, ctx.budget.secret)
  if (!approval) return fallback()
  const charge = {
    ...hashes(ctx.budget.secret, approval, email),
    scope_id: approval.scope,
    claim_id: recipient.id,
    organization_id: organization,
  }
  if (
    existing &&
    (existing.scope_id !== approval.scope ||
      existing.organization_id !== organization ||
      !existing.author_hash.equals(charge.author_hash) ||
      !existing.activator_hash.equals(charge.activator_hash) ||
      !existing.mailbox_hash.equals(charge.mailbox_hash))
  )
    return fallback()

  // The scope share lock precedes this separate read, so a recipient action
  // that committed first is visible even after a lock wait at READ COMMITTED.
  const blocked = await trx
    .selectFrom('host_mail_blocks')
    .select('organization_id')
    .where('organization_id', '=', organization)
    .where('mailbox_hash', '=', charge.mailbox_hash)
    .executeTakeFirst()
  if (blocked || (!final && !(await withinLimits(trx, charge, approval, retry)))) {
    if (!final)
      await hostJournal(
        trx,
        approval.scope,
        recipient.id,
        'denial',
        blocked ? 'blocked' : 'limit',
        approval.generation,
      )
    return 'skip'
  }
  await lockMailRecipient(trx, mailFeedbackRecipientHash(email, ctx.budget.secret).toString('hex'))
  if (!ctx.hostMail.agentTag || !(await hostMailDispatchReady(trx, ctx.hostMail.agentTag, alerts)))
    return fallback()
  return { charge, approval, sender: ctx.hostMail, retry }
}

async function withinLimits(trx: Db, c: Charge, approval: Approval, retry: boolean) {
  const chain = await trx
    .selectFrom('host_mail_chain_counts')
    .selectAll()
    .where('root_booking_id', '=', approval.root)
    .executeTakeFirst()
  if (
    chain &&
    (chain.organization_id !== c.organization_id ||
      !chain.mailbox_hash.equals(c.mailbox_hash) ||
      (!retry && chain.deliveries >= 2))
  )
    return false
  if (retry && !chain) return false
  const accountCap = approval.young ? 5 : 20
  const result = await sql<{ allowed: boolean }>`
    SELECT count(*) FILTER (WHERE organization_id=${c.organization_id}) < ${approval.young ? 5 : 40}
      AND count(*) FILTER (WHERE ${c.author_hash} IN (author_hash,activator_hash)) < ${accountCap}
      AND count(*) FILTER (WHERE ${c.activator_hash} IN (author_hash,activator_hash)) < ${accountCap}
      AND count(*) FILTER (WHERE mailbox_hash=${c.mailbox_hash}) < 2 AS allowed
    FROM host_mail_charges WHERE charged_at>statement_timestamp()-interval '24 hours'
      AND claim_id<>${c.claim_id} AND (organization_id=${c.organization_id} OR mailbox_hash=${c.mailbox_hash}
        OR author_hash IN (${c.author_hash},${c.activator_hash}) OR activator_hash IN (${c.author_hash},${c.activator_hash}))
    `.execute(trx)
  return result.rows[0]?.allowed === true
}

export async function stampHostMail(
  trx: Db,
  { charge, approval, sender, retry }: Reservation,
  key: string,
  email: string,
) {
  if (retry) {
    await trx
      .updateTable('host_mail_charges')
      .set({ charged_at: sql`clock_timestamp()` })
      .where('claim_id', '=', charge.claim_id)
      .returning('claim_id')
      .executeTakeFirstOrThrow()
  } else {
    await trx
      .insertInto('host_mail_chain_counts')
      .values({
        root_booking_id: approval.root,
        organization_id: charge.organization_id,
        mailbox_hash: charge.mailbox_hash,
      })
      .onConflict((oc) =>
        oc
          .column('root_booking_id')
          .doUpdateSet((eb) => ({ deliveries: eb('host_mail_chain_counts.deliveries', '+', 1) })),
      )
      .execute()
    await trx.insertInto('host_mail_charges').values(charge).execute()
  }
  const id = randomUUID()
  const reference = randomUUID()
  const correlation = hostMailCorrelation(key, sender.agentId, reference, email)
  await trx
    .insertInto('host_mail_attempts')
    .values({
      id,
      scope_id: approval.scope,
      claim_id: charge.claim_id,
      correlation_hash: correlation,
    })
    .execute()
  await hostJournal(trx, approval.scope, id, 'attempt', 'marked', approval.generation)
  const controls = await issueHostMailControls(trx, {
    scopeId: approval.scope,
    claimId: charge.claim_id,
    key,
    publicUrl: sender.publicUrl,
  })
  return { id, controls, reference }
}

export async function settleHostMail(trx: Db, claim: string, outcome: string) {
  if (!cloudEnabled(trx)) return
  const attempts = await trx
    .updateTable('host_mail_attempts')
    .set({ outcome: outcome === 'sent' ? 'accepted' : outcome })
    .where('claim_id', '=', claim)
    .where('outcome', '=', 'dispatching')
    .returning(['scope_id', 'id', 'outcome'])
    .execute()
  for (const attempt of attempts)
    await hostJournal(trx, attempt.scope_id, attempt.id, 'outcome', attempt.outcome)
}
