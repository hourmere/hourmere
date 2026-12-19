import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { parseSsoPrivateTargets } from '@hourmere/outbound/sso-private-targets'
import { parseWebhookPrivateTargets } from '@hourmere/webhooks'
import { describe, expect, it } from 'vitest'
import { loadConfig } from './config.ts'

const base = {
  DATABASE_URL: 'postgres://hourmere@localhost:5432/hourmere',
  BETTER_AUTH_SECRET: 'a'.repeat(32),
}

describe('loadConfig', () => {
  describe('calendar replies', () => {
    const enabled = {
      ...base,
      CALENDAR_REPLIES_ENABLED: 'true',
      CALENDAR_REPLY_DOMAIN: 'Replies.Example.Test',
      CALENDAR_REPLY_INGRESS_SECRET: 'synthetic-current-signing-key-value',
      CALENDAR_REPLY_TRUSTED_AUTHSERV_ID: 'mx.example.test',
      SMTP_URL: 'smtp://127.0.0.1:1',
      MAIL_FROM: 'Hourmere <bookings@example.test>',
    }

    it('defaults to off and resolves empty Compose values', () => {
      const defaults = {
        CALENDAR_REPLIES_ENABLED: false,
        CALENDAR_REPLY_DOMAIN: undefined,
        CALENDAR_REPLY_LOCAL_PART: 'rsvp',
        CALENDAR_REPLY_INGRESS_SECRET: undefined,
        CALENDAR_REPLY_INGRESS_SECRET_PREVIOUS: undefined,
        CALENDAR_REPLY_TRUSTED_AUTHSERV_ID: undefined,
        CALENDAR_REPLY_MAX_BYTES: 1048576,
        CALENDAR_REPLY_MAX_PENDING_ROWS: 2000,
        CALENDAR_REPLY_MAX_PENDING_BYTES: 134217728,
        CALENDAR_REPLY_RSVP_TRUE: false,
      }
      const empty = Object.fromEntries(Object.keys(defaults).map((key) => [key, '']))
      for (const config of [loadConfig(base), loadConfig({ ...base, ...empty })]) {
        for (const key of Object.keys(defaults) as (keyof typeof defaults)[]) {
          expect(config[key]).toBe(defaults[key])
        }
      }
      expect(
        loadConfig({ ...enabled, CALENDAR_REPLIES_ENABLED: 'false' }).CALENDAR_REPLIES_ENABLED,
      ).toBe(false)
    })

    it.each([
      'CALENDAR_REPLY_DOMAIN',
      'CALENDAR_REPLY_INGRESS_SECRET',
      'CALENDAR_REPLY_TRUSTED_AUTHSERV_ID',
      'SMTP_URL',
    ])('requires %s even when a previous secret is configured', (setting) => {
      for (const missing of [undefined, '']) {
        expect(() =>
          loadConfig({
            ...enabled,
            CALENDAR_REPLY_INGRESS_SECRET_PREVIOUS: 'synthetic-previous-signing-value',
            [setting]: missing,
          }),
        ).toThrow(`${setting} is required when CALENDAR_REPLIES_ENABLED=true`)
      }
    })

    it('normalizes the domain and retains the configured secrets and lower limit', () => {
      const previous = 'synthetic-previous-signing-value'
      expect(
        loadConfig({
          ...enabled,
          CALENDAR_REPLY_LOCAL_PART: 'Accept+Reply',
          CALENDAR_REPLY_INGRESS_SECRET_PREVIOUS: previous,
          CALENDAR_REPLY_MAX_BYTES: '512',
          CALENDAR_REPLY_MAX_PENDING_ROWS: '5',
          CALENDAR_REPLY_MAX_PENDING_BYTES: '65536',
          CALENDAR_REPLY_RSVP_TRUE: 'true',
        }),
      ).toMatchObject({
        CALENDAR_REPLIES_ENABLED: true,
        CALENDAR_REPLY_DOMAIN: 'replies.example.test',
        CALENDAR_REPLY_LOCAL_PART: 'Accept+Reply',
        CALENDAR_REPLY_INGRESS_SECRET: enabled.CALENDAR_REPLY_INGRESS_SECRET,
        CALENDAR_REPLY_INGRESS_SECRET_PREVIOUS: previous,
        CALENDAR_REPLY_TRUSTED_AUTHSERV_ID: enabled.CALENDAR_REPLY_TRUSTED_AUTHSERV_ID,
        CALENDAR_REPLY_MAX_BYTES: 512,
        CALENDAR_REPLY_MAX_PENDING_ROWS: 5,
        CALENDAR_REPLY_MAX_PENDING_BYTES: 65536,
        CALENDAR_REPLY_RSVP_TRUE: true,
      })
    })

    it.each([
      [undefined, 1399128],
      ['510', 1704],
      ['511', 1708],
    ] as const)('reserves space for one encrypted reply with raw limit %s', (raw, minimum) => {
      const env = { ...enabled, CALENDAR_REPLY_MAX_BYTES: raw }
      expect(() =>
        loadConfig({ ...env, CALENDAR_REPLY_MAX_PENDING_BYTES: String(minimum - 1) }),
      ).toThrow(`CALENDAR_REPLY_MAX_PENDING_BYTES must be at least ${minimum}`)
      expect(
        loadConfig({ ...env, CALENDAR_REPLY_MAX_PENDING_BYTES: String(minimum) })
          .CALENDAR_REPLY_MAX_PENDING_BYTES,
      ).toBe(minimum)
    })

    it('reserves SMTP address space for the routing token', () => {
      const env = {
        ...enabled,
        CALENDAR_REPLY_LOCAL_PART: 'a'.repeat(37),
        CALENDAR_REPLY_DOMAIN: [63, 62, 62].map((length) => 'a'.repeat(length)).join('.'),
      }
      expect(loadConfig(env).CALENDAR_REPLIES_ENABLED).toBe(true)
      expect(() => loadConfig({ ...env, CALENDAR_REPLY_LOCAL_PART: 'a'.repeat(38) })).toThrow(
        /CALENDAR_REPLY_LOCAL_PART must be at most 37 characters/,
      )
      expect(() =>
        loadConfig({
          ...env,
          CALENDAR_REPLY_DOMAIN: [63, 63, 62].map((length) => 'a'.repeat(length)).join('.'),
        }),
      ).toThrow(/must total at most 226 characters/)
    })

    it.each(['CALENDAR_REPLY_INGRESS_SECRET', 'CALENDAR_REPLY_INGRESS_SECRET_PREVIOUS'] as const)(
      'requires 32 to 1024 printable ASCII characters in %s',
      (setting) => {
        for (const length of [32, 1024]) {
          const value = `!${'a'.repeat(length - 2)}~`
          expect(loadConfig({ ...enabled, [setting]: value })[setting]).toBe(value)
        }
        for (const value of [
          'a'.repeat(31),
          'a'.repeat(1025),
          ...[' ', '\t', '\n', '\x00', '\x7f', 'é'].map((char) => 'a'.repeat(32) + char),
        ]) {
          expect(() => loadConfig({ ...enabled, [setting]: value })).toThrow(
            `${setting} must contain 32 to 1024 printable ASCII characters without whitespace`,
          )
        }
      },
    )

    it('rejects the current secret as the previous secret', () => {
      expect(() =>
        loadConfig({
          ...enabled,
          CALENDAR_REPLY_INGRESS_SECRET_PREVIOUS: enabled.CALENDAR_REPLY_INGRESS_SECRET,
        }),
      ).toThrow(
        'CALENDAR_REPLY_INGRESS_SECRET_PREVIOUS must be different from CALENDAR_REPLY_INGRESS_SECRET',
      )
    })

    it.each([
      ['CALENDAR_REPLIES_ENABLED', 'yes'],
      ['CALENDAR_REPLY_DOMAIN', 'https://example.test'],
      ['CALENDAR_REPLY_TRUSTED_AUTHSERV_ID', ' '],
      ['CALENDAR_REPLY_MAX_BYTES', '0'],
      ['CALENDAR_REPLY_MAX_BYTES', '12.5'],
      ['CALENDAR_REPLY_MAX_BYTES', '1048577'],
      ['CALENDAR_REPLY_MAX_PENDING_ROWS', '0'],
      ['CALENDAR_REPLY_MAX_PENDING_ROWS', '1.5'],
      ['CALENDAR_REPLY_MAX_PENDING_BYTES', '-1'],
      ['CALENDAR_REPLY_MAX_PENDING_BYTES', '9007199254740992'],
    ])('rejects invalid %s', (setting, value) => {
      expect(() => loadConfig({ ...enabled, [setting]: value })).toThrow(setting)
    })
  })

  it('defaults recurring booking admission to off for unset and empty settings', () => {
    expect(loadConfig(base).RECURRING_BOOKINGS_ENABLED).toBe(false)
    expect(loadConfig({ ...base, RECURRING_BOOKINGS_ENABLED: '' }).RECURRING_BOOKINGS_ENABLED).toBe(
      false,
    )
    expect(
      loadConfig({ ...base, RECURRING_BOOKINGS_ENABLED: 'false' }).RECURRING_BOOKINGS_ENABLED,
    ).toBe(false)
  })

  it('allows explicit recurring booking admission and rejects invalid values', () => {
    expect(
      loadConfig({ ...base, RECURRING_BOOKINGS_ENABLED: 'true' }).RECURRING_BOOKINGS_ENABLED,
    ).toBe(true)
    expect(() => loadConfig({ ...base, RECURRING_BOOKINGS_ENABLED: 'yes' })).toThrow(
      'RECURRING_BOOKINGS_ENABLED must be true, false or empty',
    )
  })

  it('accepts opt-in mail feedback and requires a separate operator credential', () => {
    expect(loadConfig({ ...base, MAIL_WEBHOOK_SECRET: '' }).MAIL_WEBHOOK_SECRET).toBeUndefined()
    expect(
      loadConfig({ ...base, MAIL_SUPPRESSION_ADMIN_TOKEN: '' }).MAIL_SUPPRESSION_ADMIN_TOKEN,
    ).toBeUndefined()
    const env = {
      ...base,
      MAIL_WEBHOOK_SECRET: 'synthetic-webhook-key-for-config-testing',
      MAIL_SUPPRESSION_ADMIN_TOKEN: 'synthetic-operator-token-for-config-testing',
    }
    expect(loadConfig(env)).toMatchObject({
      MAIL_WEBHOOK_SECRET: env.MAIL_WEBHOOK_SECRET,
      MAIL_SUPPRESSION_ADMIN_TOKEN: env.MAIL_SUPPRESSION_ADMIN_TOKEN,
    })
    expect(() =>
      loadConfig({ ...env, MAIL_SUPPRESSION_ADMIN_TOKEN: env.MAIL_WEBHOOK_SECRET }),
    ).toThrow(/MAIL_SUPPRESSION_ADMIN_TOKEN must be different/)
  })

  it.each(['all', 'web', 'worker'])('keeps departure handoffs off by default in %s', (role) => {
    const env = { ...base, HOURMERE_ROLE: role }
    for (const value of [undefined, '', 'false']) {
      expect(
        loadConfig({ ...env, DEPARTURE_HANDOFFS_ENABLED: value }).DEPARTURE_HANDOFFS_ENABLED,
      ).toBe(false)
    }
    expect(
      loadConfig({ ...env, DEPARTURE_HANDOFFS_ENABLED: 'true' }).DEPARTURE_HANDOFFS_ENABLED,
    ).toBe(true)
    expect(() => loadConfig({ ...env, DEPARTURE_HANDOFFS_ENABLED: '1' })).toThrow(
      'DEPARTURE_HANDOFFS_ENABLED must be true, false or empty',
    )
  })

  it('keeps team ownership transfer off unless explicitly enabled', () => {
    for (const value of [undefined, '', 'false'])
      expect(
        loadConfig({ ...base, TEAM_OWNERSHIP_TRANSFER_ENABLED: value })
          .TEAM_OWNERSHIP_TRANSFER_ENABLED,
      ).toBe(false)
    expect(
      loadConfig({ ...base, TEAM_OWNERSHIP_TRANSFER_ENABLED: 'true' })
        .TEAM_OWNERSHIP_TRANSFER_ENABLED,
    ).toBe(true)
    expect(() => loadConfig({ ...base, TEAM_OWNERSHIP_TRANSFER_ENABLED: 'yes' })).toThrow(
      /TEAM_OWNERSHIP_TRANSFER_ENABLED/,
    )
  })

  it('requires explicit organization IDs to publish team directories', () => {
    const id = '4ef4e257-e71a-4430-a73f-a1985dac9cca'
    expect(loadConfig(base).TEAM_PUBLIC_HOME_ORGANIZATION_IDS).toEqual([])
    for (const value of ['', '  ', ', ,']) {
      expect(
        loadConfig({ ...base, TEAM_PUBLIC_HOME_ORGANIZATION_IDS: value })
          .TEAM_PUBLIC_HOME_ORGANIZATION_IDS,
      ).toEqual([])
    }
    expect(
      loadConfig({
        ...base,
        TEAM_PUBLIC_HOME_ORGANIZATION_IDS: `, ${id.toUpperCase()} , , ${id} ,`,
      }).TEAM_PUBLIC_HOME_ORGANIZATION_IDS,
    ).toEqual([id])
    expect(
      loadConfig({
        ...base,
        TEAM_PUBLIC_HOME_ORGANIZATION_IDS: `${Array(256).fill(id).join(',')},`,
      }).TEAM_PUBLIC_HOME_ORGANIZATION_IDS,
    ).toEqual([id])
    for (const invalid of ['*', 'team-slug', `${id}, ,garbage,`, Array(257).fill(id).join(',')]) {
      expect(() => loadConfig({ ...base, TEAM_PUBLIC_HOME_ORGANIZATION_IDS: invalid })).toThrow(
        /TEAM_PUBLIC_HOME_ORGANIZATION_IDS/,
      )
    }
  })

  it.each(['all', 'web', 'worker'])(
    'enables workflows by default and parses the switch strictly in the %s role',
    (role) => {
      const env = { ...base, HOURMERE_ROLE: role }
      for (const value of [undefined, '', 'true']) {
        expect(loadConfig({ ...env, WORKFLOWS_ENABLED: value })).toMatchObject({
          WORKFLOWS_ENABLED: true,
          FOLLOW_UP_HOST_NOTES_ENABLED: true,
        })
      }
      expect(loadConfig({ ...env, WORKFLOWS_ENABLED: 'false' }).WORKFLOWS_ENABLED).toBe(false)
      expect(loadConfig({ ...env, FOLLOW_UP_HOST_NOTES_ENABLED: 'false' })).toMatchObject({
        WORKFLOWS_ENABLED: true,
        FOLLOW_UP_HOST_NOTES_ENABLED: false,
      })
      for (const value of ['yes', '0', '1', 'TRUE', ' ', ' true', 'false\n']) {
        expect(() => loadConfig({ ...env, WORKFLOWS_ENABLED: value })).toThrow(
          'WORKFLOWS_ENABLED must be true, false or empty',
        )
      }
    },
  )

  function verifyExportLimit(load: typeof loadConfig) {
    for (const HOURMERE_ROLE of ['all', 'web', 'worker']) {
      const env = { ...base, HOURMERE_ROLE }
      for (const value of [undefined, ''])
        expect(
          load({ ...env, BOOKING_EXPORT_MAX_CONCURRENT: value }).BOOKING_EXPORT_MAX_CONCURRENT,
        ).toBe(2)
      for (const value of ['1', '2', '8'])
        expect(
          load({ ...env, BOOKING_EXPORT_MAX_CONCURRENT: value }).BOOKING_EXPORT_MAX_CONCURRENT,
        ).toBe(Number(value))
      for (const value of ['0', '-1', '9', '1.5', 'NaN', 'Infinity', 'off', ' ', '2slots'])
        expect(() => load({ ...env, BOOKING_EXPORT_MAX_CONCURRENT: value })).toThrow(
          /BOOKING_EXPORT_MAX_CONCURRENT must be a whole number from 1 to 8/,
        )
    }
  }

  it('validates CSV export capacity before startup in every process role', () => {
    verifyExportLimit(loadConfig)
  })

  it.each([
    ['integer check', '.int({ error: BOOKING_EXPORT_LIMIT_FORMAT })', ''],
    ['lower bound', '.min(1, { error: BOOKING_EXPORT_LIMIT_FORMAT })', ''],
    ['upper bound', '.max(8, { error: BOOKING_EXPORT_LIMIT_FORMAT })', ''],
    ['invalid-value rejection', '.default(2),', '.default(2).catch(2),'],
    ['default capacity', '.default(2),', '.default(1),'],
  ])('detects a removed CSV export config protection: %s', async (_name, before, after) => {
    const location = new URL('./config.ts', import.meta.url)
    const source = readFileSync(location, 'utf8')
    expect(source.split(before)).toHaveLength(2)
    const javascript = stripTypeScriptTypes(source.replace(before, after)).replace(
      /((?:from|import)\s*)'([^']+)'/g,
      (_, prefix: string, specifier: string) => {
        const resolved = specifier.startsWith('.')
          ? new URL(specifier, location).href
          : import.meta.resolve(specifier)
        return `${prefix}'${resolved}'`
      },
    )
    const mutant: typeof import('./config.ts') = await import(
      `data:text/javascript;base64,${Buffer.from(javascript).toString('base64')}`
    )
    expect(() => verifyExportLimit(mutant.loadConfig)).toThrow()
  })

  it('requires explicit opt-in for paid booking foundation in every process role', () => {
    for (const HOURMERE_ROLE of ['all', 'web', 'worker']) {
      const env = { ...base, HOURMERE_ROLE }
      for (const value of [undefined, '', 'false'])
        expect(loadConfig({ ...env, PAID_BOOKINGS_ENABLED: value }).PAID_BOOKINGS_ENABLED).toBe(
          false,
        )
      expect(loadConfig({ ...env, PAID_BOOKINGS_ENABLED: 'true' }).PAID_BOOKINGS_ENABLED).toBe(true)
      for (const value of ['yes', '1', 'TRUE', ' '])
        expect(() => loadConfig({ ...env, PAID_BOOKINGS_ENABLED: value })).toThrow(
          /PAID_BOOKINGS_ENABLED/,
        )
    }
  })

  it('requires explicit opt-in for team booking bulk cancellation in every process role', () => {
    const setting = 'TEAM_BOOKING_BULK_CANCELLATION_ENABLED'
    for (const HOURMERE_ROLE of ['all', 'web', 'worker']) {
      const env = { ...base, HOURMERE_ROLE }
      for (const value of [undefined, '', 'false'])
        expect(loadConfig({ ...env, [setting]: value })[setting]).toBe(false)
      expect(loadConfig({ ...env, [setting]: 'true' })[setting]).toBe(true)
      for (const value of ['yes', '1', 'TRUE', ' '])
        expect(() => loadConfig({ ...env, [setting]: value })).toThrow(
          `${setting} must be true, false or empty`,
        )
    }
  })

  it('allows operators to disable follow-up host notes in every process role', () => {
    for (const HOURMERE_ROLE of ['all', 'web', 'worker']) {
      const env = { ...base, HOURMERE_ROLE }
      for (const value of [undefined, '', 'true'])
        expect(
          loadConfig({ ...env, FOLLOW_UP_HOST_NOTES_ENABLED: value }).FOLLOW_UP_HOST_NOTES_ENABLED,
        ).toBe(true)
      expect(
        loadConfig({ ...env, FOLLOW_UP_HOST_NOTES_ENABLED: 'false' }).FOLLOW_UP_HOST_NOTES_ENABLED,
      ).toBe(false)
      for (const value of ['yes', '1', 'TRUE', ' '])
        expect(() => loadConfig({ ...env, FOLLOW_UP_HOST_NOTES_ENABLED: value })).toThrow(
          /FOLLOW_UP_HOST_NOTES_ENABLED/,
        )
    }
  })

  it('requires an explicit instance opt-in for IP-host booking continuations in every role', () => {
    for (const HOURMERE_ROLE of ['all', 'web', 'worker']) {
      const env = { ...base, HOURMERE_ROLE }
      for (const value of [undefined, '', 'false'])
        expect(
          loadConfig({ ...env, SUCCESS_REDIRECT_ALLOW_IP_HOSTS: value })
            .SUCCESS_REDIRECT_ALLOW_IP_HOSTS,
        ).toBe(false)
      expect(
        loadConfig({ ...env, SUCCESS_REDIRECT_ALLOW_IP_HOSTS: 'true' })
          .SUCCESS_REDIRECT_ALLOW_IP_HOSTS,
      ).toBe(true)
      for (const value of ['yes', '1', 'TRUE', ' '])
        expect(() => loadConfig({ ...env, SUCCESS_REDIRECT_ALLOW_IP_HOSTS: value })).toThrow(
          /SUCCESS_REDIRECT_ALLOW_IP_HOSTS/,
        )
    }
  })

  describe.each([
    ['BOOKING_MAX_INVITEE_RESCHEDULES', 5, 0],
    ['MAIL_RECIPIENT_MAX_PER_HOUR', 5, 1],
    ['MAIL_RECIPIENT_MAX_PER_DAY', 20, 1],
    ['SIGN_IN_MAIL_MAX_PER_HOUR', 5, 1],
    ['SIGN_IN_MAIL_MAX_PER_DAY', 20, 1],
    ['INVITATION_INVITER_MAX_PER_HOUR', 20, 1],
    ['INVITATION_INVITER_MAX_PER_DAY', 100, 1],
    ['INVITATION_TEAM_MAX_PER_HOUR', 50, 1],
    ['INVITATION_TEAM_MAX_PER_DAY', 200, 1],
    ['INVITATION_GLOBAL_RECIPIENT_MULTIPLIER', 4, 1],
    ['MAIL_MAX_PER_HOUR', 100, 0],
    ['WORKFLOW_MAIL_MAX_PER_HOUR', 20, 0],
    ['WORKFLOW_OWNER_MAIL_MAX_PER_HOUR', 5, 0],
  ] as const)('%s', (name, fallback, minimum) => {
    it('enables the default even when Compose passes an empty variable', () => {
      expect(loadConfig(base)[name]).toBe(fallback)
      expect(loadConfig({ ...base, [name]: '' })[name]).toBe(fallback)
    })

    it('accepts bounded whole numbers at or above the setting minimum', () => {
      for (const value of [minimum, 7, 2147483647])
        expect(loadConfig({ ...base, [name]: String(value) })[name]).toBe(value)
    })

    it('rejects negative, fractional, nonnumeric and unbounded values before startup in every role', () => {
      for (const HOURMERE_ROLE of ['all', 'web', 'worker'])
        for (const value of [
          String(minimum - 1),
          '0.5',
          'NaN',
          'Infinity',
          'off',
          ' ',
          '2147483648',
        ])
          expect(() => loadConfig({ ...base, HOURMERE_ROLE, [name]: value })).toThrow(
            new RegExp(`${name} must be a whole number`),
          )
    })
  })

  describe.each(['PRIVACY_POLICY_URL', 'TERMS_URL'] as const)('%s', (name) => {
    it('has no default for any instance and treats an empty value as unset', () => {
      for (const PUBLIC_URL of ['https://self.example', 'https://app.hourmere.com']) {
        expect(loadConfig({ ...base, PUBLIC_URL })[name]).toBeUndefined()
        expect(loadConfig({ ...base, PUBLIC_URL, [name]: '' })[name]).toBeUndefined()
      }
    })

    it('accepts an operator-supplied HTTP(S) policy URL independently of the instance', () => {
      for (const value of [
        'https://operator.example/legal/privacy?lang=zh-CN#data',
        'http://localhost:4321/terms',
        `https://operator.example/${'a'.repeat(2023)}`,
      ])
        expect(loadConfig({ ...base, [name]: value })[name]).toBe(value)
    })

    it('rejects non-HTTP(S), malformed, credential-bearing and oversized URLs', () => {
      for (const value of [
        'javascript:alert(1)',
        'data:text/html,test',
        'ftp://operator.example/privacy',
        '/privacy',
        'not a url',
        'https://user@operator.example/privacy',
        'https://:secret@operator.example/privacy',
        `https://operator.example/${'a'.repeat(2024)}`,
      ])
        expect(() => loadConfig({ ...base, [name]: value })).toThrow(new RegExp(name))
    })

    it('rejects whitespace, control characters and malformed Unicode instead of normalizing them', () => {
      for (const value of [
        ' https://operator.example/privacy',
        'https://operator.example/privacy ',
        'https://operator.example/my policy',
        'https://operator.example/pri\nvacy',
        'https://operator.example/pri\tvacy',
        'https://operator.example/pri\u0000vacy',
        'https://operator.example/pri\u0085vacy',
        'https://operator.example/pri\u2028vacy',
        'https://operator.example/pri\ud800vacy',
      ])
        expect(() => loadConfig({ ...base, [name]: value })).toThrow(new RegExp(name))
    })
  })

  it('keeps private webhook targets opt-in and validates them before startup in every role', () => {
    expect(loadConfig(base).WEBHOOK_PRIVATE_TARGETS).toEqual([])
    expect(loadConfig({ ...base, WEBHOOK_PRIVATE_TARGETS: '' }).WEBHOOK_PRIVATE_TARGETS).toEqual([])
    const value = 'n8n:5678,192.168.1.0/24:8080-8081,[fd12:3456::/64]:8443'
    for (const HOURMERE_ROLE of ['all', 'web', 'worker']) {
      expect(
        loadConfig({ ...base, HOURMERE_ROLE, WEBHOOK_PRIVATE_TARGETS: value })
          .WEBHOOK_PRIVATE_TARGETS,
      ).toEqual(parseWebhookPrivateTargets(value))
      for (const WEBHOOK_PRIVATE_TARGETS of [
        'n8n',
        '0.0.0.0/0:80',
        '[::/0]:443',
        '8.8.8.8:443',
        '169.254.169.254:80',
        '100.100.100.200:80',
        '[fd00:ec2::254]:80',
        Array.from({ length: 33 }, (_, i) => `synthetic${i}:5678`).join(','),
      ])
        expect(() => loadConfig({ ...base, HOURMERE_ROLE, WEBHOOK_PRIVATE_TARGETS })).toThrow(
          /WEBHOOK_PRIVATE_TARGETS/,
        )
    }
    expect(() =>
      loadConfig({ ...base, WEBHOOK_PRIVATE_TARGETS: 'untrusted-private-value' }),
    ).not.toThrow(/untrusted-private-value/)
  })
  it('reads SSO_PRIVATE_TARGETS on its own, empty by default, and validates it in every role', () => {
    expect(loadConfig(base).SSO_PRIVATE_TARGETS).toEqual([])
    expect(loadConfig({ ...base, SSO_PRIVATE_TARGETS: '' }).SSO_PRIVATE_TARGETS).toEqual([])
    const value = 'keycloak.internal:8443,10.0.0.5:9443,[fd12::5]:443'
    for (const HOURMERE_ROLE of ['all', 'web', 'worker']) {
      const config = loadConfig({
        ...base,
        HOURMERE_ROLE,
        SSO_PRIVATE_TARGETS: value,
        SSO_OIDC_ENABLED: 'true',
        SSO_SAML_ENABLED: 'true',
      })
      expect(config.SSO_PRIVATE_TARGETS).toEqual(parseSsoPrivateTargets(value))
      // Never the webhook allowlist, in either direction.
      expect(config.WEBHOOK_PRIVATE_TARGETS).toEqual([])
      expect(
        loadConfig({ ...base, HOURMERE_ROLE, WEBHOOK_PRIVATE_TARGETS: 'keycloak.internal:8443' })
          .SSO_PRIVATE_TARGETS,
      ).toEqual([])
      for (const SSO_PRIVATE_TARGETS of [
        'keycloak.internal',
        'keycloak.internal:8443-8444',
        '10.0.0.0/8:443',
        '8.8.8.8:443',
        '169.254.169.254:80',
        '[fd00:ec2::254]:80',
        Array.from({ length: 33 }, (_, i) => `synthetic${i}:8443`).join(','),
      ])
        expect(() => loadConfig({ ...base, HOURMERE_ROLE, SSO_PRIVATE_TARGETS })).toThrow(
          /SSO_PRIVATE_TARGETS/,
        )
    }
    expect(() =>
      loadConfig({ ...base, SSO_PRIVATE_TARGETS: 'untrusted-private-value' }),
    ).not.toThrow(/untrusted-private-value/)
  })
  it('validates the optional independent SSO encryption key without exposing its value', () => {
    const key = Buffer.alloc(32, 's').toString('base64')
    expect(loadConfig({ ...base }).SSO_ENCRYPTION_KEY).toBeUndefined()
    expect(loadConfig({ ...base, SSO_ENCRYPTION_KEY: '' }).SSO_ENCRYPTION_KEY).toBeUndefined()
    expect(loadConfig({ ...base, SSO_ENCRYPTION_KEY: key }).SSO_ENCRYPTION_KEY).toBe(key)
    for (const reused of [
      { BETTER_AUTH_SECRET: key },
      { BETTER_AUTH_SECRET: Buffer.alloc(32, 's').toString() },
      { CALENDAR_ENCRYPTION_KEY: key },
      { CONFERENCE_ENCRYPTION_KEY: key },
      { WEBHOOK_ENCRYPTION_KEY: key },
      { SMS_HASH_KEY: key },
    ])
      expect(() => loadConfig({ ...base, SSO_ENCRYPTION_KEY: key, ...reused })).toThrow(
        /independent/,
      )
    expect(() => loadConfig({ ...base, SSO_ENCRYPTION_KEY: 'synthetic-invalid-key' })).toThrow(
      /SSO_ENCRYPTION_KEY/,
    )
    expect(() => loadConfig({ ...base, SSO_ENCRYPTION_KEY: 'synthetic-invalid-key' })).not.toThrow(
      /synthetic-invalid-key/,
    )
  })
  it('requires calendar encryption to be independent of authentication and webhook keys', () => {
    const key = Buffer.alloc(32, 'k').toString('base64')
    for (const reused of [
      { BETTER_AUTH_SECRET: key },
      { BETTER_AUTH_SECRET: Buffer.alloc(32, 'k').toString() },
      { WEBHOOK_ENCRYPTION_KEY: key },
    ])
      expect(() => loadConfig({ ...base, CALENDAR_ENCRYPTION_KEY: key, ...reused })).toThrow(
        /independent CALENDAR_ENCRYPTION_KEY/,
      )
    expect(loadConfig({ ...base, CALENDAR_ENCRYPTION_KEY: key }).CALENDAR_ENCRYPTION_KEY).toBe(key)
  })
  it('keeps public attribution on the hosted service independently of the instance origin', () => {
    expect(loadConfig({ ...base, PUBLIC_URL: 'https://self.example' }).HOSTED_SIGNUP_URL).toBe(
      'https://hourmere.com',
    )
    expect(loadConfig({ ...base, HOSTED_SIGNUP_URL: '' }).HOSTED_SIGNUP_URL).toBe(
      'https://hourmere.com',
    )
    expect(
      loadConfig({ ...base, HOSTED_SIGNUP_URL: 'https://hosted.example/sign-up' })
        .HOSTED_SIGNUP_URL,
    ).toBe('https://hosted.example/sign-up')
    for (const HOSTED_SIGNUP_URL of [
      'javascript:alert(1)',
      'https://user:secret@example.com',
      'https://example.com/?tracking=1',
      'https://example.com/#token',
    ])
      expect(() => loadConfig({ ...base, HOSTED_SIGNUP_URL })).toThrow(/HOSTED_SIGNUP_URL/)
  })

  it('requires an explicit public origin for an OS-assigned port and rejects invalid TCP ports', () => {
    expect(
      loadConfig({ ...base, PORT: '0', PUBLIC_URL: 'https://hourmere.example' }),
    ).toMatchObject({
      PORT: 0,
      PUBLIC_URL: 'https://hourmere.example',
    })
    expect(() => loadConfig({ ...base, PORT: '0' })).toThrow(/PUBLIC_URL/)
    for (const PORT of ['-1', '65536', '0.5', '', ' '])
      expect(() => loadConfig({ ...base, PORT, PUBLIC_URL: 'https://hourmere.example' })).toThrow(
        /PORT/,
      )
  })
  it('keeps automatic Meet opt-in and requires Google Calendar write configuration', () => {
    expect(loadConfig(base).GOOGLE_MEET_ENABLED).toBe(false)
    expect(loadConfig({ ...base, GOOGLE_MEET_ENABLED: '' }).GOOGLE_MEET_ENABLED).toBe(false)
    expect(() => loadConfig({ ...base, GOOGLE_MEET_ENABLED: 'yes' })).toThrow(/GOOGLE_MEET_ENABLED/)
    expect(() => loadConfig({ ...base, GOOGLE_MEET_ENABLED: 'true' })).toThrow(/Google Meet/)
    expect(
      loadConfig({
        ...base,
        GOOGLE_MEET_ENABLED: 'true',
        GOOGLE_CALENDAR_CLIENT_ID: 'synthetic-client',
        GOOGLE_CALENDAR_CLIENT_SECRET: 'synthetic-secret',
        CALENDAR_ENCRYPTION_KEY: Buffer.alloc(32, 8).toString('base64'),
      }).GOOGLE_MEET_ENABLED,
    ).toBe(true)
  })
  it('keeps webhooks off and requires an independent well-formed encryption key when enabled', () => {
    expect(loadConfig(base).WEBHOOKS_ENABLED).toBe(false)
    expect(() => loadConfig({ ...base, WEBHOOKS_ENABLED: 'true' })).toThrow(
      /WEBHOOK_ENCRYPTION_KEY/,
    )
    expect(() => loadConfig({ ...base, WEBHOOK_ENCRYPTION_KEY: 'synthetic-invalid-key' })).toThrow(
      /32 random bytes/,
    )
    expect(() =>
      loadConfig({ ...base, WEBHOOK_ENCRYPTION_KEY: 'synthetic-invalid-key' }),
    ).not.toThrow(/synthetic-invalid-key/)
    expect(
      loadConfig({
        ...base,
        WEBHOOKS_ENABLED: 'true',
        WEBHOOK_ENCRYPTION_KEY: Buffer.alloc(32, 3).toString('base64'),
      }).WEBHOOKS_ENABLED,
    ).toBe(true)
  })

  it('defaults embedding off and accepts only bounded exact secure origins', () => {
    expect(loadConfig(base).EMBED_ALLOWED_ORIGINS).toEqual([])
    expect(
      loadConfig({
        ...base,
        EMBED_ALLOWED_ORIGINS:
          'https://www.example.com, https://www.example.com/,http://localhost:5001',
      }).EMBED_ALLOWED_ORIGINS,
    ).toEqual(['https://www.example.com', 'http://localhost:5001'])
    for (const EMBED_ALLOWED_ORIGINS of [
      '*',
      'null',
      'https://*.example.com',
      'https://%2a',
      'https://%2A.example.invalid',
      'https://＊.example.invalid',
      'http://example.com',
      'https://example.com/path',
      'https://user:secret@example.com',
      Array.from({ length: 33 }, (_, i) => `https://a${i}.example.com`).join(','),
    ])
      expect(() => loadConfig({ ...base, EMBED_ALLOWED_ORIGINS })).toThrow(/EMBED_ALLOWED_ORIGINS/)
    expect(() =>
      loadConfig({
        ...base,
        PUBLIC_URL: 'http://192.168.1.1',
        EMBED_ALLOWED_ORIGINS: 'https://example.com',
      }),
    ).toThrow(/Embedding requires/)
  })
  it('keeps MCP OAuth opt-in and requires a secure canonical origin when enabled', () => {
    expect(loadConfig(base).MCP_OAUTH_ENABLED).toBe(false)
    expect(loadConfig({ ...base, MCP_OAUTH_ENABLED: '' }).MCP_OAUTH_ENABLED).toBe(false)
    for (const PUBLIC_URL of [
      'https://hourmere.example.com',
      'http://localhost:4197',
      'http://127.0.0.1:4197',
      'http://[::1]:4197',
    ])
      expect(loadConfig({ ...base, MCP_OAUTH_ENABLED: 'true', PUBLIC_URL }).MCP_OAUTH_ENABLED).toBe(
        true,
      )
    expect(() =>
      loadConfig({ ...base, MCP_OAUTH_ENABLED: 'true', PUBLIC_URL: 'http://192.168.1.1' }),
    ).toThrow(/MCP OAuth requires HTTPS/)
    expect(loadConfig({ ...base, PUBLIC_URL: 'http://192.168.1.1' }).MCP_OAUTH_ENABLED).toBe(false)
    expect(() => loadConfig({ ...base, MCP_OAUTH_ENABLED: 'yes' })).toThrow(/MCP_OAUTH_ENABLED/)
  })
  it.each(['GOOGLE', 'MICROSOFT'] as const)(
    'configures %s calendar OAuth independently of sign-in and requires encryption',
    (provider) => {
      const name = provider === 'GOOGLE' ? 'Google' : 'Microsoft'
      const calendar = {
        [`${provider}_CALENDAR_CLIENT_ID`]: 'calendar-client',
        [`${provider}_CALENDAR_CLIENT_SECRET`]: 'calendar-secret',
        CALENDAR_ENCRYPTION_KEY: Buffer.alloc(32, 8).toString('base64'),
      }
      expect(loadConfig({ ...base, ...calendar }).socialProviders).toEqual({})
      for (const missing of Object.keys(calendar)) {
        expect(() => loadConfig({ ...base, ...calendar, [missing]: '' })).toThrow(
          new RegExp(`${name} Calendar requires`),
        )
      }
      expect(() =>
        loadConfig({ ...base, ...calendar, PUBLIC_URL: 'http://app.example.com' }),
      ).toThrow(/requires HTTPS/)
      expect(() =>
        loadConfig({ ...base, ...calendar, CALENDAR_ENCRYPTION_KEY: 'private-invalid-value' }),
      ).toThrow(/32 random bytes/)
      expect(() =>
        loadConfig({ ...base, ...calendar, CALENDAR_ENCRYPTION_KEY: 'private-invalid-value' }),
      ).not.toThrow(/private-invalid-value/)
      expect(
        loadConfig({
          ...base,
          [`${provider}_CALENDAR_CLIENT_ID`]: '',
          [`${provider}_CALENDAR_CLIENT_SECRET`]: '',
          CALENDAR_ENCRYPTION_KEY: '',
        })[`${provider}_CALENDAR_CLIENT_ID`],
      ).toBeUndefined()
    },
  )
  it('accepts the minimal configuration', () => {
    const c = loadConfig(base)
    expect(c.PUBLIC_URL).toBe('http://localhost:3000')
    expect(c.SMTP_URL).toBeUndefined()
    expect(c.socialProviders).toEqual({})
  })

  it('requires BETTER_AUTH_SECRET and says how to make one', () => {
    expect(() => loadConfig({ DATABASE_URL: base.DATABASE_URL })).toThrow(
      /BETTER_AUTH_SECRET is required.*openssl rand -base64 32/,
    )
  })

  it('rejects a BETTER_AUTH_SECRET with fewer than 32 non-whitespace characters', () => {
    for (const secret of ['a'.repeat(31), `${' '.repeat(40)}short`, `${'ab \t'.repeat(15)}`]) {
      expect(() => loadConfig({ ...base, BETTER_AUTH_SECRET: secret }), secret).toThrow(
        /BETTER_AUTH_SECRET must have at least 32 non-whitespace characters/,
      )
    }
  })

  it('treats empty variables (as docker compose passes them) as unset', () => {
    const c = loadConfig({
      ...base,
      SMTP_URL: '',
      MAIL_FROM: '',
      GOOGLE_CLIENT_ID: '',
      GOOGLE_CLIENT_SECRET: '',
    })
    expect(c.SMTP_URL).toBeUndefined()
    expect(c.socialProviders).toEqual({})
  })

  it('uses PUBLIC_URL as an origin and rejects paths', () => {
    expect(loadConfig({ ...base, PUBLIC_URL: 'https://cal.example.com/' }).PUBLIC_URL).toBe(
      'https://cal.example.com',
    )
    expect(() => loadConfig({ ...base, PUBLIC_URL: 'https://example.com/hourmere' })).toThrow(
      /PUBLIC_URL must not have a path/,
    )
    expect(() => loadConfig({ ...base, PUBLIC_URL: 'ftp://example.com' })).toThrow(/PUBLIC_URL/)
  })

  it('needs MAIL_FROM with SMTP_URL and only accepts smtp(s) URLs', () => {
    const smtp = { ...base, SMTP_URL: 'smtps://resend:re_123@smtp.resend.com:465' }
    expect(() => loadConfig(smtp)).toThrow(/MAIL_FROM is required/)
    expect(loadConfig({ ...smtp, MAIL_FROM: 'Hourmere <hi@example.com>' }).SMTP_URL).toBe(
      smtp.SMTP_URL,
    )
    for (const bad of [
      'https://smtp.example.com',
      'smtp:',
      'smtp://',
      'smtp:smtp.example.com',
      'smtps://u:p@smtp.example.com/inbox',
      'smtps://u:p@smtp.example.com#frag',
    ]) {
      expect(() => loadConfig({ ...base, SMTP_URL: bad, MAIL_FROM: 'a@example.com' }), bad).toThrow(
        /SMTP_URL must look like/,
      )
    }
    expect(
      loadConfig({ ...base, SMTP_URL: 'smtp://relay:25/?pool=true', MAIL_FROM: 'a@example.com' })
        .SMTP_URL,
    ).toBe('smtp://relay:25/?pool=true')
  })

  it('parses TRUSTED_PROXIES and rejects entries that are not IPs or CIDR ranges', () => {
    expect(loadConfig(base).trustedProxies).toEqual([])
    expect(
      loadConfig({ ...base, TRUSTED_PROXIES: ' 172.16.0.0/12, 10.0.0.5 ,' }).trustedProxies,
    ).toEqual(['172.16.0.0/12', '10.0.0.5'])
    expect(() => loadConfig({ ...base, TRUSTED_PROXIES: 'proxy.internal' })).toThrow(
      /TRUSTED_PROXIES must be comma-separated IP addresses or CIDR ranges/,
    )
  })

  it('runs everything in one process unless HOURMERE_ROLE says otherwise', () => {
    expect(loadConfig(base).HOURMERE_ROLE).toBe('all')
    expect(loadConfig({ ...base, HOURMERE_ROLE: '' }).HOURMERE_ROLE).toBe('all')
    expect(loadConfig({ ...base, HOURMERE_ROLE: 'web' }).HOURMERE_ROLE).toBe('web')
    expect(loadConfig({ ...base, HOURMERE_ROLE: 'worker' }).HOURMERE_ROLE).toBe('worker')
    for (const bad of ['Worker', 'api', 'web,worker']) {
      expect(() => loadConfig({ ...base, HOURMERE_ROLE: bad }), bad).toThrow(
        /HOURMERE_ROLE must be all, web or worker/,
      )
    }
  })

  it('takes the HSTS max-age in seconds, a year unless set', () => {
    expect(loadConfig(base).HSTS_MAX_AGE).toBe(31_536_000)
    expect(loadConfig({ ...base, HSTS_MAX_AGE: '' }).HSTS_MAX_AGE).toBe(31_536_000)
    expect(loadConfig({ ...base, HSTS_MAX_AGE: '15768000' }).HSTS_MAX_AGE).toBe(15_768_000)
    expect(loadConfig({ ...base, HSTS_MAX_AGE: '0' }).HSTS_MAX_AGE).toBe(0)
    for (const bad of ['-1', '1.5', '1y', 'off']) {
      expect(() => loadConfig({ ...base, HSTS_MAX_AGE: bad }), bad).toThrow(
        /HSTS_MAX_AGE must be a whole number of seconds/,
      )
    }
  })

  it('takes HTTP timeouts in whole seconds and passes them on in milliseconds', () => {
    const defaults = { headers: 20_000, request: 60_000, keepAlive: 125_000 }
    expect(loadConfig(base).httpTimeouts).toEqual(defaults)
    expect(
      loadConfig({
        ...base,
        HTTP_HEADERS_TIMEOUT: '',
        HTTP_REQUEST_TIMEOUT: '',
        HTTP_KEEP_ALIVE_TIMEOUT: '',
      }).httpTimeouts,
    ).toEqual(defaults)
    expect(
      loadConfig({
        ...base,
        HTTP_HEADERS_TIMEOUT: '10',
        HTTP_REQUEST_TIMEOUT: '120',
        HTTP_KEEP_ALIVE_TIMEOUT: '180',
      }).httpTimeouts,
    ).toEqual({ headers: 10_000, request: 120_000, keepAlive: 180_000 })
    // Keep-alive is independent of the other two: idling is not part of a request.
    expect(
      loadConfig({ ...base, HTTP_HEADERS_TIMEOUT: '5', HTTP_REQUEST_TIMEOUT: '5' }).httpTimeouts
        .keepAlive,
    ).toBe(125_000)
    // Milliseconds by mistake, fractions, zero (which would turn Node's timeout off).
    for (const bad of ['60000', '0.5', '0', '-5', '1m']) {
      expect(() => loadConfig({ ...base, HTTP_REQUEST_TIMEOUT: bad }), bad).toThrow(
        /HTTP_REQUEST_TIMEOUT must be a whole number of seconds from 1 to 3600/,
      )
    }
    expect(() => loadConfig({ ...base, HTTP_KEEP_ALIVE_TIMEOUT: '0' })).toThrow(
      /HTTP_KEEP_ALIVE_TIMEOUT must be a whole number of seconds/,
    )
    // Node refuses a headers timeout longer than the request timeout.
    expect(() =>
      loadConfig({ ...base, HTTP_HEADERS_TIMEOUT: '30', HTTP_REQUEST_TIMEOUT: '20' }),
    ).toThrow(/HTTP_HEADERS_TIMEOUT must not be longer than HTTP_REQUEST_TIMEOUT/)
    expect(
      loadConfig({ ...base, HTTP_HEADERS_TIMEOUT: '20', HTTP_REQUEST_TIMEOUT: '20' }).httpTimeouts
        .request,
    ).toBe(20_000)
  })

  it('takes the database connection timeout in whole seconds, 10 unless set', () => {
    expect(loadConfig(base).databaseConnectionTimeout).toBe(10_000)
    expect(loadConfig({ ...base, DATABASE_CONNECTION_TIMEOUT: '' }).databaseConnectionTimeout).toBe(
      10_000,
    )
    expect(
      loadConfig({ ...base, DATABASE_CONNECTION_TIMEOUT: '30' }).databaseConnectionTimeout,
    ).toBe(30_000)
    // Zero would turn the limit off and let an exhausted pool queue requests forever.
    for (const bad of ['0', '10000', '0.5', '-1', '10s']) {
      expect(() => loadConfig({ ...base, DATABASE_CONNECTION_TIMEOUT: bad }), bad).toThrow(
        /DATABASE_CONNECTION_TIMEOUT must be a whole number of seconds from 1 to 3600/,
      )
    }
  })

  describe('sign-up', () => {
    it('defaults to first-user, also when compose passes the variables empty', () => {
      const policy = { mode: 'first-user', allowedDomains: [] }
      expect(loadConfig(base).signup).toEqual(policy)
      expect(loadConfig({ ...base, SIGNUP: '', SIGNUP_ALLOWED_DOMAINS: '' }).signup).toEqual(policy)
    })

    it('accepts each mode and normalizes the domain list', () => {
      expect(loadConfig({ ...base, SIGNUP: 'open' }).signup).toEqual({
        mode: 'open',
        allowedDomains: [],
      })
      expect(
        loadConfig({
          ...base,
          SIGNUP: 'closed',
          SIGNUP_ALLOWED_DOMAINS: ' Example.COM, team.example.org ,',
        }).signup,
      ).toEqual({ mode: 'closed', allowedDomains: ['example.com', 'team.example.org'] })
      expect(
        loadConfig({ ...base, SIGNUP: 'first-user', SIGNUP_ALLOWED_DOMAINS: 'xn--bcher-kva.de' })
          .signup.allowedDomains,
      ).toEqual(['xn--bcher-kva.de'])
    })

    it('rejects an unknown mode', () => {
      for (const mode of ['Open', 'invite', 'first_user', 'none']) {
        expect(() => loadConfig({ ...base, SIGNUP: mode }), mode).toThrow(
          /SIGNUP must be open, first-user or closed/,
        )
      }
    })

    it('rejects anything but plain email domains', () => {
      for (const domains of [
        '@example.com',
        '*.example.com',
        'user@example.com',
        'example',
        'example.com/x',
        'exa mple.com',
        'example.com;evil.com',
        'bücher.de',
        '-c search_path=public',
      ]) {
        expect(
          () => loadConfig({ ...base, SIGNUP: 'closed', SIGNUP_ALLOWED_DOMAINS: domains }),
          domains,
        ).toThrow(/SIGNUP_ALLOWED_DOMAINS must be comma-separated email domains/)
      }
    })

    it('rejects allowed domains with SIGNUP=open, where they would not restrict anything', () => {
      expect(() =>
        loadConfig({ ...base, SIGNUP: 'open', SIGNUP_ALLOWED_DOMAINS: 'example.com' }),
      ).toThrow(/SIGNUP_ALLOWED_DOMAINS has no effect with SIGNUP=open/)
    })
  })

  describe('social sign-in', () => {
    it('enables a provider when both its client id and secret are set', () => {
      const c = loadConfig({
        ...base,
        GOOGLE_CLIENT_ID: 'g-id',
        GOOGLE_CLIENT_SECRET: 'g-secret',
        MICROSOFT_CLIENT_ID: 'm-id',
        MICROSOFT_CLIENT_SECRET: 'm-secret',
      })
      expect(c.socialProviders).toEqual({
        google: { clientId: 'g-id', clientSecret: 'g-secret' },
        microsoft: { clientId: 'm-id', clientSecret: 'm-secret' },
      })
    })

    it('rejects half a provider configuration', () => {
      expect(() => loadConfig({ ...base, GOOGLE_CLIENT_ID: 'g-id' })).toThrow(
        /set both GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET/,
      )
      expect(() => loadConfig({ ...base, MICROSOFT_CLIENT_SECRET: 'm-secret' })).toThrow(
        /MICROSOFT_CLIENT_ID/,
      )
    })
  })
})

