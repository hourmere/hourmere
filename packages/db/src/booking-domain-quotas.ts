import { createHmac } from 'node:crypto'
import { isIP, SocketAddress } from 'node:net'
import { sql, type Transaction } from 'kysely'
import type { Db } from './index.ts'
import type { DB } from './tables.ts'

type Request =
  | { type: 'challenge'; organizationId: string }
  | { type: 'manual'; claimId: string; sourceIp: string }
  | { type: 'issuance'; account: string; registrableDomain: string; name: string }

// The caller resolves the trusted source. Collapse IPv6 spelling variants,
// including mapped IPv4, before hashing. An absent address cannot buy a check.
function ipSubject(address: string) {
  const family = isIP(address)
  if (!family) throw new Error('Missing booking domain check address')
  if (family === 4) return address
  return new SocketAddress({ address, family: 'ipv6' }).address.replace(/^::ffff:/, '')
}

type Budget = [scope: string, subject: string, limit: number, duration: string]
function budgets(input: Request): Budget[] {
  switch (input.type) {
    case 'challenge':
      return [['challenge', input.organizationId.toLowerCase(), 5, '24 hours']]
    case 'manual':
      return [
        ['manual', input.claimId.toLowerCase(), 1, '1 minute'],
        ['ip', ipSubject(input.sourceIp), 20, '1 hour'],
      ]
    case 'issuance':
      return [
        ['account', input.account, 100, '3 hours'],
        ['domain', input.registrableDomain, 20, '168 hours'],
        ['name', input.name, 2, '1 hour'],
      ]
  }
}

/** Charge all applicable windows or none. Supply canonical names from the
 * claim and public suffix check, and the same secret and ACME account across
 * replicas. Only initial issuance uses these budgets, never cached loads. */
export async function consumeBookingDomainQuota(
  trx: Transaction<DB>,
  secret: string,
  input: Request,
): Promise<boolean> {
  if (!secret) throw new Error('Missing booking domain quota key')
  const key = createHmac('sha256', secret).update('hourmere/booking-domain-quotas/v1').digest()
  const targets = budgets(input).map(([scope, subject, limit, duration]) => {
    if (!subject) throw new Error('Missing booking domain quota subject')
    const hash = createHmac('sha256', key).update(`${scope}\0${subject}`).digest()
    return sql`(${scope}, ${hash}::bytea, ${limit}::integer, ${duration}::interval)`
  })

  // Conflicting inserts serialize on the primary key, even on first use.
  // Lock in a stable order and roll back other counters on a partial denial
  // so the caller can commit an audit event without spending those budgets.
  await sql`SAVEPOINT booking_domain_quota`.execute(trx)
  const { rows } = await sql`
    WITH targets(scope, subject_hash, cap, duration) AS (VALUES ${sql.join(targets)})
    INSERT INTO booking_domain_quotas AS q (scope, subject_hash, starts_at, expires_at, used)
    SELECT scope, subject_hash, statement_timestamp(), statement_timestamp() + duration, 1
    FROM targets ORDER BY scope
    ON CONFLICT (scope, subject_hash) DO UPDATE SET
      starts_at = CASE WHEN q.expires_at <= excluded.starts_at THEN excluded.starts_at ELSE q.starts_at END,
      expires_at = CASE WHEN q.expires_at <= excluded.starts_at THEN excluded.expires_at ELSE q.expires_at END,
      used = CASE WHEN q.expires_at <= excluded.starts_at THEN 1 ELSE q.used + 1 END
    WHERE q.expires_at <= excluded.starts_at
       OR q.used < (SELECT cap FROM targets WHERE scope = excluded.scope)
    RETURNING 1
  `.execute(trx)
  const allowed = rows.length === targets.length
  if (!allowed) await sql`ROLLBACK TO SAVEPOINT booking_domain_quota`.execute(trx)
  await sql`RELEASE SAVEPOINT booking_domain_quota`.execute(trx)
  return allowed
}

export async function purgeExpiredBookingDomainQuotas(db: Db) {
  const result = await sql`
    WITH expired AS (
      SELECT scope, subject_hash FROM booking_domain_quotas
      WHERE expires_at <= statement_timestamp()
      ORDER BY expires_at LIMIT 1000 FOR UPDATE SKIP LOCKED
    )
    DELETE FROM booking_domain_quotas q USING expired e
    WHERE (q.scope, q.subject_hash) = (e.scope, e.subject_hash)
  `.execute(db)
  return Number(result.numAffectedRows ?? 0)
}
