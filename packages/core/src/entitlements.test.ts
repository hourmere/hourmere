import { describe, expect, it } from 'vitest'
import {
  ENTITLEMENT_VERSION,
  type EntitlementContext,
  type EntitlementPlan,
  isEntitlementPolicy,
  resolveEntitlements,
  validEntitlementChange,
} from './entitlements.ts'

const origins = ['https://a.example', 'https://b.example', 'http://localhost:5173']
const cloud: EntitlementContext = {
  mode: 'cloud',
  personal: false,
  origins,
  features: {
    'embed.widget': true,
    'meetings.zoom': true,
    'meetings.googleMeet': true,
    'meetings.microsoftTeams': true,
    webhooks: true,
    slack: true,
    'routing.forms': true,
    workflows: true,
    'booking.recurring': true,
    'booking.slotSnippets': true,
    'mail.hostNotes': true,
    'booking.group': true,
    'booking.waitlist': true,
    'booking.polls': true,
    'booking.oneTimeLinks': true,
    'team.roundRobin': true,
    'team.collective': true,
    'team.analytics': true,
    'team.publicHome': true,
    'team.transfer': true,
    'team.bulkCancel': true,
    'team.handoffs': true,
    'identity.scim': true,
    'identity.oidc': true,
    'identity.saml': true,
    'api.mcpOAuth': true,
    'booking.paid': true,
    'mail.sms': true,
    'team.customRoles': true,
    branding: true,
    'branding.hideAttribution': true,
    'domain.custom': true,
    'mail.templates': true,
  },
}
const selfHosted = { ...cloud.features, 'branding.hideAttribution': false }
const team = {
  ...cloud.features,
  'booking.paid': false,
  'mail.sms': false,
  'team.customRoles': false,
  'mail.hostNotes': false,
}
const pro = { ...team, 'team.roundRobin': false, 'team.collective': false, 'team.analytics': false }
const free = {
  ...pro,
  'domain.custom': false,
  'mail.templates': false,
  'branding.hideAttribution': false,
}
const limits = {
  'embed.maxOrigins': 32,
  'team.members': 100,
  'team.pendingInvites': 100,
  'workflows.retained': 100,
  'workflows.enabledPerEvent': 5,
  'workflows.mailPerHour': 5,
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
  'booking.inviteeReschedules': 5,
  'api.requestsPerMinute': null,
}
const policy = (plan: EntitlementPlan | null, overrides: unknown = {}) => ({
  plan,
  revision: 1,
  overrides,
})

