import { sql, type Transaction } from 'kysely'
import type { PurgeTarget } from './deletion-erasure.ts'
import type { Database, Db } from './index.ts'
import { lockMailRecipient, mailFeedbackRecipientHash } from './mail-feedback.ts'

type Tx = Transaction<Database>

// Revocation destroys the credential bindings immediately. Keep only the
// opaque journal join keys as internal purge work until that subject is gone.
export async function pinDeletionCredentials(
  trx: Tx,
  scope: 'account' | 'organization',
  id: string,
) {
  const keys =
    scope === 'account'
      ? sql`SELECT id FROM auth.apikey WHERE lower("referenceId")=${id}
        UNION SELECT id FROM auth.session WHERE "userId"=${id}
        UNION SELECT id FROM auth."oauthConsent" WHERE "userId"=${id}
        UNION SELECT id FROM mcp_oauth_grants WHERE user_id=${id}`
      : sql`SELECT id FROM auth.apikey WHERE auth.scim_api_key_organization_id(metadata)=${id}
        UNION SELECT id FROM auth."oauthConsent" WHERE "referenceId" IN (
          SELECT id::text FROM mcp_oauth_grants WHERE organization_id=${id})
        UNION SELECT id FROM mcp_oauth_grants WHERE organization_id=${id}`
  await sql`INSERT INTO deletion_work(generation,kind,target_id,completed_at)
    SELECT r.generation,'audit_identifier',credential.id::text,r.requested_at
      FROM deletion_requests r CROSS JOIN (${keys}) credential
      WHERE r.state='pending' AND r.scope=${scope} AND r.subject_id=${id}
      ON CONFLICT DO NOTHING`.execute(trx)
}

async function redactSuppression(trx: Tx, email: string, secret: string) {
  if (!secret) throw new Error('Suppression key unavailable')
  const digest = mailFeedbackRecipientHash(email, secret)
  await lockMailRecipient(trx, digest.toString('hex'))
  const moved = await sql`
    WITH removed AS (
      DELETE FROM mail_suppressions WHERE recipient=${email.trim().toLowerCase()} RETURNING reason
    )
    INSERT INTO erased_mail_suppressions (recipient_hash, reason)
      SELECT ${digest}, reason FROM removed
    ON CONFLICT (recipient_hash) DO UPDATE SET reason =
      CASE WHEN erased_mail_suppressions.reason='mail_complaint' OR excluded.reason='mail_soft_bounce'
        THEN erased_mail_suppressions.reason ELSE excluded.reason END
    RETURNING 1`.execute(trx)
  return moved.rows.length
}

// Settlement has a hard ceiling anchored to the original deletion clock.
// Neither a replay nor a stalled worker can extend it.
function settlementExpiry(target: PurgeTarget) {
  return sql`(SELECT purge_before + interval '4320 hours' FROM deletion_requests
    WHERE generation=${target.generation})`
}

// A signed mismatch is evidence of an unresolved payment, never authority
// to refund. Retire provider metadata on the receipt and keep its replay key.
async function isolateFindings(trx: Tx, target: PurgeTarget, after: string | null, limit: number) {
  const { rows } = await sql<{ id: string }>`
    WITH page AS (
      SELECT e.event_id AS id,e.payment_reference FROM payment_stripe_events e
      WHERE e.finding IS NOT NULL AND (${after}::text IS NULL OR e.event_id>${after})
        AND EXISTS (
          SELECT FROM bookings b LEFT JOIN payment_checkout_attempts a ON a.booking_id=b.id
          WHERE b.organization_id=${target.organizationId}
            AND (b.payment_reference=e.payment_reference OR
              (a.session_id=e.session_id AND a.account_id=e.account_id AND a.mode=e.mode)))
      ORDER BY e.event_id LIMIT ${limit} FOR UPDATE
    ), saved AS (
      INSERT INTO payment_settlement_exceptions (payment_reference,retention_expires_at)
      SELECT payment_reference,${settlementExpiry(target)} FROM page ON CONFLICT DO NOTHING
    ), scrubbed AS (
      UPDATE payment_stripe_events e SET finding=NULL,account_id=NULL,mode=NULL,session_id=NULL,payment_reference=NULL
      FROM page WHERE e.event_id=page.id RETURNING page.id
    ) SELECT id FROM scrubbed ORDER BY id`.execute(trx)
  return rows
}

