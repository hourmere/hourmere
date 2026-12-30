import type { FeatureKey, LimitKey } from '@hourmere/core/entitlements'
import { useI18n } from './i18n/runtime.tsx'
import type { MessageKey } from './i18n/translate.ts'
import { type Me, useCurrentOrganization } from './session.tsx'

type Policy = Me['organization']['entitlements']

const features = {
  'team.roundRobin': 'Unavailable in this space — Round robin.',
  'team.collective': 'Unavailable in this space — Collective.',
  'team.analytics': 'Unavailable in this space — Team analytics.',
  'booking.oneTimeLinks': 'Unavailable in this space — One-time links.',
  'booking.waitlist': 'Unavailable in this space — Booking waitlist.',
  'booking.polls': 'Unavailable in this space — Meeting polls.',
  'booking.recurring': 'Unavailable in this space — Recurring bookings.',
  'booking.group': 'Unavailable in this space — Group events.',
  'booking.slotSnippets': 'Unavailable in this space — Copy open times into an email.',
  'meetings.zoom': 'Unavailable in this space — Automatic Zoom meetings.',
  'meetings.googleMeet': 'Unavailable in this space — Automatic Google Meet meetings.',
  'meetings.microsoftTeams': 'Unavailable in this space — Automatic Microsoft Teams meetings.',
  workflows: 'Unavailable in this space — Workflows.',
  'routing.forms': 'Unavailable in this space — Routing forms.',
  webhooks: 'Unavailable in this space — Webhooks.',
  slack: 'Unavailable in this space — Slack booking notifications.',
  'embed.widget': 'Unavailable in this space — Booking embeds.',
} as const satisfies Partial<Record<FeatureKey, MessageKey>>

// Show reduced ceilings without guessing usage from a paginated or filtered list.
const limits = {
  'team.members': ['Team members', 100],
  'team.pendingInvites': ['Pending team invitations', 100],
  'links.active': ['Active one-time links', 1000],
  'links.activePerMember': ['Active one-time links per member', 200],
  'waitlist.livePerEvent': ['Waitlist entries per event', 100],
  'webhooks.destinations': ['Webhook destinations', 10],
  'slack.destinations': ['Slack destinations', 1],
  'workflows.retained': ['Saved workflows', 100],
  'workflows.enabledPerEvent': ['Enabled workflows per event', 5],
  'workflows.mailPerHour': ['Workflow emails per hour', 5],
  'routing.unarchived': ['Unarchived routing forms', 100],
  'routing.total': ['Routing forms including archives', 1000],
  'routing.versionsPerForm': ['Versions per routing form', 1000],
  'routing.liveReceiptsPerForm': ['Active results per routing form', 100],
  'embed.maxOrigins': ['Allowed website origins', 32],
} as const satisfies Partial<Record<LimitKey, [MessageKey, number]>>

type Key = keyof typeof features | keyof typeof limits

function assigned(policy: Policy) {
  return policy?.plan === 'free' || policy?.plan === 'pro' || policy?.plan === 'team'
}

export function entitlementDenied(policy: Policy, keys: readonly Key[]) {
  return (
    assigned(policy) &&
    keys.some((key) =>
      key in features
        ? policy?.features?.[key as keyof typeof features] === false
        : policy?.limits?.[key as keyof typeof limits] === 0,
    )
  )
}

function usePolicy(keys: readonly Key[]) {
  const organization = useCurrentOrganization()
  // Team capabilities are always false in personal spaces, even on Team.
  const applicable = organization?.personal
    ? keys.filter((key) => !key.startsWith('team.') && key !== 'links.activePerMember')
    : keys
  return { policy: organization?.entitlements, applicable }
}

export function useEntitlementDenied(keys: readonly Key[]) {
  const { policy, applicable } = usePolicy(keys)
  return entitlementDenied(policy, applicable)
}

export function EntitlementHint({ keys }: { keys: readonly Key[] }) {
  const { t } = useI18n()
  const { policy, applicable } = usePolicy(keys)
  if (!policy || !assigned(policy)) return null
  return applicable.map((key) => {
    let message: string
    if (key in features) {
      const feature = key as keyof typeof features
      if (policy.features?.[feature] !== false) return null
      message = t(features[feature])
    } else {
      const limitKey = key as keyof typeof limits
      const [label, usual] = limits[limitKey]
      const limit = policy.limits?.[limitKey]
      if (!Number.isInteger(limit) || limit < 0 || limit >= usual) return null
      message =
        key === 'team.members'
          ? t(
              'Member limit for this space (including the owner) — {limit}. Invitations require an open seat.',
              { limit },
            )
          : t('{feature} — limit for this space: {limit}.', { feature: t(label), limit })
    }
    return (
      <p key={key} data-entitlement={key} className="hint" role="status">
        {message}
      </p>
    )
  })
}
