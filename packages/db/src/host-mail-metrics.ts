import { sql } from 'kysely'
import type { Db } from './index.ts'

interface Counts {
  scopeId: string
  organizationId: string | null
  n: number
  complaints: number
  hard: number
  soft: number
  unknown: number
  unreviewedComplaints: number
  lateComplaints: number
  latestLateClaim: string | null
  hard24h: number
  reportMailboxes: number
  maxLagSeconds: number | null
  skips: Record<string, number>
}

export interface HostMailMetrics extends Counts {
  complaintRate: number | null
  hardRate: number | null
  softRate: number | null
  softAlertActive: boolean
}

/**
 * Use one database snapshot and clock for both scopes. Roll up to claims before
 * counting, retaining detached charges in the sender totals after erasure.
 * Suppression removal has no effect on evidence or rates. Review applies to
 * attribution time (a pending callback can be matched after operator release).
 */
export async function hostMailMetrics(db: Db, scopeId?: string): Promise<HostMailMetrics[]> {
  const { rows } = await sql<Counts & { softAlertActive: boolean }>`
    WITH targets AS (
      SELECT s.id, s.organization_id, coalesce(max(j.occurred_at), '-infinity') AS reviewed
      FROM host_mail_scopes s
      LEFT JOIN host_mail_journal j ON j.scope_id=s.id AND j.event='resume'
      ${scopeId === undefined ? sql`` : sql`WHERE s.id=${scopeId}`}
      GROUP BY s.id
    ), matched AS (
      SELECT f.scope_id, f.attempt_id,
        min(f.received_at) FILTER (WHERE e.event_type='complaint') AS complaint_at,
        min(f.received_at) FILTER (WHERE e.event_type='hard_bounce') AS hard_at,
        bool_or(e.event_type='soft_bounce') AS soft,
        max(f.received_at) FILTER (WHERE f.received_at>statement_timestamp()-interval '168 hours') AS recent
      FROM host_mail_feedback f JOIN mail_feedback_events e USING (provider_event_id)
      WHERE f.attempt_id IS NOT NULL
      GROUP BY f.scope_id, f.attempt_id
    ), attributed AS (
      SELECT scope_id, evidence_id, min(occurred_at) AS linked_at
      FROM host_mail_journal WHERE event='outcome' AND actor='provider' AND reason='complaint'
      GROUP BY scope_id, evidence_id
    ), attempts AS (
      SELECT a.scope_id, a.claim_id, a.outcome, a.attempted_at,
        a.attempted_at>statement_timestamp()-interval '168 hours' AS in_window,
        a.outcome='accepted' OR m.attempt_id IS NOT NULL AS submitted,
        m.complaint_at, m.hard_at, m.soft, m.recent,
        CASE WHEN m.complaint_at IS NOT NULL THEN coalesce(j.linked_at,m.complaint_at) END AS attributed_at
      FROM host_mail_attempts a
      LEFT JOIN matched m ON m.scope_id=a.scope_id AND m.attempt_id=a.id
      LEFT JOIN attributed j ON j.scope_id=a.scope_id AND j.evidence_id=a.id
      WHERE a.outcome IN ('accepted','delivery_unknown')
        AND (a.attempted_at>statement_timestamp()-interval '168 hours' OR m.attempt_id IS NOT NULL)
    ), claims AS (
      SELECT scope_id, claim_id,
        bool_or(in_window AND submitted) AS sent,
        bool_or(in_window AND outcome='delivery_unknown') AS uncertain,
        bool_or(in_window AND complaint_at IS NOT NULL) AS complaint,
        bool_or(in_window AND hard_at IS NOT NULL) AS hard,
        bool_or(in_window AND soft) AS soft,
        min(hard_at) AS hard_at, min(attributed_at) AS attributed_at,
        min(complaint_at-attempted_at)>=interval '168 hours' AS late,
        max(recent-attempted_at) AS lag
      FROM attempts GROUP BY scope_id,claim_id
    ), counts AS (
      SELECT t.id, count(*) FILTER (WHERE c.sent)::int AS n,
        count(*) FILTER (WHERE c.uncertain AND NOT c.sent)::int AS unknown,
        count(*) FILTER (WHERE c.complaint)::int AS complaints,
        count(*) FILTER (WHERE c.hard)::int AS hard,
        count(*) FILTER (WHERE c.soft)::int AS soft,
        count(*) FILTER (WHERE c.hard_at>statement_timestamp()-interval '24 hours')::int AS "hard24h",
        count(*) FILTER (WHERE c.attributed_at>t.reviewed)::int AS "unreviewedComplaints",
        count(*) FILTER (WHERE c.attributed_at>t.reviewed AND c.late)::int AS "lateComplaints",
        (array_agg(c.claim_id ORDER BY c.attributed_at DESC,c.claim_id)
          FILTER (WHERE c.attributed_at>t.reviewed AND c.late))[1] AS "latestLateClaim",
        extract(epoch FROM max(c.lag))::float8 AS "maxLagSeconds"
      FROM targets t LEFT JOIN claims c ON t.organization_id IS NULL OR t.id=c.scope_id GROUP BY t.id
    ), reports AS (
      SELECT t.id, count(DISTINCT ch.mailbox_hash)::int AS mailboxes
      FROM host_mail_reports r JOIN host_mail_charges ch USING (scope_id,claim_id)
      JOIN targets t ON t.organization_id IS NULL OR t.id=r.scope_id
      WHERE r.reported_at>statement_timestamp()-interval '168 hours' GROUP BY t.id
    ), skips AS (
      SELECT t.id, j.reason, count(*)::int AS total
      FROM host_mail_journal j JOIN targets t ON t.organization_id IS NULL OR t.id=j.scope_id
      WHERE j.occurred_at>statement_timestamp()-interval '168 hours' AND j.reason IS NOT NULL
        AND (j.event IN ('denial','fallback') OR (j.event='outcome' AND j.reason='skipped'))
      GROUP BY t.id,j.reason
    )
    SELECT t.id AS "scopeId", t.organization_id AS "organizationId",
      c.n,c.unknown,c.complaints,c.hard,c.soft,c."hard24h",c."unreviewedComplaints",
      c."lateComplaints",c."latestLateClaim",c."maxLagSeconds",
      coalesce(r.mailboxes,0) AS "reportMailboxes",
      coalesce((SELECT j.reason='soft_alert' FROM host_mail_journal j WHERE j.scope_id=t.id
        AND j.reason IN ('soft_alert','soft_clear') ORDER BY j.occurred_at DESC LIMIT 1),false) AS "softAlertActive",
      coalesce((SELECT jsonb_object_agg(reason,total) FROM skips k WHERE k.id=t.id),'{}') AS skips
    FROM targets t JOIN counts c USING (id) LEFT JOIN reports r USING (id)
    ORDER BY t.organization_id NULLS FIRST`.execute(db)
  return rows.map((row) => ({
    ...row,
    complaintRate: row.n ? row.complaints / row.n : null,
    hardRate: row.n ? row.hard / row.n : null,
    softRate: row.n ? row.soft / row.n : null,
  }))
}

type Signals = Pick<
  Counts,
  | 'organizationId'
  | 'n'
  | 'complaints'
  | 'hard'
  | 'soft'
  | 'hard24h'
  | 'reportMailboxes'
  | 'unreviewedComplaints'
>

// Compare integer products rather than rounded rates. Check active breaches
// before reviewable incidents so acknowledging a complaint cannot mask one.
export function hostMailThresholds(m: Signals) {
  const instance = m.organizationId === null
  const softAlert = m.n >= 20 && m.soft * 10 >= m.n
  const stop = () => {
    if (instance && m.n > 0 && m.complaints >= 2 && m.complaints * 1000 >= m.n)
      return 'complaint_rate'
    if (m.n >= (instance ? 100 : 20) && m.hard * 20 >= m.n) return 'hard_rate'
    if (m.n >= 50 && m.soft * 5 >= m.n) return 'soft_rate'
    if (!instance) {
      if (m.hard24h >= 3) return 'hard_count'
      if (m.reportMailboxes >= 2) return 'reports'
      if (m.unreviewedComplaints >= 1) return 'complaint'
    }
    return null
  }
  return { stop: stop(), softAlert }
}
