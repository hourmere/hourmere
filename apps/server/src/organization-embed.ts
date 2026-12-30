import type { Principal } from '@hourmere/auth'
import { embedOrigin } from '@hourmere/core/embed'
import { type EntitlementContext, resolveEntitlements } from '@hourmere/core/entitlements'
import type { Db } from '@hourmere/db'
import { auditActor, writeAuditEvent } from '@hourmere/db/audit'
import { teamWriteTransaction } from '@hourmere/db/team-write'
import { DomainError, publicBookingOrganization } from '@hourmere/scheduling'
import type { Config } from './config.ts'
import { instanceEntitlementContext } from './entitlement-context.ts'
import { readEntitlementPolicy } from './organization-entitlements.ts'
import type { SsoCapabilities } from './sso.ts'
import { requireTeamRead, teamReadAccess } from './sso-team-reads.ts'
import {
  organizationContextAccess,
  organizationContextWriteLock,
  organizationMemberReadAccess,
} from './team-management.ts'

export interface CloudEmbed {
  db: Db
  capabilities: SsoCapabilities
  context: (organizationId: string, personal: boolean) => EntitlementContext
}

export function cloudEmbedPolicy(
  db: Db,
  config: Config,
  routing: boolean,
  capabilities: SsoCapabilities,
): CloudEmbed | undefined {
  if (config.HOURMERE_DEPLOYMENT !== 'cloud') return
  return {
    db,
    capabilities,
    context: (id, personal) => instanceEntitlementContext(config, routing, id, personal),
  }
}

async function ceiling(db: Db, cloud: CloudEmbed, id: string, personal: boolean) {
  const read = await readEntitlementPolicy(db, id)
  if (read.status === 'unknown')
    throw new DomainError('unavailable', 'embed_configuration_unavailable')
  const result = resolveEntitlements(cloud.context(id, personal), read.policy)
  if (result.status === 'unknown')
    throw new DomainError('unavailable', 'embed_configuration_unavailable')
  return result
}

async function effectiveOrigins(db: Db, cloud: CloudEmbed, id: string, personal: boolean) {
  const policy = await ceiling(db, cloud, id, personal)
  if (policy.plan === null) return { embedAllowedOrigins: [...policy.origins] }
  const embedMaxOrigins = policy.features['embed.widget']
    ? Math.min(policy.limits['embed.maxOrigins'], policy.origins.length)
    : 0
  const stored = await db
    .selectFrom('organization_embed_origins')
    .select('origins')
    .where('organization_id', '=', id)
    .executeTakeFirst()
  const embedAllowedOrigins = (stored?.origins ?? [])
    .filter((origin) => policy.origins.includes(origin))
    .slice(0, embedMaxOrigins)
  return { embedAllowedOrigins, embedMaxOrigins }
}

export function hostEmbedConfiguration(cloud: CloudEmbed, principal: Principal) {
  return cloud.db
    .transaction()
    .setIsolationLevel('repeatable read')
    .execute(async (db) => {
      const { id, personal } = principal.organization
      const result = await effectiveOrigins(db, cloud, id, personal)
      // Only assigned spaces return organization-owned data. Legacy discovery remains instance-wide.
      if ('embedMaxOrigins' in result) {
        await organizationMemberReadAccess(db, principal)
        requireTeamRead(await teamReadAccess({ db, capabilities: cloud.capabilities }, principal)())
      }
      return result
    })
}

/** embedParent has already validated the path, query and exact instance parent. */
export async function allowsCloudEmbed(
  cloud: CloudEmbed,
  url: URL,
  parent: string,
  scimResourcesEnabled: boolean,
) {
  try {
    return await cloud.db
      .transaction()
      .setIsolationLevel('repeatable read')
      .execute(async (db) => {
        const path = url.pathname.slice('/embed'.length)
        const owner = await publicBookingOrganization(db, path, scimResourcesEnabled)
        if (!owner) return false
        const config = await effectiveOrigins(db, cloud, owner, !path.startsWith('/team/'))
        return config.embedAllowedOrigins.includes(parent)
      })
  } catch {
    // Do not reveal whether the booking, policy or organization lookup failed.
    return false
  }
}

export async function replaceEmbedOrigins(
  cloud: CloudEmbed | undefined,
  principal: Principal,
  organizationId: string,
  expected: string | undefined,
  input: string[],
) {
  if (!cloud || principal.kind !== 'session')
    throw new DomainError('forbidden', 'embed_configuration_access_denied')
  return teamWriteTransaction(cloud.db.transaction(), async (trx) => {
    await organizationContextWriteLock(principal)(trx)
    await organizationContextAccess(principal, expected, true, true)(trx, principal.organization.id)
    if (organizationId !== principal.organization.id)
      throw new DomainError('forbidden', 'embed_configuration_access_denied')
    const policy = await ceiling(trx, cloud, organizationId, principal.organization.personal)
    if (policy.plan === null)
      throw new DomainError('forbidden', 'embed_configuration_access_denied')
    const origins = [
      ...new Set(
        input.map((value) => {
          const origin = embedOrigin(value.trim())
          if (!origin || origin.length > 2048) throw new DomainError('invalid', 'invalid_request')
          return origin
        }),
      ),
    ]
    if (origins.some((origin) => !policy.origins.includes(origin)))
      throw new DomainError('invalid', 'embed_origin_not_allowed')
    if (origins.length && !policy.features['embed.widget'])
      return { error: 'entitlement_denied', key: 'embed.widget' } as const
    if (origins.length > policy.limits['embed.maxOrigins'])
      return { error: 'entitlement_denied', key: 'embed.maxOrigins' } as const
    await trx
      .insertInto('organization_embed_origins')
      .values({ organization_id: organizationId, origins })
      .onConflict((oc) => oc.column('organization_id').doUpdateSet({ origins }))
      .execute()
    await writeAuditEvent(trx, {
      organizationId,
      ...auditActor(principal),
      action: 'organization.embed_origins_updated',
      targetType: 'organization',
      targetId: organizationId,
    })
    return { origins }
  })
}
