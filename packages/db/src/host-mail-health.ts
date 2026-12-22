import { createHmac } from 'node:crypto'
import { sql } from 'kysely'
import type { Db } from './index.ts'

// The journal accepts UUID evidence handles. Use 128 bits of a purpose-keyed
// digest, never the submitted reference, operator label or destination.
export function evidenceHandle(digest: Buffer) {
  return digest
    .subarray(0, 16)
    .toString('hex')
    .replace(/^(........)(....)(....)(....)(............)$/, '$1-$2-$3-$4-$5')
}

export function hostMailAgentTag(key: string, agentId: string) {
  return evidenceHandle(
    createHmac('sha256', key).update('host-mail/agent/v1\0').update(agentId).digest(),
  )
}

export async function lockHostMailMonitor(tx: Db) {
  if (!tx.isTransaction) throw new Error('Host mail monitor requires a transaction')
  const scope = await tx
    .selectFrom('host_mail_scopes')
    .select('id')
    .where('organization_id', 'is', null)
    .forNoKeyUpdate()
    .executeTakeFirstOrThrow()
  return scope.id
}

export async function recordHostMailFault(
  tx: Db,
  reason: 'provider_suspended' | 'proof_failed' | 'malformed_feedback',
  evidence: Buffer,
) {
  const scope_id = await lockHostMailMonitor(tx)
  await tx
    .insertInto('host_mail_journal')
    .values({
      scope_id,
      event: 'outcome',
      reason,
      actor: 'provider',
      evidence_id: evidenceHandle(evidence),
    })
    .execute()
}

// A probe is a pre-registered hard bounce at a dedicated operator sink.
// Its single-use handle binds agent + random reference + exact alias. A
// duplicated or late callback cannot extend the proof's lifetime.
export async function acceptHostMailProbe(tx: Db, correlation: Buffer) {
  const id = evidenceHandle(correlation)
  const registered = await tx
    .selectFrom('host_mail_journal')
    .select([
      'scope_id',
      sql<boolean>`occurred_at > statement_timestamp() - interval '15 minutes'`.as('fresh'),
    ])
    .where('id', '=', id)
    .where('reason', '=', 'probe_registered')
    .executeTakeFirst()
  if (!registered) return false
  if (registered.fresh) {
    await sql`INSERT INTO host_mail_journal(scope_id,event,actor,reason,evidence_id)
      SELECT ${registered.scope_id}, 'outcome','provider','probe_passed',${id}
      WHERE NOT EXISTS (SELECT FROM host_mail_journal WHERE scope_id=${registered.scope_id}
        AND evidence_id=${id} AND reason IN ('probe_passed','proof_failed'))`.execute(tx)
  }
  return true
}

export async function hostMailHealth(db: Db, agentTag?: string) {
  const {
    rows: [state],
  } = await sql<{
    heartbeat: Date | null
    proof: Date | null
    lastProbe: Date | null
    stale: boolean
    expired: boolean
    timedOut: boolean
    due: boolean
    failure: string | null
    unmatched: number
    malformed: number
    overdue: boolean
    needsProof: boolean
    review: string | null
  }>`
    WITH history AS (
      SELECT j.* FROM host_mail_journal j JOIN host_mail_scopes s ON s.id=j.scope_id
      WHERE s.organization_id IS NULL AND j.reason <> 'monitor_heartbeat'
        AND j.occurred_at <= statement_timestamp()
        AND j.occurred_at >= statement_timestamp()-interval '888 hours'
    ), reviewed AS (
      SELECT coalesce(max(occurred_at),'-infinity') AS cutoff FROM history WHERE reason='feedback_review'
    ), incidents AS (
      SELECT received_at AS at, false AS malformed, provider_event_id AS identity FROM host_mail_feedback
        WHERE attempt_id IS NULL
      UNION ALL SELECT occurred_at, true, id::text FROM history WHERE reason='malformed_feedback'
    ), pending AS (
      SELECT * FROM incidents WHERE at > (SELECT cutoff FROM reviewed)
    ), probes AS (
      SELECT r.occurred_at AS registered, p.occurred_at AS passed
      FROM history r LEFT JOIN history p ON p.evidence_id=r.id AND p.reason='probe_passed'
      WHERE r.reason='probe_registered' AND (${agentTag ?? null}::uuid IS NULL OR r.evidence_id=${agentTag ?? null})
    ), status AS (
      SELECT (SELECT max(occurred_at) FROM host_mail_journal
          WHERE scope_id=(SELECT id FROM host_mail_scopes WHERE organization_id IS NULL)
            AND reason='monitor_heartbeat' AND occurred_at<=statement_timestamp()) AS heartbeat,
        (SELECT max(registered) FROM probes WHERE passed IS NOT NULL) AS proof,
        (SELECT max(registered) FROM probes) AS latest,
        (SELECT reason FROM history WHERE reason IN ('provider_suspended','proof_failed')
          AND occurred_at>coalesce((SELECT max(registered) FROM probes WHERE passed IS NOT NULL),'-infinity')
          ORDER BY occurred_at DESC LIMIT 1) AS fault
    )
    SELECT heartbeat, proof, latest AS "lastProbe", fault AS failure,
      heartbeat IS NULL OR heartbeat < statement_timestamp()-interval '5 minutes' AS stale,
      proof IS NULL OR proof <= statement_timestamp()-interval '24 hours' AS expired,
      EXISTS (SELECT FROM probes WHERE registered > coalesce(proof,'-infinity')
        AND passed IS NULL AND registered <= statement_timestamp()-interval '15 minutes') AS "timedOut",
      latest IS NULL OR latest <= statement_timestamp() -
        CASE WHEN fault IS NOT NULL OR latest IS DISTINCT FROM proof THEN interval '1 hour'
        ELSE interval '23 hours' END AS due,
      (SELECT count(*)::int FROM incidents WHERE NOT malformed) AS unmatched,
      (SELECT count(*)::int FROM incidents WHERE malformed) AS malformed,
      (SELECT encode(sha256(convert_to(string_agg(identity,',' ORDER BY identity),'UTF8')),'hex')
        FROM pending) AS review,
      EXISTS (SELECT FROM pending WHERE at <= statement_timestamp()-interval '15 minutes') AS overdue,
      EXISTS (SELECT FROM pending WHERE at >= coalesce(proof,'-infinity')) AS "needsProof"
    FROM status`.execute(db)
  if (!state) throw new Error('Host mail health unavailable')
  const reason =
    state.failure ??
    (state.timedOut
      ? 'proof_failed'
      : state.overdue
        ? 'unresolved_feedback'
        : state.stale
          ? 'monitor_stale'
          : state.expired
            ? 'proof_expired'
            : null)
  return { ...state, reason }
}
