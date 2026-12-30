import { resolveEntitlements } from '@hourmere/core/entitlements'
import type { Db } from '@hourmere/db'
import { isPrivateTargetAddress } from '@hourmere/outbound'
import { sql } from 'kysely'
import { getDomain } from 'tldts'
import { bookingDomainName } from './booking-domain-name.ts'
import type { Config } from './config.ts'
import { customDomainPolicy } from './custom-domain-policy.ts'

export function tlsRegistrableDomain(name: string, zones: readonly string[] = []): string | null {
  if (bookingDomainName(name, zones) !== name) return null
  return getDomain(name, { allowPrivateDomains: true })
}

export function bookingTlsSettings(config: Config, env: NodeJS.ProcessEnv) {
  const policy = customDomainPolicy(config, false)
  if (config.HOURMERE_ROLE === 'worker' || !policy) return null
  const bind = env.CUSTOM_DOMAINS_ASK_ADDRESS
  const peer = env.CUSTOM_DOMAINS_PROXY_IP
  const port = Number(env.CUSTOM_DOMAINS_ASK_PORT || '9081')
  if (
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
  return { bind, peer, port, policy, config }
}

export type TlsSettings = NonNullable<ReturnType<typeof bookingTlsSettings>>

// One snapshot for proof, policy and the issuance window. The literal partial-index
// predicate also rules out an arbitrary number of competing pending challenges.
export async function tlsBinding(db: Db, settings: TlsSettings, name: string) {
  const domain = tlsRegistrableDomain(name, settings.policy.reservedZones)
  if (!domain || settings.policy.heldNames.includes(name)) return null
  const row = await db
    .selectFrom('booking_domains as d')
    .innerJoin('auth.organization as o', 'o.id', 'd.organization_id')
    .leftJoin('personal_organizations as p', 'p.organization_id', 'o.id')
    .leftJoin('organization_entitlements as e', 'e.organization_id', 'o.id')
    .leftJoin('booking_domain_issuance as i', 'i.claim_id', 'd.id')
    .select([
      'd.id',
      'o.id as organizationId',
      'd.state',
      'd.generation',
      'd.revision',
      'p.organization_id as personal',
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
  // Apply the management policy to this same snapshot. A second lookup
  // could mix a new grant with a stale binding, and costs another round trip.
  const context = settings.policy.context(row.organizationId, !!row.personal)
  const effective = resolveEntitlements(
    context,
    context.mode === 'cloud' && row.policyRevision !== null
      ? { plan: row.plan, overrides: row.overrides, revision: row.policyRevision }
      : { plan: null, overrides: {}, revision: 0 },
  )
  if (effective.status === 'unknown') throw new Error('Unknown TLS policy')
  if (!effective.features['domain.custom']) return null
  return { ...row, policyRevision: effective.revision, domain, name }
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
