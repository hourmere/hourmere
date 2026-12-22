import { sql } from 'kysely'
import type { Db } from './index.ts'

// Each pass takes at most one batch per table. Preserve parent evidence while
// a younger report or a late callback still needs it. Never expire blocks or
// booking-chain counts with an attempt, workflow or rolling window.
export async function purgeHostMailEvidence(db: Db) {
  await db.transaction().execute(async (tx) => {
    await sql`DELETE FROM host_mail_tokens WHERE token_hash IN (
      SELECT token_hash FROM host_mail_tokens
      WHERE issued_at <= statement_timestamp() - interval '720 hours'
      ORDER BY issued_at LIMIT 100 FOR UPDATE SKIP LOCKED)`.execute(tx)
    await sql`DELETE FROM host_mail_reports WHERE (scope_id,claim_id) IN (
      SELECT scope_id,claim_id FROM host_mail_reports
      WHERE reported_at < statement_timestamp() - interval '888 hours'
      ORDER BY reported_at LIMIT 100 FOR UPDATE SKIP LOCKED)`.execute(tx)
    await sql`DELETE FROM host_mail_feedback WHERE provider_event_id IN (
      SELECT provider_event_id FROM host_mail_feedback
      WHERE received_at < statement_timestamp() - interval '888 hours'
      ORDER BY received_at LIMIT 100 FOR UPDATE SKIP LOCKED)`.execute(tx)
    await sql`DELETE FROM host_mail_attempts WHERE id IN (
      SELECT id FROM host_mail_attempts a
      WHERE attempted_at < statement_timestamp() - interval '888 hours'
        AND NOT EXISTS (SELECT FROM host_mail_feedback f WHERE f.scope_id=a.scope_id AND f.attempt_id=a.id)
      ORDER BY attempted_at LIMIT 100 FOR UPDATE SKIP LOCKED)`.execute(tx)
    await sql`DELETE FROM host_mail_charges WHERE claim_id IN (
      SELECT claim_id FROM host_mail_charges c
      WHERE charged_at < statement_timestamp() - interval '888 hours'
        AND NOT EXISTS (SELECT FROM host_mail_tokens t WHERE (t.scope_id,t.claim_id)=(c.scope_id,c.claim_id))
        AND NOT EXISTS (SELECT FROM host_mail_reports r WHERE (r.scope_id,r.claim_id)=(c.scope_id,c.claim_id))
        AND NOT EXISTS (SELECT FROM host_mail_attempts a WHERE (a.scope_id,a.claim_id)=(c.scope_id,c.claim_id))
      ORDER BY charged_at LIMIT 100 FOR UPDATE SKIP LOCKED)`.execute(tx)
    await purgeHostMailJournal(tx)
  })
}

// Each minute the sender monitor also retires one bounded batch. Hourly
// cleanup alone cannot keep up with the additional heartbeat and feedback.
export async function purgeHostMailJournal(tx: Db) {
  await sql`DELETE FROM host_mail_journal WHERE id IN (
      SELECT id FROM host_mail_journal
      WHERE occurred_at < statement_timestamp() - interval '888 hours'
        AND (event NOT IN ('grant_loss','suspend','resume','pilot','threshold')
          OR occurred_at < statement_timestamp() - interval '4320 hours')
      ORDER BY occurred_at LIMIT 100 FOR UPDATE SKIP LOCKED)`.execute(tx)
}
