import type { EntitlementContext } from '@hourmere/core/entitlements'
import type { Db } from '@hourmere/db'
import { EntitlementUnavailable } from '@hourmere/db/entitlements'
import type { Config } from './config.ts'
import {
  effectiveOrganizationEntitlements,
  instanceEntitlementContext,
} from './entitlement-context.ts'

export interface CustomDomainPolicy {
  target: string
  reservedZones: readonly string[]
  context: (organizationId: string, personal: boolean) => EntitlementContext
}

export function customDomainPolicy(
  config: Config,
  routing: boolean,
): CustomDomainPolicy | undefined {
  if (!config.CUSTOM_DOMAINS_ENABLED || !config.CUSTOM_DOMAINS_TARGET) return
  const reservedZones = new Set([
    new URL(config.PUBLIC_URL).hostname,
    config.CUSTOM_DOMAINS_TARGET,
    ...config.CUSTOM_DOMAINS_RESERVED_ZONES,
  ])
  if (config.CALENDAR_REPLY_DOMAIN) reservedZones.add(config.CALENDAR_REPLY_DOMAIN)
  if (config.SMTP_URL) reservedZones.add(new URL(config.SMTP_URL).hostname.toLowerCase())
  for (const match of config.MAIL_FROM?.matchAll(/@[a-z0-9.-]+/gi) ?? [])
    reservedZones.add(match[0].slice(1).toLowerCase())
  return {
    target: config.CUSTOM_DOMAINS_TARGET,
    reservedZones: [...reservedZones],
    context: (id, personal) => instanceEntitlementContext(config, routing, id, personal),
  }
}

/** Resolve the stored owner's grant on the caller's connection. Writes must lock the
 * organization first. A failed policy read must never be treated as a downgrade. */
export async function resolveCustomDomainGrant(
  db: Db,
  policy: CustomDomainPolicy | undefined,
  organizationId: string,
): Promise<boolean> {
  if (!policy) return false
  try {
    const owner = await db
      .selectFrom('auth.organization as o')
      .leftJoin('personal_organizations as p', 'p.organization_id', 'o.id')
      .select(['o.id', 'p.organization_id as personal'])
      .where('o.id', '=', organizationId)
      .where(({ not, exists, selectFrom, cast }) =>
        not(
          exists(
            selectFrom('deletion_barriers')
              .select('generation')
              .where('scope', '=', 'organization')
              .where('subject_id', '=', cast<string>('o.id', 'text')),
          ),
        ),
      )
      .executeTakeFirst()
    if (!owner) return false
    const context = policy.context(owner.id, !!owner.personal)
    const effective = await effectiveOrganizationEntitlements(db, context, owner.id)
    return effective.features['domain.custom'] === true
  } catch {
    throw new EntitlementUnavailable()
  }
}
