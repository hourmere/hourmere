import { describe, expect, it } from 'vitest'
import { loadConfig } from './config.ts'
import { hostMailTestSettings } from './host-mail-testing.ts'

const base = {
  DATABASE_URL: 'postgres://unused/unused',
  BETTER_AUTH_SECRET: 'synthetic'.repeat(4),
}
const cloud = {
  ...base,
  HOURMERE_DEPLOYMENT: 'cloud',
  CLOUD_DEFAULT_PLAN: 'free',
  SIGNUP: 'open',
  FOLLOW_UP_HOST_NOTES_ENABLED: 'false',
}

describe('Cloud deployment profile', () => {
  it.each(['web', 'worker', 'all'])(
    'separates template editing from notes on %s',
    (HOURMERE_ROLE) => {
      for (const flag of [undefined, '', 'false', 'true']) {
        const env = {
          ...cloud,
          ...hostMailTestSettings,
          HOURMERE_ROLE,
          CLOUD_WORKFLOW_TEMPLATES_ENABLED: flag,
        }
        expect(loadConfig(env)).toMatchObject({
          CLOUD_WORKFLOW_TEMPLATES_ENABLED: flag === 'true',
          FOLLOW_UP_HOST_NOTES_ENABLED: false,
        })
        expect(() => loadConfig({ ...env, FOLLOW_UP_HOST_NOTES_ENABLED: 'true' })).toThrow(
          'FOLLOW_UP_HOST_NOTES_ENABLED',
        )
      }
      for (const flag of ['TRUE', '1', 'on', ' true '])
        expect(() =>
          loadConfig({ ...cloud, HOURMERE_ROLE, CLOUD_WORKFLOW_TEMPLATES_ENABLED: flag }),
        ).toThrow('CLOUD_WORKFLOW_TEMPLATES_ENABLED')
    },
  )

  it.each(['web', 'worker', 'all'])(
    'requires a dedicated sender and bounded limits for %s',
    (HOURMERE_ROLE) => {
      const env = {
        ...cloud,
        ...hostMailTestSettings,
        HOURMERE_ROLE,
        CLOUD_WORKFLOW_TEMPLATES_ENABLED: 'true',
      }
      expect(loadConfig(env).hostMail?.from).toBe('Hourmere <host@messages.hourmere.example>')
      for (const patch of [
        ...Object.keys(hostMailTestSettings).map((name) => ({ [name]: '' })),
        { CLOUD_HOST_MAIL_FROM: 'a@hourmere.example' },
        { CLOUD_HOST_MAIL_SMTP_URL: env.SMTP_URL },
        { CLOUD_HOST_MAIL_SMTP_URL: 'smtp://relay.example' },
        { CLOUD_HOST_MAIL_SMTP_URL: `${env.CLOUD_HOST_MAIL_SMTP_URL}?debug=true` },
        { CLOUD_HOST_MAIL_POLICY_VERSION: '2' },
        { PUBLIC_URL: 'http://hourmere.example' },
        { WORKFLOWS_ENABLED: 'false' },
        { MAIL_MAX_PER_HOUR: '0' },
        { WORKFLOW_MAIL_MAX_PER_HOUR: '0' },
        { WORKFLOW_OWNER_MAIL_MAX_PER_HOUR: '0' },
      ]) {
        const load = () => loadConfig({ ...env, ...patch })
        expect(load).toThrow()
        expect(load).not.toThrow(/separate|synthetic/)
      }
    },
  )

  it.each(['free', 'pro', 'team'])('accepts the operator-selected %s plan', (plan) => {
    const config = loadConfig({
      ...cloud,
      CLOUD_DEFAULT_PLAN: plan,
      WEBHOOK_PRIVATE_TARGETS: '',
      SSO_PRIVATE_TARGETS: '',
      CALDAV_PRIVATE_TARGETS: '',
      SMS_PROVIDER: '',
      CUSTOM_ROLES_ENABLED: 'false',
    })
    expect(config).toMatchObject({
      HOURMERE_DEPLOYMENT: 'cloud',
      CLOUD_DEFAULT_PLAN: plan,
      signup: { mode: 'open', allowedDomains: [] },
      FOLLOW_UP_HOST_NOTES_ENABLED: false,
      PAID_BOOKINGS_ENABLED: false,
      CALENDAR_REPLIES_ENABLED: false,
      CALENDAR_REPLY_RSVP_TRUE: false,
    })
  })

  it.each([
    ['CLOUD_DEFAULT_PLAN', undefined],
    ['CLOUD_DEFAULT_PLAN', ''],
    ['CLOUD_DEFAULT_PLAN', 'unknown'],
    ['SIGNUP', undefined],
    ['SIGNUP', 'first-user'],
    ['SIGNUP', 'closed'],
    ['SIGNUP_ALLOWED_DOMAINS', 'example.test'],
    ['WEBHOOK_PRIVATE_TARGETS', '10.0.0.1:443'],
    ['SSO_PRIVATE_TARGETS', '10.0.0.2:443'],
    ['CALDAV_PRIVATE_TARGETS', '10.0.0.3:443'],
    ['FOLLOW_UP_HOST_NOTES_ENABLED', undefined],
    ['FOLLOW_UP_HOST_NOTES_ENABLED', ''],
    ['FOLLOW_UP_HOST_NOTES_ENABLED', 'true'],
    ['PAID_BOOKINGS_ENABLED', 'true'],
    ['CUSTOM_ROLES_ENABLED', 'true'],
    ['CALENDAR_REPLIES_ENABLED', 'true'],
    ['CALENDAR_REPLY_RSVP_TRUE', 'true'],
    ['SMS_PROVIDER', 'twilio'],
  ] as const)('rejects %s=%s for every role', (setting, value) => {
    for (const HOURMERE_ROLE of ['web', 'worker', 'all']) {
      const load = () => loadConfig({ ...cloud, HOURMERE_ROLE, [setting]: value })
      expect(load).toThrow(new RegExp(setting))
      // A missing provider prerequisite must not be the only reason startup fails.
      expect(load).toThrow('HOURMERE_DEPLOYMENT=cloud')
    }
  })

  it('reports setting names without including operator input', () => {
    const load = () =>
      loadConfig({
        ...cloud,
        CLOUD_DEFAULT_PLAN: 'private-input',
        WEBHOOK_PRIVATE_TARGETS: 'private-input:443',
        SMS_PROVIDER: 'private-input',
      })
    expect(load).toThrow(/CLOUD_DEFAULT_PLAN/)
    expect(load).not.toThrow(/private-input/)
  })

  it.each([undefined, '', 'self-hosted'])('preserves self-hosted behavior for %s', (mode) => {
    const config = loadConfig({
      ...base,
      HOURMERE_DEPLOYMENT: mode,
      CLOUD_DEFAULT_PLAN: 'unknown',
      CLOUD_WORKFLOW_TEMPLATES_ENABLED: 'ignored',
      CUSTOM_ROLES_ENABLED: 'true',
      PAID_BOOKINGS_ENABLED: 'true',
      WEBHOOK_PRIVATE_TARGETS: '10.0.0.1:443',
      SSO_PRIVATE_TARGETS: '10.0.0.2:443',
      CALDAV_PRIVATE_TARGETS: '10.0.0.3:443',
    })
    expect(config.CLOUD_DEFAULT_PLAN).toBeUndefined()
    expect(config).toMatchObject({
      HOURMERE_DEPLOYMENT: 'self-hosted',
      CLOUD_WORKFLOW_TEMPLATES_ENABLED: false,
      signup: { mode: 'first-user' },
      FOLLOW_UP_HOST_NOTES_ENABLED: true,
      PAID_BOOKINGS_ENABLED: true,
    })
    expect(config.WEBHOOK_PRIVATE_TARGETS).toHaveLength(1)
    expect(config.SSO_PRIVATE_TARGETS).toHaveLength(1)
    expect(config.CALDAV_PRIVATE_TARGETS).toHaveLength(1)
  })
})
