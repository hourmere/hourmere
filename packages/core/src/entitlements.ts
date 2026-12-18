import { embedOrigin } from './embed.ts'

export const ENTITLEMENT_VERSION = 1
const plans = {
  free: { rank: 1, members: 1, requestsPerMinute: 60 },
  pro: { rank: 2, members: 1, requestsPerMinute: 600 },
  team: { rank: 3, members: 100, requestsPerMinute: 600 },
} as const
export type EntitlementPlan = keyof typeof plans

// Every new feature needs an explicit grant. Null is an instance-wide Cloud stop,
// including for organizations that have not been assigned a plan.
const minimumPlan = {
  'embed.widget': 'free',
  'meetings.zoom': 'free',
  'meetings.googleMeet': 'free',
  'meetings.microsoftTeams': 'free',
  webhooks: 'free',
  slack: 'free',
  'routing.forms': 'free',
  workflows: 'free',
  'booking.recurring': 'free',
  'booking.slotSnippets': 'free',
  'mail.hostNotes': null,
  'booking.group': 'free',
  'booking.waitlist': 'free',
  'booking.polls': 'free',
  'booking.oneTimeLinks': 'free',
  'team.roundRobin': 'team',
  'team.collective': 'team',
  'team.analytics': 'team',
  'team.publicHome': 'free',
  'team.transfer': 'free',
  'team.bulkCancel': 'free',
  'team.handoffs': 'free',
  'identity.scim': 'free',
  'identity.oidc': 'free',
  'identity.saml': 'free',
  'api.mcpOAuth': 'free',
  'booking.paid': null,
  'mail.sms': null,
  'team.customRoles': null,
  branding: 'free',
  'branding.hideAttribution': 'pro',
  'domain.custom': 'pro',
  'mail.templates': 'pro',
} as const satisfies Record<string, EntitlementPlan | null>

const maxInteger = 2147483647
const maxima = {
  'embed.maxOrigins': 32,
  'team.members': 100,
  'team.pendingInvites': 100,
  'workflows.retained': 100,
  'workflows.enabledPerEvent': 5,
  'workflows.mailPerHour': maxInteger,
  'routing.unarchived': 100,
  'routing.total': 1000,
  'routing.versionsPerForm': 1000,
  'routing.liveReceiptsPerForm': 100,
  'links.active': 1000,
  'links.activePerMember': 200,
  'webhooks.destinations': 10,
  'slack.destinations': 1,
  'identity.scimTokens': 10,
  'waitlist.livePerEvent': 100,
  'booking.inviteeReschedules': maxInteger,
  'api.requestsPerMinute': 600,
}
const defaults = { ...maxima, 'workflows.mailPerHour': 5, 'booking.inviteeReschedules': 5 }

export type FeatureKey = keyof typeof minimumPlan
export const featureKeys = Object.keys(minimumPlan) as FeatureKey[]
export type LimitKey = keyof typeof maxima
export const limitKeys = Object.keys(maxima) as LimitKey[]
export type EntitlementOverrides = Partial<Record<FeatureKey, false> & Record<LimitKey, number>> & {
  'embed.origins'?: readonly string[]
}
export interface EntitlementPolicy {
  plan: EntitlementPlan | null
  revision: number
  overrides: EntitlementOverrides
}
export interface EntitlementContext {
  mode?: 'self-hosted' | 'cloud'
  personal: boolean
  features: Record<FeatureKey, boolean>
  limits?: Partial<Record<LimitKey, number>>
  origins: readonly string[]
}
export interface EffectiveEntitlements {
  status: 'known'
  plan: EntitlementPlan | null
  revision: number
  features: Record<FeatureKey, boolean>
  limits: Record<Exclude<LimitKey, 'api.requestsPerMinute'>, number> & {
    'api.requestsPerMinute': number | null
  }
  /** Operator ceiling for the separate organization embed list. */
  origins: readonly string[]
}

function planLimit(key: LimitKey, plan: EntitlementPlan): number {
  if (key === 'team.members') return plans[plan].members
  if (key === 'api.requestsPerMinute') return plans[plan].requestsPerMinute
  return maxima[key]
}

