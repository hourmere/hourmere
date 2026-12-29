import { createHmac } from 'node:crypto'
import { reconcileHostMailFeedback } from './host-mail-feedback.ts'
import { evidenceHandle, hostMailHealth, lockHostMailMonitor } from './host-mail-health.ts'
import { type HostMailMetrics, hostMailMetrics, hostMailThresholds } from './host-mail-metrics.ts'
import type { Db } from './index.ts'

export {
  acceptHostMailProbe,
  lockHostMailMonitor,
  recordHostMailFault,
} from './host-mail-health.ts'

export type HostMailAlert = { reason: string; id: string }

export function alertHostMail(alerts: HostMailAlert[]) {
  for (const { reason, id } of alerts)
    console.error(`${new Date().toISOString()} ERROR host-mail ${reason} ${id}`)
}

async function transition(
  tx: Db,
  scope_id: string,
  suspended: boolean,
  reason: string,
  affected: number | null,
  operator?: string,
) {
  const scope = await tx
    .updateTable('host_mail_scopes')
    .set((eb) => ({ generation: eb('generation', '+', 1), suspended }))
    .where('id', '=', scope_id)
    .where('suspended', '!=', suspended)
    .returning('generation')
    .executeTakeFirst()
  if (!scope) return
  const { id } = await tx
    .insertInto('host_mail_journal')
    .values({
      scope_id,
      generation: scope.generation,
      event: suspended ? 'suspend' : 'resume',
      reason,
      actor: operator ? 'operator' : 'system',
      evidence_id: operator ?? null,
      affected,
      was_suspended: !suspended,
      suspended,
    })
    .returning('id')
    .executeTakeFirstOrThrow()
  return { reason, id }
}

async function evaluateScope(
  tx: Db,
  m: HostMailMetrics,
  alerts: HostMailAlert[],
  fault?: string | null,
) {
  const { stop, softAlert } = hostMailThresholds(m)
  if (!fault && !stop && !m.latestLateClaim && m.softAlertActive === softAlert) return
  const scope_id = m.scopeId
  const scope = await tx
    .selectFrom('host_mail_scopes')
    .select(['generation', 'suspended'])
    .where('id', '=', scope_id)
    .forNoKeyUpdate()
    .executeTakeFirst()
  if (!scope) return
  async function note(reason: string, affected: number, evidence_id: string | null = null) {
    const { id } = await tx
      .insertInto('host_mail_journal')
      .values({
        scope_id,
        event: evidence_id ? 'outcome' : 'threshold',
        reason,
        affected,
        generation: scope?.generation ?? null,
        evidence_id,
      })
      .returning('id')
      .executeTakeFirstOrThrow()
    return { reason, id }
  }
  if (m.latestLateClaim && m.organizationId) {
    const paged = await tx
      .selectFrom('host_mail_journal')
      .select('id')
      .where('scope_id', '=', scope_id)
      .where('reason', '=', 'late_complaint')
      .where('evidence_id', '=', m.latestLateClaim)
      .executeTakeFirst()
    if (!paged) alerts.push(await note('late_complaint', m.lateComplaints, m.latestLateClaim))
  }
  if (softAlert && !m.softAlertActive) alerts.push(await note('soft_alert', m.soft))
  if (!softAlert && m.softAlertActive) await note('soft_clear', m.soft)
  const reason = fault ?? stop
  if (!reason || scope.suspended) return
  const count = stop
    ? {
        complaint: m.unreviewedComplaints,
        reports: m.reportMailboxes,
        hard_count: m.hard24h,
        hard_rate: m.hard,
        soft_rate: m.soft,
        complaint_rate: m.complaints,
      }[stop]
    : null
  if (!fault) await note('cohort', m.n)
  const alert = await transition(tx, scope_id, true, reason, fault ? null : (count ?? null))
  if (alert) alerts.push(alert)
}

// Report intake already owns this organization scope. No instance lock
// upgrade or provider dependency is needed to block and open the case.
export async function evaluateHostMailReport(tx: Db, scopeId: string) {
  const alerts: HostMailAlert[] = []
  const [m] = await hostMailMetrics(tx, scopeId)
  if (m) await evaluateScope(tx, m, alerts)
  return alerts
}

