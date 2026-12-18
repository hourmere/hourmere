import { resolveEntitlements } from '@hourmere/core/entitlements'
import type { Db } from '@hourmere/db'
import { isPrivateTargetAddress, isPublicHttpsUrl } from '@hourmere/outbound'
import { sql } from 'kysely'
import { parse } from 'tldts'
import type { Config } from './config.ts'
import { instanceEntitlementContext } from './entitlement-context.ts'

/** Canonical ASCII only. Never let a URL parser repair malformed SNI. */
export function tlsRegistrableDomain(name: string): string | null {
  if (
    name.length + '_hourmere-booking.'.length > 253 ||
    !/^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.){2,}[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/.test(name) ||
    /(^|\.)xn--/.test(name)
  )
    return null
  const parsed = parse(name, { allowPrivateDomains: true })
  if (
    !parsed.domain ||
    !parsed.subdomain ||
    !(parsed.isIcann || parsed.isPrivate) ||
    !isPublicHttpsUrl(new URL(`https://${name}`))
  )
    return null
  return parsed.domain
}

export function bookingTlsSettings(config: Config, env: NodeJS.ProcessEnv) {
  if (config.HOURMERE_ROLE === 'worker' || env.CUSTOM_DOMAINS_ENABLED !== 'true') return null
  const bind = env.CUSTOM_DOMAINS_ASK_ADDRESS
  const peer = env.CUSTOM_DOMAINS_PROXY_IP
  const port = Number(env.CUSTOM_DOMAINS_ASK_PORT || '9081')
  const main = new URL(config.PUBLIC_URL)
  const target = env.CUSTOM_DOMAINS_TARGET
  if (
    !isPublicHttpsUrl(main) ||
    !target ||
    !tlsRegistrableDomain(target) ||
    target === main.hostname ||
    !bind ||
    !isPrivateTargetAddress(bind) ||
    !peer ||
    !isPrivateTargetAddress(peer) ||
    !Number.isInteger(port) ||
    port < 1 ||
    port > 65535 ||
    port === config.PORT
  )
    throw new Error('Invalid custom domain TLS settings')
  const zones = new Set<string>()
  const mail = config.MAIL_FROM?.match(/@([^>\s]+)>?$/)?.[1]
  for (const host of [
    main.hostname,
    target,
    mail,
    ...(env.CUSTOM_DOMAINS_RESERVED_ZONES || '').split(','),
  ]) {
    if (!host) continue
    const zone = host.trim().toLowerCase().replace(/\.$/, '')
    if (!/^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/.test(zone))
      throw new Error('Invalid custom domain reserved zone')
    const domain = parse(zone, { allowPrivateDomains: true }).domain
    if (domain) zones.add(domain)
    zones.add(zone)
  }
  return { bind, peer, port, zones, config }
}

export type TlsSettings = NonNullable<ReturnType<typeof bookingTlsSettings>>

// One snapshot for proof, policy and the issuance window. The literal partial-index
// predicate also rules out an arbitrary number of competing pending challenges.
export async function tlsBinding(db: Db, settings: TlsSettings, name: string) {
  const domain = tlsRegistrableDomain(name)
  if (!domain) return null
  for (const zone of settings.zones) {
    if (name === zone || name.endsWith(`.${zone}`)) return null
  }
  const row = await db
    .selectFrom('booking_domains as d')
    .innerJoin('auth.organization as o', 'o.id', 'd.organization_id')
    .leftJoin('organization_entitlements as e', 'e.organization_id', 'o.id')
    .leftJoin('booking_domain_issuance as i', 'i.claim_id', 'd.id')
    .select([
      'd.id',
      'o.id as organizationId',
      'd.state',
      'd.generation',
      'd.revision',
      'e.plan',
      'e.overrides',
      'e.revision as policyRevision',
      sql<boolean>`d.state in ('verified', 'active') and d.last_check_outcome = 'positive'
        and d.proof_expires_at > statement_timestamp()
        and d.generation_expires_at > statement_timestamp()
        and (d.state <> 'active' or d.tls_not_after > statement_timestamp())
        and not exists (select from deletion_barriers where scope = 'organization'
          and subject_id = o.id::text)`.as('live'),
      sql<boolean>`i.generation = d.generation and i.revision = d.revision
        and i.expires_at > statement_timestamp()`.as('issuing'),
    ])
    .where('d.name', '=', name)
    .where(sql<boolean>`d.state <> 'pending'`)
    .executeTakeFirst()
  if (!row) return undefined
  if (!row.live) return null
  const { config } = settings
  if (config.HOURMERE_DEPLOYMENT === 'cloud') {
    if (row.policyRevision === null) return null
    // This switch is local to TLS. Keep general product discovery off until
    // management is installed. Personal status only affects team/identity keys.
    const context = instanceEntitlementContext(config, false, row.organizationId, false)
    context.features['domain.custom'] = true
    const effective = resolveEntitlements(context, {
      plan: row.plan,
      overrides: row.overrides,
      revision: row.policyRevision,
    })
    if (effective.status === 'unknown') throw new Error('Unknown TLS policy')
    if (!effective.features['domain.custom']) return null
  }
  return { ...row, domain, name }
}

export const TLS_MISS_MS = 200

export function createTlsAdmission(db: Db, settings: TlsSettings) {
  const misses = new Map<string, number>()
  return {
    invalidate(name: string) {
      misses.delete(name)
    },
    async ask(name: string): Promise<204 | 403 | 429 | 503> {
      const now = performance.now()
      if ((misses.get(name) ?? 0) > now) return 403
      try {
        const binding = await tlsBinding(db, settings, name)
        if (binding === undefined) {
          if (misses.size >= 1024) {
            const oldest = misses.keys().next().value
            if (oldest) misses.delete(oldest)
          }
          misses.set(name, now + TLS_MISS_MS)
        }
        if (!binding) return 403
        // Only the queue can buy an initial window. Cold loads of a still
        // valid active certificate must not depend on the initial budget.
        return binding.state === 'active' || binding.issuing ? 204 : 429
      } catch {
        return 503
      }
    },
  }
}