async function isolateExceptions(
  trx: Tx,
  target: PurgeTarget,
  after: string | null,
  limit: number,
) {
  const { rows } = await sql<{ id: string }>`
    WITH page AS (
      SELECT b.id, b.payment_reference FROM bookings b
      WHERE b.organization_id=${target.organizationId} AND b.payment_reference IS NOT NULL
        AND (${after}::uuid IS NULL OR b.id>${after}::uuid)
        AND (b.payment_refund_required OR b.status='cancelled' OR EXISTS (
          SELECT FROM deletion_work w WHERE w.generation=${target.generation}
            AND w.kind='payment_reconciliation' AND w.target_id=b.id::text))
        AND NOT EXISTS (SELECT FROM deletion_work w WHERE w.generation=${target.generation}
          AND w.kind='checkout_processed' AND w.target_id=b.id::text)
        AND NOT EXISTS (SELECT FROM payment_checkout_attempts a
          WHERE a.booking_id=b.id OR a.detached_payment_reference=b.payment_reference)
        AND NOT EXISTS (SELECT FROM payment_settlement_exceptions x
          WHERE x.payment_reference=b.payment_reference)
      ORDER BY b.id LIMIT ${limit} FOR UPDATE
    ), saved AS (
      INSERT INTO payment_settlement_exceptions (payment_reference, retention_expires_at)
      SELECT payment_reference, ${settlementExpiry(target)} FROM page
      ON CONFLICT DO NOTHING
    ) SELECT id FROM page ORDER BY id`.execute(trx)
  return rows
}

async function removeAttempts(trx: Tx, ids: string[]) {
  if (!ids.length) return
  await trx.deleteFrom('payment_refund_obligations').where('attempt_id', 'in', ids).execute()
  await trx.deleteFrom('payment_checkout_attempts').where('id', 'in', ids).execute()
}

async function detachAttempts(trx: Tx, target: PurgeTarget, after: string | null, limit: number) {
  // Lock holds before attempts, as signed observations do. Keep unverified
  // checkout submissions separate from verified refund obligations.
  const { rows } = await sql<{ id: string; uncertain: boolean; accounting: boolean }>`
    SELECT a.id, coalesce(a.retention_basis='accounting' AND a.retention_expires_at > clock_timestamp(),false) AS accounting,
      CASE WHEN r.id IS NOT NULL THEN r.state <> 'succeeded'
        ELSE b.payment_refund_required
          OR (a.started_at IS NOT NULL AND b.payment_reference IS NULL)
          OR (b.payment_reference IS NOT NULL AND coalesce(current.status,b.status)='cancelled')
          OR EXISTS (SELECT FROM deletion_work w WHERE w.generation=${target.generation}
            AND w.kind='payment_reconciliation' AND w.target_id IN (b.id::text, current.id::text))
      END AS uncertain
    FROM bookings b JOIN payment_checkout_attempts a ON a.booking_id=b.id
    LEFT JOIN bookings current ON current.id=a.current_booking_id
    LEFT JOIN payment_refund_obligations r ON r.attempt_id=a.id
    WHERE b.organization_id=${target.organizationId} AND (${after}::uuid IS NULL OR a.id>${after}::uuid)
    ORDER BY a.id LIMIT ${limit} FOR UPDATE OF b,a`.execute(trx)
  if (!rows.length) return rows
  // A replay can rewind past this batch while the booking still exists.
  // Remember that it had a Checkout binding even after a resolved refund
  // and its attempt have disappeared. Purge work goes after bookings.
  await sql`INSERT INTO deletion_work(generation,kind,target_id,completed_at)
    SELECT ${target.generation},'checkout_processed',booking_id::text,clock_timestamp()
      FROM payment_checkout_attempts WHERE id=ANY(${rows.map((r) => r.id)}::uuid[])
      ON CONFLICT DO NOTHING`.execute(trx)
  const keep = rows.filter((r) => r.uncertain || r.accounting).map((r) => r.id)
  if (keep.length) {
    // Keep the existing queue entry, lease and provider idempotency key. Do
    // not copy booking identifiers, messages, free text or contact data.
    await sql`UPDATE payment_refund_obligations SET last_error=NULL
      WHERE attempt_id=ANY(${keep}::uuid[]) AND last_error IS NOT NULL`.execute(trx)
    await sql`UPDATE payment_checkout_attempts a SET
      booking_id=NULL, current_booking_id=NULL, detached_payment_reference=b.payment_reference,
      retention_basis=CASE WHEN a.retention_expires_at>clock_timestamp() THEN 'accounting' ELSE 'settlement' END,
      retention_expires_at=CASE WHEN a.retention_expires_at>clock_timestamp() THEN a.retention_expires_at
        ELSE ${settlementExpiry(target)} END
      FROM bookings b WHERE a.booking_id=b.id AND a.id=ANY(${keep}::uuid[])`.execute(trx)
  }
  await removeAttempts(
    trx,
    rows.filter((r) => !r.uncertain && !r.accounting).map((r) => r.id),
  )
  return rows
}