function isObject(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' && value !== null && Object.getPrototypeOf(value) === Object.prototype
  )
}

function isInteger(value: unknown, maximum: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= maximum
}

/** Validate the stored JSON independently of instance settings that can change after a write. */
export function isEntitlementPolicy(value: unknown): value is EntitlementPolicy {
  if (!isObject(value) || Object.keys(value).length !== 3) return false
  const { plan, overrides, revision } = value
  if (!isInteger(revision, maxInteger) || !isObject(overrides)) return false
  if (plan === null) return Object.keys(overrides).length === 0
  if (revision === 0 || (plan !== 'free' && plan !== 'pro' && plan !== 'team')) return false
  return Object.entries(overrides).every(([key, restriction]) => {
    if (Object.hasOwn(minimumPlan, key)) return restriction === false
    if (Object.hasOwn(maxima, key)) return isInteger(restriction, planLimit(key as LimitKey, plan))
    return (
      key === 'embed.origins' &&
      Array.isArray(restriction) &&
      restriction.length <= maxima['embed.maxOrigins'] &&
      new Set(restriction).size === restriction.length &&
      restriction.every((origin) => typeof origin === 'string' && embedOrigin(origin) === origin)
    )
  })
}

/** Apply the deployment and instance ceiling, then the plan, then any restrictions. */
export function resolveEntitlements(
  context: EntitlementContext,
  policy: unknown,
): EffectiveEntitlements | { status: 'unknown' } {
  if (!isEntitlementPolicy(policy)) return { status: 'unknown' }
  const cloud = context.mode === 'cloud'
  const plan = cloud ? policy.plan : null
  const overrides: EntitlementOverrides = plan ? policy.overrides : {}
  const features = {} as Record<FeatureKey, boolean>
  for (const key of Object.keys(minimumPlan) as FeatureKey[]) {
    const required = minimumPlan[key]
    const teamOnly = key.startsWith('team.') || key.startsWith('identity.')
    // Self-hosted operators can opt in to domains without a plan. Attribution stays on.
    const withoutPlan = key !== 'branding.hideAttribution' && !(cloud && key === 'domain.custom')
    features[key] =
      context.features[key] === true &&
      !(context.personal && teamOnly) &&
      !(cloud && required === null) &&
      (plan ? required !== null && plans[plan].rank >= plans[required].rank : withoutPlan) &&
      overrides[key] !== false
  }

  // Unassigned Cloud spaces retain legacy workflows, never custom mail.
  if (cloud && (!plan || !features.workflows)) features['mail.templates'] = false

  const limits: EffectiveEntitlements['limits'] = { ...defaults }
  for (const key of Object.keys(maxima) as LimitKey[]) {
    const ceiling = context.limits?.[key] ?? defaults[key]
    if (!isInteger(ceiling, maxInteger)) return { status: 'unknown' }
    limits[key] = Math.min(
      ceiling,
      plan ? planLimit(key, plan) : maxima[key],
      overrides[key] ?? maxInteger,
    )
  }
  if (!plan) limits['api.requestsPerMinute'] = null
  if (context.personal) {
    limits['team.members'] = Math.min(limits['team.members'], 1)
    limits['team.pendingInvites'] = 0
    limits['identity.scimTokens'] = 0
  }

  const restriction = overrides['embed.origins']
  const origins = context.origins.filter((origin) => !restriction || restriction.includes(origin))
  return { status: 'known', plan, revision: policy.revision, features, limits, origins }
}

/** Reject widening at write time. A later instance shrink simply narrows the effective values. */
export function validEntitlementChange(
  context: EntitlementContext,
  policy: unknown,
): policy is EntitlementPolicy {
  if (!isEntitlementPolicy(policy)) return false
  const ceiling = resolveEntitlements({ ...context, mode: 'cloud' }, { ...policy, overrides: {} })
  if (ceiling.status === 'unknown') return false
  for (const key of Object.keys(maxima) as LimitKey[]) {
    const limit = policy.overrides[key]
    const maximum = ceiling.limits[key]
    if (limit !== undefined && maximum !== null && limit > maximum) return false
  }
  return (
    policy.overrides['embed.origins']?.every((origin) => ceiling.origins.includes(origin)) ?? true
  )
}
