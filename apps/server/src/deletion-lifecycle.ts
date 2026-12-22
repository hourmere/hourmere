import type { Database, DeletionRequests } from '@hourmere/db'
import { type Selectable, sql, type Transaction } from 'kysely'

export function deadlines(r: Pick<Selectable<DeletionRequests>, 'cancel_before' | 'purge_before'>) {
  return { cancelBefore: r.cancel_before.toISOString(), purgeBefore: r.purge_before.toISOString() }
}
export function estimatedDeadlines(at: Date) {
  const after = (hours: number) => new Date(at.getTime() + hours * 3600000).toISOString()
  return { cancelBefore: after(672), purgeBefore: after(720) }
}

export function createDeletionRequest(
  trx: Transaction<Database>,
  scope: 'account' | 'organization',
  subjectId: string,
  userId: string,
) {
  return trx
    .insertInto('deletion_requests')
    .columns([
      'scope',
      'subject_id',
      'requested_by',
      'requested_at',
      'cancel_before',
      'purge_before',
    ])
    .expression(sql`SELECT ${scope},${subjectId},${userId},t,t+interval '672 hours',t+interval '720 hours'
    FROM (SELECT date_trunc('milliseconds',clock_timestamp()) AS t) instant`)
    .returningAll()
    .executeTakeFirstOrThrow()
}

export function receipt(request: Selectable<DeletionRequests>) {
  return {
    receipt: request.receipt,
    state: request.state,
    requestedAt: request.requested_at.toISOString(),
    ...deadlines(request),
  }
}

export async function deletionAudit(
  db: import('@hourmere/db').Db,
  request: { receipt: string; scope: string } | null,
  action:
    | 'inspect'
    | 'dry-run'
    | 'retry'
    | 'resume'
    | 'initiate'
    | 'cancel'
    | 'replay'
    | 'failure'
    | 'claim'
    | 'complete'
    | 'request',
  actor: 'operator' | 'worker' | 'holder',
  outcome: 'ok' | 'denied' | 'failed' | 'residue' | 'stalled' | 'overdue' | 'settlement' = 'ok',
  count = 0,
) {
  await db
    .insertInto('deletion_events')
    .values({
      receipt: request?.receipt ?? crypto.randomUUID(),
      scope: request?.scope ?? 'unknown',
      action,
      actor,
      outcome,
      affected: count,
    })
    .execute()
}