describe('CalDAV operator outbound policy', () => {
  it.each(['web', 'worker', 'all'])(
    'uses separate bounded trust configuration for %s',
    (HOURMERE_ROLE) => {
      const defaults = loadConfig({ ...base, HOURMERE_ROLE })
      expect(defaults.CALDAV_PRIVATE_TARGETS).toEqual([])
      expect(defaults.CALDAV_ALLOWED_ORIGINS).toEqual([])
      const configured = loadConfig({
        ...base,
        HOURMERE_ROLE,
        CALDAV_ALLOWED_ORIGINS: 'https://p01-caldav.icloud.com,https://p01-caldav.icloud.com/',
        CALDAV_PRIVATE_TARGETS: 'nextcloud.internal:443',
      })
      expect(configured.CALDAV_ALLOWED_ORIGINS).toEqual(['https://p01-caldav.icloud.com'])
      expect(configured.CALDAV_PRIVATE_TARGETS).toEqual(
        parseWebhookPrivateTargets('nextcloud.internal:443'),
      )
      expect(configured.WEBHOOK_PRIVATE_TARGETS).toEqual([])
      for (const value of [
        'http://example.com',
        'https://*.icloud.com',
        'https://example.com/path',
        'https://user:password@example.com',
        'https://example.com/?secret=value',
        'https://example.com/#fragment',
        Array(33).fill('https://example.com').join(','),
      ]) {
        expect(() => loadConfig({ ...base, HOURMERE_ROLE, CALDAV_ALLOWED_ORIGINS: value })).toThrow(
          /CALDAV_ALLOWED_ORIGINS/,
        )
      }
      expect(() => loadConfig({ ...base, CALDAV_PRIVATE_TARGETS: '169.254.169.254:443' })).toThrow(
        /CALDAV_PRIVATE_TARGETS/,
      )
    },
  )
})
