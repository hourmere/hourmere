import '@hono/zod-openapi'
import { freezeTeamAccess, revokeAccountAccess } from '@hourmere/auth'
import { createDb, createPool, type Db, hasErasureResidue, hasRetentionResidue } from '@hourmere/db'
import { invalidateRestoredBookingDomains } from '@hourmere/db/booking-domains'
import { cloudEnabled } from '@hourmere/db/entitlements'
import { cancelDeletionBookings, cancelTeamDeletionBookings } from '@hourmere/scheduling'
import { sql } from 'kysely'
import { loadConfig } from './config.ts'
import { type Exclusion, readExclusions } from './deletion-exclusions.ts'
import { deletionAudit } from './deletion-lifecycle.ts'
import { claimPurge, drainPurge, type PurgeDeps, resumePurge } from './deletion-purge.ts'
import { type Terminal, withDeletionTerminal } from './deletion-terminal.ts'
import { configureDeployment } from './entitlement-context.ts'

// A pre-request snapshot has neither a request nor barriers. Only the sealed,
// external record can recreate them. All services must remain offline.
async function stage(deps: PurgeDeps, entry: Exclusion) {
  const { generation, receipt, scope, subject, organization, requestedAt } = entry
  return deps.db.transaction().execute(async (trx) => {
    const { rows } =
      await sql`SELECT WHERE ${requestedAt}::timestamptz + interval '672 hours' <= clock_timestamp()`.execute(
        trx,
      )
    if (!rows.length) throw new Error('Cutoff not reached')
    const prior = await trx
      .selectFrom('deletion_requests')
      .selectAll()
      .where('generation', '=', generation)
      .forUpdate()
      .executeTakeFirst()
    if (
      prior &&
      (prior.receipt !== receipt ||
        prior.scope !== scope ||
        prior.requested_at.toISOString() !== requestedAt ||
        prior.state === 'cancelled' ||
        (prior.state !== 'purged' && prior.subject_id !== subject))
    )
      throw new Error('Mismatched restore')
    const userId = scope === 'account' ? subject : null
    const root =
      scope === 'account'
        ? await trx
            .selectFrom('auth.user')
            .select('id')
            .where('id', '=', subject)
            .forUpdate()
            .executeTakeFirst()
        : await trx
            .selectFrom('auth.organization')
            .select('id')
            .where('id', '=', subject)
            .forUpdate()
            .executeTakeFirst()
    if (!root || prior?.state === 'purged') {
      const t = { generation, scope, userId, organizationId: organization, email: null }
      if (
        root ||
        (prior && prior.state !== 'purged') ||
        (await hasErasureResidue(trx, t)) ||
        (await hasRetentionResidue(trx, t))
      )
        throw new Error('Inconsistent restore')
      return false
    }
    if (!prior) {
      await sql`SET LOCAL hourmere.deletion_actor='operator'`.execute(trx)
      // No real owner may be attributed a new action by an offline restore.
      // The team-only placeholder is reserved and erased with the team.
      const actor = userId ?? '00000000-0000-0000-0000-000000000000'
      await sql`INSERT INTO deletion_requests(generation,receipt,scope,subject_id,requested_by,requested_at,cancel_before,purge_before)
        SELECT ${generation},${receipt},${scope},${subject},${actor},t,t+interval '672 hours',t+interval '720 hours'
        FROM (SELECT ${requestedAt}::timestamptz t) original`.execute(trx)
      if (scope === 'organization') await freezeTeamAccess(trx, subject, new Date(requestedAt))
      else await revokeAccountAccess(trx, subject)
      await trx
        .insertInto('deletion_barriers')
        .values([
          { generation, scope, subject_id: subject },
          ...(userId && organization
            ? [{ generation, scope: 'organization', subject_id: organization }]
            : []),
        ])
        .execute()
      // Rebuild the original local transitions, including refunds and holds.
      // The live deployment already owned all sends. Never re-send on restore.
      const context = {
        generation,
        userId: actor,
        requestedAt: new Date(requestedAt),
        notify: async () => {},
      }
      if (userId)
        await cancelDeletionBookings(trx, { ...context, personalOrganizationId: organization })
      else await cancelTeamDeletionBookings(trx, { ...context, organizationId: subject })
    }
    // A restored snapshot cannot prove which requests already reached the
    // provider. In particular, pre-request cancellation recreated the obligation
    // with a different random idempotency key. Require reconciliation, never
    // send it automatically when the refund worker comes back online.
    await sql`UPDATE payment_refund_obligations r
      SET state='failed',lease_token=NULL,lease_expires_at=NULL,last_error='restore_review'
      FROM payment_checkout_attempts a
      WHERE r.attempt_id=a.id AND r.state='requested' AND (
        EXISTS (SELECT FROM deletion_work w WHERE w.generation=${generation}
          AND w.kind='booking_cancelled' AND w.target_id IN (a.booking_id::text,a.current_booking_id::text))
        OR EXISTS (SELECT FROM bookings b WHERE b.id=a.booking_id AND b.organization_id=${organization})
      )`.execute(trx)
    if (!(await resumePurge(trx, receipt))) throw new Error('Ineligible restore')
    // Restored queue contents may precede the checkpoint. Re-scan from the
    // beginning without duplicating payment or other external operations.
    await trx
      .updateTable('deletion_requests')
      .set({ purge_phase: null, purge_cursor: null })
      .where('generation', '=', generation)
      .execute()
    return true
  })
}