describe('entitlement catalogue v1', () => {
  it.each([
    { plan: 'free', features: free, members: 1, budget: 60 },
    { plan: 'pro', features: pro, members: 1, budget: 600 },
    { plan: 'team', features: team, members: 100, budget: 600 },
    {
      plan: null,
      features: {
        ...team,
        'branding.hideAttribution': false,
        'domain.custom': false,
        'mail.templates': false,
      },
      members: 100,
      budget: null,
    },
  ] as const)(
    'resolves every key for Cloud $plan with all providers ready',
    ({ plan, features, members, budget }) => {
      expect(ENTITLEMENT_VERSION).toBe(1)
      expect(resolveEntitlements(cloud, policy(plan))).toStrictEqual({
        status: 'known',
        plan,
        revision: 1,
        features,
        origins,
        limits: { ...limits, 'team.members': members, 'api.requestsPerMinute': budget },
      })
    },
  )

  it.each([undefined, 'self-hosted'] as const)(
    'ignores stored plans and restrictions in %s mode',
    (mode) => {
      for (const plan of [null, 'free', 'pro', 'team'] as const) {
        const overrides = plan
          ? { 'embed.origins': [], branding: false, 'team.members': 0, 'domain.custom': false }
          : {}
        expect(resolveEntitlements({ ...cloud, mode }, policy(plan, overrides))).toStrictEqual({
          status: 'known',
          plan: null,
          revision: 1,
          features: selfHosted,
          origins,
          limits,
        })
      }
    },
  )

  it('keeps personal organizations owner-only and individual even on Team', () => {
    expect(resolveEntitlements({ ...cloud, personal: true }, policy('team'))).toMatchObject({
      features: {
        'team.roundRobin': false,
        'team.collective': false,
        'team.analytics': false,
        'team.transfer': false,
        'team.publicHome': false,
        'identity.scim': false,
        'booking.group': true,
      },
      limits: { 'team.members': 1, 'team.pendingInvites': 0, 'identity.scimTokens': 0 },
    })
  })

  it('never lets a plan restore an unavailable capability or exceed a tighter instance ceiling', () => {
    const context = {
      ...cloud,
      features: { ...cloud.features, 'meetings.zoom': false, 'domain.custom': false },
      limits: { 'team.members': 8, 'api.requestsPerMinute': 30, 'booking.inviteeReschedules': 10 },
    }
    expect(resolveEntitlements(context, policy('team'))).toMatchObject({
      features: { 'meetings.zoom': false, 'domain.custom': false },
      limits: context.limits,
    })
    expect(resolveEntitlements(context, policy('free'))).toMatchObject({
      limits: { 'team.members': 1, 'api.requestsPerMinute': 30 },
    })
  })

  it('accepts only narrowing writes and intersects saved restrictions again after instance shrink', () => {
    const saved = policy('team', {
      'embed.origins': ['https://a.example', 'https://b.example'],
      'team.members': 20,
      'workflows.mailPerHour': 0,
      'webhooks.destinations': 3,
      webhooks: false,
      'branding.hideAttribution': false,
    })
    expect(validEntitlementChange(cloud, saved)).toBe(true)
    const reduced = { ...cloud, origins: origins.slice(1), limits: { 'team.members': 10 } }
    expect(validEntitlementChange(reduced, saved)).toBe(false)
    expect(resolveEntitlements(reduced, saved)).toMatchObject({
      features: { webhooks: false, 'branding.hideAttribution': false, branding: true },
      limits: { 'team.members': 10, 'workflows.mailPerHour': 0, 'webhooks.destinations': 3 },
      origins: ['https://b.example'],
    })
    expect(resolveEntitlements(cloud, policy('free', { 'embed.origins': [] }))).toMatchObject({
      origins: [],
    })
    expect(resolveEntitlements(cloud, policy('team'))).toMatchObject({
      features: { webhooks: true },
      limits: { 'team.members': 100 },
      origins,
    })
  })

  it('rejects widening against current ceilings when setting a policy, including before Cloud rollout', () => {
    for (const mode of ['self-hosted', 'cloud'] as const) {
      const context = { ...cloud, mode, limits: { 'team.members': 5 } }
      for (const overrides of [
        { 'team.members': 6 },
        { 'embed.origins': ['https://other.example'] },
        { 'workflows.mailPerHour': 6 },
      ]) {
        expect(validEntitlementChange(context, policy('team', overrides))).toBe(false)
      }
      expect(validEntitlementChange(context, policy('pro', { 'team.members': 2 }))).toBe(false)
    }
  })

  it('distinguishes missing and cleared policies from failed reads or malformed data', () => {
    for (const revision of [0, 7]) {
      expect(resolveEntitlements(cloud, { ...policy(null), revision })).toMatchObject({
        status: 'known',
        plan: null,
        revision,
        limits: { 'api.requestsPerMinute': null },
      })
    }
    for (const invalid of [
      null,
      undefined,
      { status: 'unknown' },
      {},
      { ...policy('team'), revision: 0 },
      { ...policy(null), revision: -1 },
      { ...policy(null), plan: 'enterprise' },
      policy(null, { branding: false }),
      policy('team', []),
      policy('pro', null),
      ...[
        { 'booking.paid': true },
        { webhooks: 'false' },
        { 'team.members': 2 },
        { 'team.pendingInvites': -1 },
        { 'api.requestsPerMinute': 61 },
        { 'routing.total': 1001 },
        { 'embed.maxOrigins': 33 },
        { 'links.active': 1.5 },
        { 'links.active': '1' },
        { 'embed.origins': ['http://a.example'] },
        { 'embed.origins': ['https://*.example'] },
        { 'embed.origins': ['https://a.example', 'https://a.example'] },
        { 'embed.origins': ['https://A.example/'] },
        { 'embed.origins': [null] },
        { unknown: false },
        { constructor: false },
        JSON.parse('{"__proto__":false}'),
      ].map((overrides) => policy('free', overrides)),
    ]) {
      expect(isEntitlementPolicy(invalid)).toBe(false)
      expect(resolveEntitlements(cloud, invalid)).toStrictEqual({ status: 'unknown' })
    }
  })
})
