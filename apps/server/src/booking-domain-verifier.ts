import type { BookingDomains, Database, Db } from '@hourmere/db'
import { type AuditAction, writeAuditEvent } from '@hourmere/db/audit'
import {
  advanceBookingDomain,
  BookingDomainConflict,
  lockBookingDomain,
} from '@hourmere/db/booking-domains'
import { EntitlementUnavailable, entitlements } from '@hourmere/db/entitlements'
import { defineJob } from '@hourmere/jobs'
import { type BookingDomainNoticeQueue, notifyBookingDomainOwner } from '@hourmere/notifications'
import { type Selectable, sql, type Transaction } from 'kysely'
import { z } from 'zod'
import {
  type BookingDomainDnsConfig,
  bookingDomainResolver,
  checkBookingDomainDns,
  isBookingDomainDnsConfigured,
} from './booking-domain-dns.ts'

export const BOOKING_DOMAIN_VERIFIER = 'booking-domain-verifier-v1'
const batchSize = 20
type Claim = Selectable<BookingDomains>
type Result = Awaited<ReturnType<typeof checkBookingDomainDns>>
type Trx = Transaction<Database>

export interface BookingDomainVerifier {
  db: Db
  dns: BookingDomainDnsConfig
  deployment: 'cloud' | 'self-hosted'
  queue: BookingDomainNoticeQueue
}

// The instance switch and canonical target belong to management. A build
// without them must not install a schedule, including on a worker-only node.
export function configuredBookingDomainDns(
  config: {
    PUBLIC_URL: string
    CUSTOM_DOMAINS_ENABLED?: boolean
    CUSTOM_DOMAINS_TARGET?: string
    CUSTOM_DOMAINS_HELD_NAMES?: readonly string[]
    CUSTOM_DOMAINS_RESERVED_ZONES?: readonly string[]
    SMTP_URL?: string
    MAIL_FROM?: string
    CALENDAR_REPLY_DOMAIN?: string
  },
  env: NodeJS.ProcessEnv,
): BookingDomainDnsConfig | undefined {
  if (config.CUSTOM_DOMAINS_ENABLED !== true || !config.CUSTOM_DOMAINS_TARGET) return
  const list = (input: string | undefined) =>
    input?.trim() ? input.split(',').map((ip) => ip.trim()) : []
  const servers = list(env.CUSTOM_DOMAINS_RESOLVERS)
  const ingress = list(env.CUSTOM_DOMAINS_INGRESS_IPS)
  if (!servers.length && !ingress.length) return
  const [first, second] = servers
  if (servers.length !== 2 || !first || !second)
    throw new Error('Expected two CUSTOM_DOMAINS_RESOLVERS')
  const reservedZones = new Set(config.CUSTOM_DOMAINS_RESERVED_ZONES)
  if (config.CALENDAR_REPLY_DOMAIN) reservedZones.add(config.CALENDAR_REPLY_DOMAIN)
  if (config.SMTP_URL) reservedZones.add(new URL(config.SMTP_URL).hostname.toLowerCase())
  for (const match of config.MAIL_FROM?.matchAll(/@[a-z0-9.-]+/gi) ?? [])
    reservedZones.add(match[0].slice(1).toLowerCase())
  const dns: BookingDomainDnsConfig = {
    instance: config.PUBLIC_URL,
    target: config.CUSTOM_DOMAINS_TARGET,
    reservedZones: [...reservedZones],
    heldNames: config.CUSTOM_DOMAINS_HELD_NAMES ?? [],
    ingress,
    resolvers: [bookingDomainResolver(first), bookingDomainResolver(second)],
  }
  if (!isBookingDomainDnsConfigured(dns))
    throw new Error('Invalid booking domain DNS configuration')
  return dns
}

async function allowed(db: Db, deployment: BookingDomainVerifier['deployment'], id: string) {
  if (deployment === 'self-hosted') return true
  try {
    const grant = await entitlements(db, id, { readOnly: true })
    return (grant?.plan === 'pro' || grant?.plan === 'team') && grant.features['domain.custom']
  } catch (error) {
    if (error instanceof EntitlementUnavailable) return false
    throw error
  }
}