// The backup can predate a block, charge or suspension in *any* space. Even
// when editing is off, invalidate restored activations and keep delivery stopped
// pending reconciliation. Commit the stop before any individual replay can fail.
async function suspendRestoredTemplates(db: Db) {
  await db.transaction().execute(async (trx) => {
    const scope = await trx
      .selectFrom('host_mail_scopes')
      .select(['id', 'suspended'])
      .where('organization_id', 'is', null)
      .forUpdate()
      .executeTakeFirstOrThrow()
    if (scope.suspended) return
    const stopped = await trx
      .updateTable('host_mail_scopes')
      .set({ suspended: true, generation: sql`generation + 1` })
      .where('id', '=', scope.id)
      .returning('generation')
      .executeTakeFirstOrThrow()
    await trx
      .insertInto('host_mail_journal')
      .values({
        scope_id: scope.id,
        event: 'suspend',
        actor: 'operator',
        generation: stopped.generation,
        reason: 'restore_replay',
        was_suspended: false,
        suspended: true,
      })
      .returning('scope_id')
      .executeTakeFirstOrThrow()
  })
}

export async function replayExclusions(deps: PurgeDeps, io: Terminal) {
  if (!deps.enabled) throw new Error('Deletion disabled')
  const entries = await readExclusions(deps)
  if (!entries.length) throw new Error('Empty restore exclusion inventory')
  const remaining = new Map(entries.map((e) => [e.receipt, e]))
  io.show({ exclusions: entries.length })
  // Do not reveal capability-bearing receipts on stdout. Allow entry in any
  // order, validating the entire operator selection before the first write.
  while (remaining.size) {
    const typed = await io.ask('Exact exclusion receipt / 输入排除记录的完整回执')
    if (!remaining.delete(typed)) {
      await deletionAudit(deps.db, null, 'replay', 'operator', 'denied')
      throw new Error('Incorrect receipt')
    }
  }
  if (cloudEnabled(deps.db)) await suspendRestoredTemplates(deps.db)
  // A backup cannot attest to current ownership or in-flight issuance, even
  // for organizations outside the deletion inventory. Fence these first so
  // a failed purge and its retry cannot revive an approval.
  await deps.db.transaction().execute(invalidateRestoredBookingDomains)
  for (const entry of entries) {
    try {
      if (await stage(deps, entry)) {
        const lease = await claimPurge(deps, entry.generation)
        if (!lease || (await drainPurge(deps, lease)) !== 'complete')
          throw new Error('Replay incomplete')
      }
      await deletionAudit(deps.db, entry, 'replay', 'operator')
    } catch {
      await deletionAudit(deps.db, entry, 'replay', 'operator', 'failed')
      throw new Error('Replay incomplete')
    }
  }
  io.show({ verified: entries.length })
}

if (import.meta.main) {
  process.exitCode = await withDeletionTerminal(async (io) => {
    try {
      const config = loadConfig()
      if (process.argv.length !== 2 || !config.ACCOUNT_DELETION_ENABLED) return 1
      const db = createDb(createPool(config.DATABASE_URL))
      try {
        configureDeployment(db, config, false)
        await replayExclusions(
          {
            db,
            enabled: config.ACCOUNT_DELETION_ENABLED,
            publicUrl: config.PUBLIC_URL,
            secret: config.BETTER_AUTH_SECRET,
            directory: config.DELETION_EXCLUSION_DIRECTORY,
          },
          io,
        )
        return 0
      } finally {
        await db.destroy()
      }
    } catch {
      return 1
    }
  })
  if (process.exitCode)
    console.error('Replay incomplete. Keep services offline. / 恢复排除未完成，请勿启动服务。')
}