async function eraseAudit(trx: Tx, target: PurgeTarget, after: string | null, limit: number) {
  const { rows } = await sql<{ id: string }>`
    WITH identities AS MATERIALIZED (SELECT audit_erasure_keys(${target.userId}::uuid,${target.organizationId}::uuid) AS keys),
    page AS (
      SELECT id FROM audit_events e WHERE e.id>coalesce(${after}::bigint,0)
        AND audit_erasure_key_match(e,${target.organizationId}::uuid,(SELECT keys FROM identities))
        ORDER BY e.id LIMIT ${limit} FOR UPDATE
    ), erased AS (
      UPDATE audit_events e SET
        organization_id=nullif(organization_id,${target.organizationId}::uuid),
        erased_action=coalesce(erased_action,action),
        action=CASE WHEN details='{}' THEN action ELSE 'deletion.erased' END,
        actor_type='anonymous',actor_id=NULL,credential_type='none',credential_id=NULL,
        credential_scope=NULL,oauth_client_id=NULL,oauth_grant_id=NULL,request_id=NULL,
        target_type='erased',target_id='erased',details='{}'
      FROM page WHERE page.id=e.id RETURNING e.id
    ) SELECT id FROM erased ORDER BY id`.execute(trx)
  return rows
}

export async function retainDeletionBatch(
  trx: Tx,
  target: PurgeTarget,
  cursor: string | null,
  limit: number,
  secret: string,
) {
  const phase = cursor ? cursor.slice(0, cursor.indexOf(':')) : 'findings'
  const after = cursor ? cursor.slice(cursor.indexOf(':') + 1) : null
  const page = (prefix: string, rows: { id: string }[], unresolved = 0) => ({
    cursor: `${prefix}:${rows.at(-1)?.id}`,
    count: rows.length,
    unresolved,
    done: false,
  })
  if (phase === 'findings') {
    const rows = await isolateFindings(trx, target, after, limit)
    if (rows.length) return page('findings', rows, rows.length)
  }
  if (phase === 'findings' || phase === 'exceptions') {
    const rows = await isolateExceptions(trx, target, phase === 'exceptions' ? after : null, limit)
    if (rows.length) return page('exceptions', rows, rows.length)
  }
  if (phase !== 'audit') {
    const rows = await detachAttempts(trx, target, phase === 'checkout' ? after : null, limit)
    if (rows.length) return page('checkout', rows, rows.filter((row) => row.uncertain).length)
  }
  const rows = await eraseAudit(trx, target, phase === 'audit' ? after : null, limit)
  if (rows.length) return page('audit', rows)
  const count = target.email ? await redactSuppression(trx, target.email, secret) : 0
  return { count, cursor: null, unresolved: 0, done: true }
}

export async function hasRetentionResidue(trx: Tx, target: PurgeTarget) {
  const result = await sql`
    WITH identities AS MATERIALIZED (SELECT audit_erasure_keys(${target.userId}::uuid,${target.organizationId}::uuid) AS keys)
    SELECT 1 WHERE EXISTS (
      SELECT FROM audit_events e WHERE audit_erasure_key_match(e,${target.organizationId}::uuid,(SELECT keys FROM identities))
    ) OR EXISTS (
      SELECT FROM mail_suppressions WHERE recipient=${target.email?.trim().toLowerCase() ?? null}
    ) OR EXISTS (
      SELECT FROM payment_checkout_attempts a JOIN bookings b ON b.id IN (a.booking_id,a.current_booking_id)
      WHERE b.organization_id=${target.organizationId}
    )`.execute(trx)
  return result.rows.length > 0
}

export async function expireRetention(db: Db) {
  return db.transaction().execute(async (trx) => {
    const { rows } = await sql<{ id: string }>`
      SELECT a.id FROM payment_checkout_attempts a WHERE a.booking_id IS NULL AND (
        a.retention_expires_at <= clock_timestamp() OR (a.retention_basis='settlement' AND EXISTS (
          SELECT FROM payment_refund_obligations r WHERE r.attempt_id=a.id AND r.state='succeeded')))
      ORDER BY a.retention_expires_at,a.id LIMIT 250 FOR UPDATE SKIP LOCKED`.execute(trx)
    await removeAttempts(
      trx,
      rows.map((row) => row.id),
    )
    const exceptions =
      await sql`DELETE FROM payment_settlement_exceptions WHERE payment_reference IN (
      SELECT payment_reference FROM payment_settlement_exceptions WHERE retention_expires_at<=clock_timestamp()
      ORDER BY retention_expires_at,payment_reference LIMIT 250 FOR UPDATE SKIP LOCKED) RETURNING 1`.execute(
        trx,
      )
    return rows.length + exceptions.rows.length
  })
}