function expiry(claim: Claim, now: Date) {
  if (claim.suspended_at && now.getTime() - claim.suspended_at.getTime() >= 168 * 3600_000)
    return { type: 'retire', action: 'booking_domain.retired' } as const
  if (claim.challenge_expires_at && claim.challenge_expires_at <= now)
    return { type: 'release', action: 'booking_domain.challenge_expired' } as const
  if (claim.proof_expires_at && claim.proof_expires_at <= now)
    return { type: 'suspend', action: 'booking_domain.lease_expired' } as const
  if (claim.tls_not_after && claim.tls_not_after <= now)
    return { type: 'suspend', action: 'booking_domain.tls_expired' } as const
  if (claim.staged_expires_at && claim.staged_expires_at <= now)
    return { type: 'expire_stage', action: 'booking_domain.rotation_expired' } as const
}

// The last scheduled interval stores the retry tier across process restarts.
// Use the scheduled gap, never worker lag or the clock on this machine.
function delaySeconds(claim: Claim, result: Result) {
  const previous =
    claim.last_checked_at && claim.last_check_outcome !== 'positive'
      ? (claim.next_check_at.getTime() - claim.last_checked_at.getTime()) / 60_000
      : 0
  const minutes =
    result === 'verify' || result === 'promote' ? 360 : previous >= 12 ? 60 : previous >= 4 ? 15 : 5
  return Math.round(minutes * 60 * (0.9 + Math.random() * 0.2))
}

async function audit(trx: Trx, claim: Claim, action: AuditAction, generation = claim.generation) {
  await writeAuditEvent(trx, {
    organizationId: claim.organization_id,
    actor: { type: 'system', id: BOOKING_DOMAIN_VERIFIER },
    credential: { type: 'none' },
    action,
    targetType: 'booking_domain_generation',
    targetId: `${claim.id}:${generation}`,
  })
}

// A retiring name can lose its redirect but cannot renew either deadline,
// promote a staged proof or return to serving. A definitive negative burns
// the digest, so publishing the old TXT later cannot restart redirects.
async function recheckRetirement(trx: Trx, claim: Claim, result: Result) {
  const now = sql<Date>`statement_timestamp()`
  const stop = result === 'failed' || result === 'promote'
  const delay = delaySeconds(claim, result)
  await trx
    .updateTable('booking_domains')
    .where('id', '=', claim.id)
    .set({
      revision: claim.revision + 1,
      last_checked_at: now,
      last_check_outcome: stop ? 'failed' : result === 'verify' ? 'positive' : 'unknown',
      next_check_at: stop
        ? sql<Date>`quarantine_until`
        : sql<Date>`least(${now} + ${delay} * interval '1 second', proof_expires_at,
        tls_not_after, retired_at + interval '24 hours')`,
      ...(stop && {
        challenge_digest: null,
        proof_expires_at: null,
        generation_expires_at: null,
        tls_checked_at: null,
        tls_not_after: null,
      }),
    })
    .execute()
  if (stop) await audit(trx, claim, 'booking_domain.dns_removed')
}

