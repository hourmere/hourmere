import { setTimeout as delay } from 'node:timers/promises'
import type { Db } from '@hourmere/db'
import { writeAuditEvent } from '@hourmere/db/audit'
import {
  acquireBookingDomainIssuance,
  advanceBookingDomain,
  BookingDomainConflict,
  closeBookingDomainIssuance,
} from '@hourmere/db/booking-domains'
import { sql } from 'kysely'
import { TLS_MISS_MS, type TlsSettings, tlsBinding } from './booking-domain-tls-policy.ts'
import { probeBookingDomainTls } from './booking-domain-tls-probe.ts'

type Lane = 'verified' | 'active'

// Include the last observed expiry even when a new probe failed. No names,
// organization IDs or certificate material in operational alerts.
export async function checkTlsExpiry(db: Db) {
  const { rows } = await sql<{ urgent: number; warning: number }>`
    select count(*) filter (where tls_not_after <= statement_timestamp() + interval '7 days')::int as urgent,
           count(*) filter (where tls_not_after > statement_timestamp() + interval '7 days')::int as warning
    from booking_domains where state = 'active'
      and tls_not_after <= statement_timestamp() + interval '14 days'
  `.execute(db)
  const counts = rows[0]
  if (counts?.urgent)
    console.error(
      `ERROR booking-domain-tls: ${counts.urgent} certificates within 7 days of expiry or expired`,
    )
  if (counts?.warning)
    console.warn(`WARN booking-domain-tls: ${counts.warning} certificates within 14 days of expiry`)
}

async function lockOwner(db: Db, organizationId: string) {
  await db
    .selectFrom('auth.organization')
    .select('id')
    .where('id', '=', organizationId)
    .forUpdate()
    .executeTakeFirstOrThrow()
}

// Verified claims are the durable queue. Do not borrow next_check_at from
// DNS, or move the proof deadline when a handshake fails. A rotating cursor
// lets other names progress past an exhausted budget or an ineligible owner.
export function createTlsQueue(
  db: Db,
  settings: TlsSettings,
  invalidate: (name: string) => void,
  probe = probeBookingDomainTls,
) {
  const cursor: Partial<Record<Lane, string>> = {}

  async function reserve(lane: Lane) {
    const after = cursor[lane]
    const candidate = await db
      .selectFrom('booking_domains as d')
      .select(['d.id', 'd.name', 'd.organization_id'])
      .where('d.state', '=', lane)
      .where('d.last_check_outcome', '=', 'positive')
      .where('d.proof_expires_at', '>', sql<Date>`statement_timestamp()`)
      .$if(lane === 'active', (q) =>
        q
          .where('d.tls_not_after', '>', sql<Date>`statement_timestamp()`)
          .where('d.tls_checked_at', '<=', sql<Date>`statement_timestamp() - interval '23 hours'`),
      )
      .$if(!!after, (q) => q.where('d.id', '>', after as string))
      .orderBy('d.id')
      .limit(1)
      .executeTakeFirst()
    cursor[lane] = candidate?.id
    const organizationId = candidate?.organization_id
    if (!organizationId) return null
    // We have observed a committed verification. Let any pre-verification
    // misses on other replicas age out before spending an initial attempt.
    if (lane === 'verified') await delay(TLS_MISS_MS + 1)
    return db.transaction().execute(async (trx) => {
      await lockOwner(trx, organizationId)
      const binding = await tlsBinding(trx, settings, candidate.name)
      if (!binding || binding.id !== candidate.id || binding.state !== lane || binding.issuing)
        return null
      if (lane === 'active') {
        // A different replica may already have refreshed this certificate.
        const due = await trx
          .selectFrom('booking_domains')
          .select('id')
          .where('id', '=', binding.id)
          .where('tls_checked_at', '<=', sql<Date>`statement_timestamp() - interval '23 hours'`)
          .executeTakeFirst()
        if (!due) return null
      }
      // Stable jitter per generation, shared across restarts and replicas.
      const retrySeconds = 300 + (Number.parseInt(binding.generation.slice(0, 4), 16) % 61)
      const recent = await trx
        .selectFrom('audit_events')
        .select('id')
        .where('organization_id', '=', organizationId)
        .where('action', '=', 'booking_domain.tls_failed')
        .where('target_id', '=', `${binding.id}:${binding.generation}`)
        .where(
          'occurred_at',
          '>',
          sql<Date>`statement_timestamp() - ${retrySeconds} * interval '1 second'`,
        )
        .executeTakeFirst()
      if (recent) return null
      const lease = await acquireBookingDomainIssuance(trx, binding, {
        secret: settings.config.BETTER_AUTH_SECRET,
        account: 'primary',
        registrableDomain: binding.domain,
      })
      return lease && { binding, token: lease.token }
    })
  }

  return async (lane: Lane) => {
    try {
      const attempt = await reserve(lane)
      if (!attempt) return
      const { binding, token } = attempt
      invalidate(binding.name)
      // No transaction or database connection is held across the network.
      const notAfter = await probe(settings.peer, binding.name).catch(() => null)
      await db.transaction().execute(async (trx) => {
        await lockOwner(trx, binding.organizationId)
        const current = await tlsBinding(trx, settings, binding.name)
        if (!current || current.policyRevision !== binding.policyRevision) {
          await closeBookingDomainIssuance(trx, binding, token)
          return
        }
        // The storage helpers fence ID, owner, generation, revision, token
        // and deadlines again under the claim lock, including on failure.
        if (notAfter) {
          await advanceBookingDomain(trx, binding, { type: 'activate', notAfter, token })
        } else {
          await closeBookingDomainIssuance(trx, binding, token)
        }
        await writeAuditEvent(trx, {
          organizationId: binding.organizationId,
          actor: { type: 'system', id: 'booking-domain-tls' },
          credential: { type: 'none' },
          action: !notAfter
            ? 'booking_domain.tls_failed'
            : lane === 'verified'
              ? 'booking_domain.activated'
              : 'booking_domain.tls_checked',
          targetType: 'booking_domain_generation',
          targetId: `${binding.id}:${binding.generation}`,
        })
      })
    } catch (error) {
      // A new version or a lost window supersedes the observation.
      if (!(error instanceof BookingDomainConflict)) throw error
    }
  }
}
