import { z } from '@hono/zod-openapi'
import type { Principal } from '@hourmere/auth'
import {
  type EffectiveEntitlements,
  featureKeys,
  limitKeys,
  resolveEntitlements,
} from '@hourmere/core/entitlements'
import type { Db } from '@hourmere/db'
import { EntitlementUnavailable, readEntitlementPolicy } from '@hourmere/db/entitlements'
import { workflowTemplateScope } from '@hourmere/workflows'
import type { Config } from './config.ts'
import { instanceEntitlementContext } from './entitlement-context.ts'

function fields<Key extends string, Value extends z.ZodType>(keys: Key[], schema: Value) {
  return Object.fromEntries(keys.map((key) => [key, schema])) as Record<Key, Value>
}
const maximum = z.int().nonnegative()
export const OrganizationEntitlements = z
  .object({
    plan: z.enum(['free', 'pro', 'team']).nullable().openapi({
      description: 'Null for self-hosted or unassigned organizations. Never infer Free from null.',
    }),
    features: z.object(fields(featureKeys, z.boolean())),
    limits: z.object({
      ...fields(limitKeys, maximum),
      'api.requestsPerMinute': maximum.nullable().openapi({
        description:
          'Shared API/MCP budget per UTC minute, or null for no additional organization budget.',
      }),
    }),
    revision: z.int().nonnegative(),
  })
  .openapi('OrganizationEntitlements', {
    description:
      'Effective organization ceilings. Membership, role, provider and resource checks still apply.',
  })

export type DiscoverEntitlements = (
  organization: Principal['organization'],
) => Promise<Pick<EffectiveEntitlements, 'plan' | 'features' | 'limits' | 'revision'>>

/** Use the same startup-checked ceilings as admission. Self-hosted ignores all stored policy. */
export function entitlementDiscovery(
  db: Db,
  config: Config,
  routingEnabled: boolean,
  paidAvailable = false,
): DiscoverEntitlements {
  return async ({ id, personal }) => {
    const context = instanceEntitlementContext(config, routingEnabled, id, personal)
    context.features['booking.paid'] = paidAvailable
    const read =
      config.HOURMERE_DEPLOYMENT === 'cloud'
        ? await readEntitlementPolicy(db, id)
        : { status: 'known' as const, policy: { plan: null, revision: 0, overrides: {} } }
    if (read.status === 'unknown') throw new EntitlementUnavailable()
    const effective = resolveEntitlements(context, read.policy)
    if (effective.status === 'unknown') throw new EntitlementUnavailable()
    const { plan, features, limits, revision } = effective
    if (config.HOURMERE_DEPLOYMENT === 'cloud' && features['mail.templates'])
      features['mail.templates'] = !!(await workflowTemplateScope(db, id))
    return { plan, features, limits, revision }
  }
}