async function check(deps: BookingDomainVerifier, snapshot: Claim, signal: AbortSignal) {
  const { db, dns, queue, deployment } = deps
  const { id, revision, generation, organization_id: organizationId } = snapshot
  if (!organizationId) return
  const expected = { id, revision, generation, organizationId }
  const { started } = await db
    .selectNoFrom(sql<Date>`clock_timestamp()`.as('started'))
    .executeTakeFirstOrThrow()
  const retiring = snapshot.state === 'retiring'
  const observation =
    !expiry(snapshot, started) && (retiring || (await allowed(db, deployment, organizationId)))
      ? await checkBookingDomainDns(snapshot, dns)
      : 'unknown'

  await db.transaction().execute(async (trx) => {
    await sql`SET LOCAL lock_timeout = '2s'; SET LOCAL transaction_timeout = '10s'`.execute(trx)
    const claim = await lockBookingDomain(trx, expected)
    // A confirmed removal must still stop service if policy changes during DNS.
    const granted =
      retiring || observation === 'failed' || (await allowed(trx, deployment, organizationId))
    const { now } = await trx
      .selectNoFrom(sql<Date>`clock_timestamp()`.as('now'))
      .executeTakeFirstOrThrow()
    signal.throwIfAborted()
    const expired = expiry(claim, now)
    const fresh = now >= started && now.getTime() - started.getTime() <= 15_000
    if (retiring) {
      if (!expired && claim.retired_at && now.getTime() - claim.retired_at.getTime() < 86_400_000)
        await recheckRetirement(trx, claim, fresh ? observation : 'unknown')
      return
    }
    if (expired) {
      const changed = await advanceBookingDomain(trx, expected, { type: expired.type })
      await audit(
        trx,
        changed,
        expired.action,
        expired.type === 'expire_stage' ? (claim.staged_generation ?? generation) : generation,
      )
      if (expired.type === 'suspend')
        await notifyBookingDomainOwner(trx, changed, 'suspended', queue)
      return
    }

    // A paused process cannot publish old evidence, even if no newer revision won.
    let result: Result = granted && fresh ? observation : 'unknown'
    if (claim.state === 'pending' && result === 'verify') {
      // A held name (including a detached quarantine) stays exclusive after DNS
      // removal. The unique index also fences a concurrent winner after this read.
      const held = await trx
        .selectFrom('booking_domains')
        .select('id')
        .where('name', '=', claim.name)
        .where('state', '!=', 'pending')
        .executeTakeFirst()
      if (held) result = 'failed'
    }
    const changed = await advanceBookingDomain(trx, expected, {
      type: result,
      delaySeconds: delaySeconds(claim, result),
    })
    if (changed.state === 'suspended' && claim.state !== 'suspended') {
      await audit(trx, changed, 'booking_domain.dns_removed')
      await notifyBookingDomainOwner(trx, changed, 'suspended', queue)
    } else if (result === 'promote') {
      await audit(trx, changed, 'booking_domain.promoted')
    } else if (claim.state === 'pending' && changed.state === 'verified') {
      await audit(trx, changed, 'booking_domain.verified')
    } else if (changed.generation_expires_at && changed.last_checked_at && claim.last_checked_at) {
      const warning = changed.generation_expires_at.getTime() - 30 * 86_400_000
      if (claim.last_checked_at.getTime() < warning && changed.last_checked_at.getTime() >= warning)
        await notifyBookingDomainOwner(trx, changed, 'expiring', queue)
    }
  })
}

export function bookingDomainVerifierJob(deps?: BookingDomainVerifier) {
  return defineJob({
    name: BOOKING_DOMAIN_VERIFIER,
    payload: z.strictObject({}),
    policy: 'exclusive',
    ...(deps && { schedule: { cron: '* * * * *', payload: {} } }),
    handler: async (_, { signal }) => {
      if (!deps || signal.aborted) return
      try {
        const due = await deps.db
          .selectFrom('booking_domains')
          .selectAll()
          .where(sql<boolean>`organization_id is not null and not exists (
            select from deletion_barriers where scope = 'organization'
              and subject_id = booking_domains.organization_id::text)`)
          .$if(!!deps.dns.heldNames?.length, (query) =>
            query.where('name', 'not in', deps.dns.heldNames ?? []),
          )
          .where(sql<boolean>`
            (state = 'suspended' and suspended_at <= statement_timestamp() - interval '168 hours')
            or (next_check_at <= statement_timestamp() and (
              state in ('pending','verified','active')
              or (state = 'suspended' and staged_generation is not null)
              or (state = 'retiring' and tls_not_after > statement_timestamp()
                and proof_expires_at > statement_timestamp()
                and retired_at > statement_timestamp() - interval '24 hours')
            ))`)
          .orderBy('next_check_at')
          .orderBy('id')
          .limit(batchSize)
          .execute()
        // No durable "running" marker. A crash leaves the row due and a late
        // completion must still match the exact revision. Isolate per-row faults.
        let failed = false
        for (const claim of due) {
          if (signal.aborted) return
          try {
            await check(deps, claim, signal)
          } catch (error) {
            if (signal.aborted) return
            if (!(error instanceof BookingDomainConflict)) failed = true
          }
        }
        if (failed) throw new Error()
      } catch {
        // pg-boss logs and persists handler errors. Omit DNS and database details.
        throw new Error('Booking domain verification could not complete')
      }
    },
  })
}