export async function evaluateHostMail(tx: Db, agentTag?: string) {
  await lockHostMailMonitor(tx)
  await reconcileHostMailFeedback(tx)
  const health = await hostMailHealth(tx, agentTag)
  const alerts: HostMailAlert[] = []
  for (const m of await hostMailMetrics(tx))
    await evaluateScope(tx, m, alerts, m.organizationId === null ? health.reason : null)
  return alerts
}

// Run under the same conflicting instance lock before both marking and
// handoff. Even the first request after a monitor outage latches the stop.
export async function hostMailDispatchReady(tx: Db, agentTag: string, alerts: HostMailAlert[]) {
  const scope = await lockHostMailMonitor(tx)
  const { reason } = await hostMailHealth(tx, agentTag)
  if (!reason) return true
  const alert = await transition(tx, scope, true, reason, null)
  if (alert) alerts.push(alert)
  return false
}

export type HostMailCommand =
  | { action: 'show' }
  | {
      action: 'suspend' | 'resume'
      expectedRevision: number
      operator: string
      ticket: string
      review?: string | undefined
    }

export async function operateHostMail(
  db: Db,
  organizationId: string | null,
  command: HostMailCommand,
  key: string,
  agentTag?: string,
) {
  return db.transaction().execute(async (tx) => {
    const instance = await lockHostMailMonitor(tx)
    const scope = await tx
      .selectFrom('host_mail_scopes')
      .selectAll()
      .where(organizationId === null ? 'id' : 'organization_id', '=', organizationId ?? instance)
      .forNoKeyUpdate()
      .executeTakeFirstOrThrow()
    if (
      command.action !== 'show' &&
      (command.expectedRevision !== scope.generation ||
        scope.suspended === (command.action === 'suspend'))
    )
      throw new Error('Unexpected host mail state')
    const health = await hostMailHealth(tx, agentTag)
    const [metrics] = await hostMailMetrics(tx, scope.id)
    if (!metrics) throw new Error('Host mail metrics unavailable')
    const global = await tx
      .selectFrom('host_mail_scopes')
      .select('suspended')
      .where('id', '=', instance)
      .executeTakeFirstOrThrow()
    if (command.action === 'show') {
      const recent = await tx
        .selectFrom('host_mail_journal')
        .select(['id', 'event', 'actor', 'reason', 'generation', 'affected', 'occurred_at'])
        .where('scope_id', '=', scope.id)
        .where('event', 'in', ['suspend', 'resume', 'threshold', 'grant_loss'])
        .orderBy('occurred_at', 'desc')
        .limit(20)
        .execute()
      return {
        revision: scope.generation,
        suspended: scope.suspended,
        instanceSuspended: global.suspended,
        health,
        metrics,
        recent,
      }
    }
    if (command.action === 'resume') {
      // A reviewed complaint is acknowledged by the resume journal cursor.
      // All active rate/volume breaches must age out. Unresolvable evidence
      // requires a newer successful probe and explicit instance review.
      const breach = hostMailThresholds({ ...metrics, unreviewedComplaints: 0 }).stop
      if (
        !agentTag ||
        breach ||
        (organizationId && global.suspended) ||
        (health.reason && (organizationId || health.reason !== 'unresolved_feedback')) ||
        health.stale ||
        health.expired ||
        health.needsProof ||
        health.timedOut ||
        (health.review !== null && (organizationId !== null || command.review !== health.review)) ||
        (command.review && command.review !== health.review)
      )
        throw new Error('Host mail recovery blocked')
    }
    if (command.action === 'resume' && command.review) {
      // The monitor lock freezes intake while the operator acknowledges this
      // exact set. Retain the evidence and total counts for investigation.
      await tx
        .insertInto('host_mail_journal')
        .values({
          scope_id: instance,
          event: 'outcome',
          actor: 'operator',
          generation: scope.generation + 1,
          reason: 'feedback_review',
          evidence_id: evidenceHandle(Buffer.from(command.review, 'hex')),
        })
        .execute()
    }
    const handle = evidenceHandle(
      createHmac('sha256', key)
        .update('host-mail/operator/v1\0')
        .update(JSON.stringify([command.operator, command.ticket]))
        .digest(),
    )
    const result = await transition(
      tx,
      scope.id,
      command.action === 'suspend',
      'manual',
      null,
      handle,
    )
    if (!result) throw new Error('Unexpected host mail state')
    return {
      revision: scope.generation + 1,
      suspended: command.action === 'suspend',
      auditId: result.id,
    }
  })
}
