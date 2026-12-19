import { EMAIL_DOMAIN, SIGNUP_MODES, type SignupPolicy } from '@hourmere/auth'
import { calendarEncryptionKey } from '@hourmere/calendars'
import { conferenceEncryptionKey } from '@hourmere/conferences'
import { embedOrigin } from '@hourmere/core/embed'
import type { EntitlementPlan } from '@hourmere/core/entitlements'
import { DEFAULT_CONNECTION_TIMEOUT_MS } from '@hourmere/db'
import { parseSsoPrivateTargets } from '@hourmere/outbound/sso-private-targets'
import { isSingleLineText } from '@hourmere/scheduling/text'
import { parseWebhookPrivateTargets } from '@hourmere/webhooks'
import { z } from 'zod'
import { bookingDomainName, publicDnsName } from './booking-domain-name.ts'
import { isTrustedProxyEntry } from './client-ip.ts'
import { hostFeedbackConfiguration, hostMailConfiguration } from './host-mail-sender.ts'
import { DEFAULT_HTTP_TIMEOUTS, type HttpTimeouts } from './http-timeouts.ts'
import { DEFAULT_HSTS_MAX_AGE } from './security-headers.ts'
import { resolveSmsSecretFiles, smsConfigSchema, validateSmsConfig } from './sms-config.ts'
import { loadStripeConfig, type StripeConfig } from './stripe-config.ts'

// docker compose passes unset optional variables as empty strings.
const optional = <T extends z.ZodType>(schema: T) =>
  z.preprocess((v) => (v === '' ? undefined : v), schema.optional())

// Check the raw Cloud environment before loading any provider credentials. Signup
// and host notes have different self-hosted defaults, so require explicit values.
const cloudOff = optional(z.literal('false'))
const cloudEmpty = z.literal('', { error: 'Must be empty or unset in Cloud' }).optional()
const cloudProfile = z.object({
  CLOUD_DEFAULT_PLAN: z.enum(['free', 'pro', 'team']),
  SIGNUP: z.literal('open'),
  SIGNUP_ALLOWED_DOMAINS: cloudEmpty,
  FOLLOW_UP_HOST_NOTES_ENABLED: z.literal('false'),
  CLOUD_WORKFLOW_TEMPLATES_ENABLED: optional(z.enum(['true', 'false'])),
  WEBHOOK_PRIVATE_TARGETS: cloudEmpty,
  SSO_PRIVATE_TARGETS: cloudEmpty,
  CALDAV_PRIVATE_TARGETS: cloudEmpty,
  SMS_PROVIDER: cloudEmpty,
  PAID_BOOKINGS_ENABLED: cloudOff,
  CALENDAR_REPLIES_ENABLED: cloudOff,
  CALENDAR_REPLY_RSVP_TRUE: cloudOff,
  // Guard against a mistaken opt-in. This does not enable a production switch.
  CUSTOM_ROLES_ENABLED: cloudOff,
})

export const scimProvisioningEnabled = optional(
  z.enum(['true', '1', 'on', 'false', '0', 'off'], {
    error: 'SCIM_PROVISIONING_ENABLED must be true, 1, on, false, 0, off or empty',
  }),
).transform((value) => value === undefined || value === 'true' || value === '1' || value === 'on')

const emailLimit = (name: string, fallback: number, minimum: number) => {
  const error = `${name} must be a whole number from ${minimum} to 2147483647`
  return z.preprocess(
    (value) =>
      value === ''
        ? undefined
        : typeof value === 'string' && value.trim() === ''
          ? Number.NaN
          : value,
    z.coerce
      .number({ error })
      .int({ error })
      .min(minimum, { error })
      .max(2147483647, { error })
      .default(fallback),
  )
}

// A whole number of seconds from 1 to an hour; the cap catches milliseconds given by mistake.
const timeoutSeconds = (name: string, defaultMs: number) => {
  const error = `${name} must be a whole number of seconds from 1 to 3600`
  return z.preprocess(
    (v) => (v === '' ? undefined : v),
    z.coerce
      .number({ error })
      .int({ error })
      .min(1, { error })
      .max(3600, { error })
      .default(defaultMs / 1000),
  )
}

const BOOKING_EXPORT_LIMIT_FORMAT =
  'BOOKING_EXPORT_MAX_CONCURRENT must be a whole number from 1 to 8'

const AUDIT_LOG_RETENTION_FORMAT =
  'AUDIT_LOG_RETENTION_DAYS must be forever or a whole number of days from 30 to 3650'

const HSTS_MAX_AGE_FORMAT = 'HSTS_MAX_AGE must be a whole number of seconds (0 or more)'

const SMTP_URL_FORMAT =
  'SMTP_URL must look like smtps://user:password@host:465 or smtp://user:password@host:587, with no path (percent-encode special characters in the password)'

const mailWebhookSecret = optional(
  z.string().regex(/^[\x21-\x7e]{16,1024}$/, {
    error: 'MAIL_WEBHOOK_SECRET must contain 16 to 1024 printable characters without whitespace',
  }),
)

const mailSuppressionAdminToken = optional(
  z.string().regex(/^[A-Za-z0-9_-]{32,128}$/, {
    error: 'MAIL_SUPPRESSION_ADMIN_TOKEN must contain 32 to 128 URL-safe characters',
  }),
)

export const CALENDAR_REPLY_MAX_BODY_BYTES = 1024 * 1024

const calendarReplyLimit = (name: string, fallback: number) =>
  optional(
    z
      .string()
      .regex(/^\d+$/, `${name} must be a positive whole number`)
      .transform(Number)
      .refine(
        (value) => Number.isSafeInteger(value) && value > 0,
        `${name} must be a positive safe integer`,
      ),
  ).transform((value) => value ?? fallback)

const calendarReplySecret = (name: string) =>
  optional(
    z.string().regex(/^[\x21-\x7e]{32,1024}$/, {
      error: `${name} must contain 32 to 1024 printable ASCII characters without whitespace`,
    }),
  )

const calendarReplyFlag = (name: string) =>
  optional(z.enum(['true', 'false'], { error: `${name} must be true, false or empty` })).transform(
    (value) => value === 'true',
  )

// Policy links describe this instance's operator, so self-hosted installations have no default.
const policyUrl = (name: string) =>
  optional(
    z
      .string()
      .max(2048, `${name} must be at most 2048 characters`)
      .refine((value) => isSingleLineText(value) && !/\s/u.test(value), {
        error: `${name} must not contain whitespace or control characters`,
      })
      .pipe(z.url({ protocol: /^https?$/, error: `${name} must be an HTTP(S) URL` }))
      .refine(
        (value) => URL.canParse(value) && !new URL(value).username && !new URL(value).password,
        { error: `${name} must not contain credentials` },
      ),
  )

const schema = z
  .object({
    ...smsConfigSchema.shape,
    DATABASE_URL: z
      .string()
      .min(1, 'DATABASE_URL is required')
      .refine((v) => URL.canParse(v), {
        message:
          'DATABASE_URL is not a valid URL (percent-encode special characters in the password, or leave the password out and set PGPASSWORD)',
      }),
    // How long a request waits for a database connection before it is answered 503.
    DATABASE_CONNECTION_TIMEOUT: timeoutSeconds(
      'DATABASE_CONNECTION_TIMEOUT',
      DEFAULT_CONNECTION_TIMEOUT_MS,
    ),
    TEAM_PUBLIC_HOME_ORGANIZATION_IDS: optional(z.string()).transform((value, ctx) => {
      const ids =
        value
          ?.split(',')
          .map((id) => id.trim())
          .filter(Boolean) ?? []
      const uuid = z.uuid()
      if (ids.length > 256 || ids.some((id) => !uuid.safeParse(id).success)) {
        ctx.addIssue({
          code: 'custom',
          message: 'TEAM_PUBLIC_HOME_ORGANIZATION_IDS must be at most 256 comma-separated UUIDs',
        })
        return z.NEVER
      }
      return [...new Set(ids.map((id) => id.toLowerCase()))]
    }),
    CUSTOM_DOMAINS_ENABLED: optional(z.enum(['true', 'false'])).transform((v) => v === 'true'),
    CUSTOM_DOMAINS_TARGET: optional(
      z.string().refine(publicDnsName, 'Expected a bare public DNS hostname').toLowerCase(),
    ),
    CUSTOM_DOMAINS_HELD_NAMES: optional(
      z
        .string()
        .max(16384)
        .transform((list) => list.split(',').map((name) => name.trim()))
        .refine(
          (names) => names.every((name) => bookingDomainName(name, [])),
          'Expected exact booking hostnames',
        )
        .transform((names) => [...new Set(names.map((name) => name.toLowerCase()))]),
    ).transform((names) => names ?? []),
    CUSTOM_DOMAINS_RESERVED_ZONES: optional(
      z
        .string()
        .max(16384)
        .transform((list) => list.split(',').map((zone) => zone.trim()))
        .refine((zones) => zones.every(publicDnsName), 'Expected comma-separated public DNS names')
        .transform((zones) => zones.map((zone) => zone.toLowerCase())),
    ).transform((zones) => zones ?? []),
    EMBED_ALLOWED_ORIGINS: optional(
      z
        .string()
        .max(16384)
        .transform((s) =>
          s
            .split(',')
            .map((v) => v.trim())
            .filter(Boolean),
        )
        .refine((list) => list.length <= 32 && list.every((v) => embedOrigin(v) !== undefined), {
          error:
            'EMBED_ALLOWED_ORIGINS must contain at most 32 exact HTTPS origins (loopback HTTP is allowed); no wildcards or paths',
        })
        .transform((list) => [...new Set(list.map((v) => embedOrigin(v) as string))]),
    ).transform((v) => v ?? []),
    ZOOM_MEETINGS_ENABLED: optional(z.enum(['true', 'false'])).transform((v) => v === 'true'),
    GOOGLE_MEET_ENABLED: optional(z.enum(['true', 'false'])).transform((v) => v === 'true'),
    WEBHOOKS_ENABLED: optional(z.enum(['true', 'false'])).transform((v) => v === 'true'),
    CALDAV_PRIVATE_TARGETS: optional(z.string()).transform((value, ctx) => {
      try {
        return parseWebhookPrivateTargets(value)
      } catch {
        ctx.addIssue({
          code: 'custom',
          message:
            'CALDAV_PRIVATE_TARGETS requires exact private host:port or IP/CIDR:port entries; metadata and link-local targets are forbidden',
        })
        return z.NEVER
      }
    }),
    CALDAV_ALLOWED_ORIGINS: optional(z.string().max(16384)).transform((value, ctx) => {
      const origins = value ? value.split(',').map((v) => v.trim()) : []
      if (
        origins.length > 32 ||
        origins.some((origin) => {
          try {
            const url = new URL(origin)
            return (
              url.protocol !== 'https:' ||
              !!url.username ||
              !!url.password ||
              url.pathname !== '/' ||
              !!url.search ||
              !!url.hash ||
              origin.includes('*')
            )
          } catch {
            return true
          }
        })
      ) {
        ctx.addIssue({
          code: 'custom',
          message:
            'CALDAV_ALLOWED_ORIGINS requires at most 32 exact HTTPS origins without credentials, paths, queries or wildcards',
        })
        return z.NEVER
      }
      return [...new Set(origins.map((origin) => new URL(origin).origin))]
    }),
    WEBHOOK_PRIVATE_TARGETS: optional(z.string()).transform((value, ctx) => {
      try {
        return parseWebhookPrivateTargets(value)
      } catch {
        ctx.addIssue({
          code: 'custom',
          message:
            'WEBHOOK_PRIVATE_TARGETS must contain at most 32 exact private host:port or IP/CIDR:port[-port] entries; IPv6 requires brackets; public, metadata and link-local addresses are forbidden',
        })
        return z.NEVER
      }
    }),
    // Operator-only SSO destinations. Independent of the webhook allowlist and team settings.
    SSO_PRIVATE_TARGETS: optional(z.string()).transform((value, ctx) => {
      try {
        return parseSsoPrivateTargets(value)
      } catch {
        ctx.addIssue({
          code: 'custom',
          message:
            'SSO_PRIVATE_TARGETS must contain at most 32 exact host:port entries (one port each, no CIDR or ranges); IPv6 requires brackets; an IP must be private or loopback, never metadata or link-local',
        })
        return z.NEVER
      }
    }),
    WEBHOOK_ENCRYPTION_KEY: optional(
      z.string().refine(
        (value) => {
          const bytes = Buffer.from(value, 'base64')
          return bytes.length === 32 && bytes.toString('base64') === value
        },
        { error: 'WEBHOOK_ENCRYPTION_KEY must be 32 random bytes encoded as base64' },
      ),
    ),
    SCIM_PROVISIONING_ENABLED: scimProvisioningEnabled,
    DELETION_EXCLUSION_DIRECTORY: optional(z.string().min(1)),
    ACCOUNT_DELETION_ENABLED: optional(
      z.enum(['true', 'false'], { error: 'ACCOUNT_DELETION_ENABLED must be true, false or empty' }),
    ).transform((value) => value === 'true'),
    TEAM_OWNERSHIP_TRANSFER_ENABLED: optional(
      z.enum(['true', 'false'], {
        error: 'TEAM_OWNERSHIP_TRANSFER_ENABLED must be true, false or empty',
      }),
    ).transform((value) => value === 'true'),
    // Organization single sign-on. Empty or unset leaves the protocol on.
    SSO_OIDC_ENABLED: optional(
      z.enum(['true', 'false'], { error: 'SSO_OIDC_ENABLED must be true, false or empty' }),
    ).transform((value) => value !== 'false'),
    SSO_SAML_ENABLED: optional(
      z.enum(['true', 'false'], { error: 'SSO_SAML_ENABLED must be true, false or empty' }),
    ).transform((value) => value !== 'false'),
    MCP_OAUTH_ENABLED: optional(z.enum(['true', 'false'])).transform((v) => v === 'true'),
    PORT: z.preprocess(
      (value) => (typeof value === 'string' && value.trim() === '' ? Number.NaN : value),
      z.coerce.number().int().min(0).max(65535).default(3000),
    ),
    // Where people reach Hourmere: sign-in links, OAuth redirects and cookies are built from it.
    PUBLIC_URL: optional(
      z
        .url({ protocol: /^https?$/, error: 'PUBLIC_URL must be an http(s) URL' })
        .refine((v) => new URL(v).pathname === '/' && !new URL(v).search, {
          error: 'PUBLIC_URL must not have a path: Hourmere is served at the root of its domain',
        }),
    ),
    // Browser continuation only; this does not enable server-side requests to these hosts.
    SUCCESS_REDIRECT_ALLOW_IP_HOSTS: optional(z.enum(['true', 'false'])).transform(
      (value) => value === 'true',
    ),
    HOURMERE_DEPLOYMENT: optional(z.enum(['self-hosted', 'cloud'])).transform(
      (mode) => mode ?? 'self-hosted',
    ),
    // Public attribution points to the hosted service, independently of this instance.
    HOSTED_SIGNUP_URL: optional(
      z.url({ protocol: /^https?$/ }).refine(
        (value) => {
          const url = new URL(value)
          return !url.username && !url.password && !url.search && !url.hash
        },
        {
          error: 'HOSTED_SIGNUP_URL must be an HTTP(S) URL without credentials, query or fragment',
        },
      ),
    ).transform((value) => value ?? 'https://hourmere.com'),
    PRIVACY_POLICY_URL: policyUrl('PRIVACY_POLICY_URL'),
    TERMS_URL: policyUrl('TERMS_URL'),
    BETTER_AUTH_SECRET: z
      .string({
        error:
          'BETTER_AUTH_SECRET is required: a random string of at least 32 characters, e.g. the output of `openssl rand -base64 32`',
      })
      // Whitespace does not count: a padded short secret is still short.
      .refine((v) => v.replace(/\s/g, '').length >= 32, {
        error:
          'BETTER_AUTH_SECRET must have at least 32 non-whitespace characters; generate one with `openssl rand -base64 32`',
      }),
    // Without SMTP, emails (including sign-in links) are written to the server log.
    SMTP_URL: optional(
      z.url({ protocol: /^smtps?$/, error: SMTP_URL_FORMAT }).refine(
        (v) => {
          const u = new URL(v)
          return u.hostname !== '' && (u.pathname === '' || u.pathname === '/') && !u.hash
        },
        { error: SMTP_URL_FORMAT },
      ),
    ),
    MAIL_FROM: optional(z.string()),
    MAIL_WEBHOOK_SECRET: mailWebhookSecret,
    MAIL_SUPPRESSION_ADMIN_TOKEN: mailSuppressionAdminToken,
    CALENDAR_REPLIES_ENABLED: calendarReplyFlag('CALENDAR_REPLIES_ENABLED'),
    CALENDAR_REPLY_DOMAIN: optional(
      z
        .string()
        .max(253, 'CALENDAR_REPLY_DOMAIN must be a bare email domain')
        .regex(
          /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i,
          {
            error: 'CALENDAR_REPLY_DOMAIN must be a bare email domain',
          },
        )
        .toLowerCase(),
    ),
    CALENDAR_REPLY_LOCAL_PART: optional(
      z
        .string()
        // Reserve one octet for '+' and 26 for the 128-bit base32 routing token.
        .max(37, 'CALENDAR_REPLY_LOCAL_PART must be at most 37 characters')
        .regex(/^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/i, {
          error: 'CALENDAR_REPLY_LOCAL_PART must be a mailbox local part',
        }),
    ).transform((value) => value ?? 'rsvp'),
    CALENDAR_REPLY_INGRESS_SECRET: calendarReplySecret('CALENDAR_REPLY_INGRESS_SECRET'),
    CALENDAR_REPLY_INGRESS_SECRET_PREVIOUS: calendarReplySecret(
      'CALENDAR_REPLY_INGRESS_SECRET_PREVIOUS',
    ),
    CALENDAR_REPLY_TRUSTED_AUTHSERV_ID: optional(
      z.string().refine((value) => isSingleLineText(value) && !/\s/u.test(value), {
        error:
          'CALENDAR_REPLY_TRUSTED_AUTHSERV_ID must be a nonempty identifier without whitespace',
      }),
    ),
    CALENDAR_REPLY_MAX_BYTES: optional(
      z
        .string()
        .regex(/^[0-9]+$/, 'CALENDAR_REPLY_MAX_BYTES must be a whole number of bytes')
        .transform(Number)
        .pipe(
          z
            .int()
            .min(1, 'CALENDAR_REPLY_MAX_BYTES must be at least 1')
            .max(
              CALENDAR_REPLY_MAX_BODY_BYTES,
              `CALENDAR_REPLY_MAX_BYTES must be at most ${CALENDAR_REPLY_MAX_BODY_BYTES}`,
            ),
        ),
    ).transform((value) => value ?? CALENDAR_REPLY_MAX_BODY_BYTES),
    CALENDAR_REPLY_MAX_PENDING_ROWS: calendarReplyLimit('CALENDAR_REPLY_MAX_PENDING_ROWS', 2000),
    CALENDAR_REPLY_MAX_PENDING_BYTES: calendarReplyLimit(
      'CALENDAR_REPLY_MAX_PENDING_BYTES',
      128 * 1024 * 1024,
    ),
    // Reserved until real-client acceptance.
    CALENDAR_REPLY_RSVP_TRUE: calendarReplyFlag('CALENDAR_REPLY_RSVP_TRUE'),
    RECURRING_BOOKINGS_ENABLED: optional(
      z.enum(['true', 'false'], {
        error: 'RECURRING_BOOKINGS_ENABLED must be true, false or empty',
      }),
    ).transform((value) => (value ?? 'false') === 'true'),
    PAID_BOOKINGS_ENABLED: optional(z.enum(['true', 'false'])).transform(
      (value) => value === 'true',
    ),
    TEAM_BOOKING_BULK_CANCELLATION_ENABLED: optional(
      z.enum(['true', 'false'], {
        error: 'TEAM_BOOKING_BULK_CANCELLATION_ENABLED must be true, false or empty',
      }),
    ).transform((value) => value === 'true'),
    DEPARTURE_HANDOFFS_ENABLED: optional(
      z.enum(['true', 'false'], {
        error: 'DEPARTURE_HANDOFFS_ENABLED must be true, false or empty',
      }),
    ).transform((value) => value === 'true'),
    SLOT_SNIPPETS_ENABLED: optional(z.enum(['true', 'false'])).transform(
      (value) => value === 'true',
    ),
    FOLLOW_UP_HOST_NOTES_ENABLED: optional(z.enum(['true', 'false'])).transform(
      (value) => value !== 'false',
    ),
    BOOKING_EXPORT_MAX_CONCURRENT: z.preprocess(
      (value) => (value === '' ? undefined : value),
      z.coerce
        .number({ error: BOOKING_EXPORT_LIMIT_FORMAT })
        .int({ error: BOOKING_EXPORT_LIMIT_FORMAT })
        .min(1, { error: BOOKING_EXPORT_LIMIT_FORMAT })
        .max(8, { error: BOOKING_EXPORT_LIMIT_FORMAT })
        .default(2),
    ),
    BOOKING_MAX_INVITEE_RESCHEDULES: emailLimit('BOOKING_MAX_INVITEE_RESCHEDULES', 5, 0),
    // Audit journal retention for organizations that keep the default: forever, or days.
    AUDIT_LOG_RETENTION_DAYS: z.preprocess(
      (value) => (value === '' || value === undefined ? 'forever' : value),
      z
        .string()
        .refine(
          (value) =>
            value === 'forever' ||
            (/^[0-9]{1,4}$/.test(value) && Number(value) >= 30 && Number(value) <= 3650),
          { error: AUDIT_LOG_RETENTION_FORMAT },
        )
        .transform((value): number | null => (value === 'forever' ? null : Number(value))),
    ),
    MAIL_RECIPIENT_MAX_PER_HOUR: emailLimit('MAIL_RECIPIENT_MAX_PER_HOUR', 5, 1),
    MAIL_RECIPIENT_MAX_PER_DAY: emailLimit('MAIL_RECIPIENT_MAX_PER_DAY', 20, 1),
    SIGN_IN_MAIL_MAX_PER_HOUR: emailLimit('SIGN_IN_MAIL_MAX_PER_HOUR', 5, 1),
    SIGN_IN_MAIL_MAX_PER_DAY: emailLimit('SIGN_IN_MAIL_MAX_PER_DAY', 20, 1),
    INVITATION_INVITER_MAX_PER_HOUR: emailLimit('INVITATION_INVITER_MAX_PER_HOUR', 20, 1),
    INVITATION_INVITER_MAX_PER_DAY: emailLimit('INVITATION_INVITER_MAX_PER_DAY', 100, 1),
    INVITATION_TEAM_MAX_PER_HOUR: emailLimit('INVITATION_TEAM_MAX_PER_HOUR', 50, 1),
    INVITATION_TEAM_MAX_PER_DAY: emailLimit('INVITATION_TEAM_MAX_PER_DAY', 200, 1),
    INVITATION_GLOBAL_RECIPIENT_MULTIPLIER: emailLimit(
      'INVITATION_GLOBAL_RECIPIENT_MULTIPLIER',
      4,
      1,
    ),
    MAIL_MAX_PER_HOUR: emailLimit('MAIL_MAX_PER_HOUR', 100, 0),
    WORKFLOWS_ENABLED: optional(
      z.enum(['true', 'false'], { error: 'WORKFLOWS_ENABLED must be true, false or empty' }),
    ).transform((value) => value !== 'false'),
    WORKFLOW_MAIL_MAX_PER_HOUR: emailLimit('WORKFLOW_MAIL_MAX_PER_HOUR', 20, 0),
    WORKFLOW_OWNER_MAIL_MAX_PER_HOUR: emailLimit('WORKFLOW_OWNER_MAIL_MAX_PER_HOUR', 5, 0),
    GOOGLE_CLIENT_ID: optional(z.string()),
    GOOGLE_CLIENT_SECRET: optional(z.string()),
    GOOGLE_CALENDAR_CLIENT_ID: optional(z.string().trim().min(1)),
    GOOGLE_CALENDAR_CLIENT_SECRET: optional(z.string().trim().min(1)),
    CALENDAR_ENCRYPTION_KEY: optional(
      z.string().refine(
        (value) => {
          try {
            calendarEncryptionKey(value)
            return true
          } catch {
            return false
          }
        },
        { error: 'CALENDAR_ENCRYPTION_KEY must be 32 random bytes encoded as base64' },
      ),
    ),
    SSO_ENCRYPTION_KEY: optional(
      z.string().refine(
        (value) => {
          try {
            calendarEncryptionKey(value)
            return true
          } catch {
            return false
          }
        },
        { error: 'SSO_ENCRYPTION_KEY must be 32 random bytes encoded as base64' },
      ),
    ),
    ZOOM_CLIENT_ID: optional(
      z
        .string()
        .trim()
        .regex(/^[A-Za-z0-9_-]{1,256}$/),
    ),
    ZOOM_CLIENT_SECRET: optional(
      z
        .string()
        .min(1)
        .max(1024)
        .refine((value) => isSingleLineText(value) && !/\s/u.test(value), {
          error: 'ZOOM_CLIENT_SECRET must be a nonempty single-line value',
        }),
    ),
    ZOOM_WEBHOOK_SECRET_TOKEN: optional(
      z
        .string()
        .min(16, 'ZOOM_WEBHOOK_SECRET_TOKEN must have at least 16 characters')
        .max(1024)
        .refine((value) => isSingleLineText(value) && !/\s/u.test(value), {
          error: 'ZOOM_WEBHOOK_SECRET_TOKEN must be a nonempty single-line value',
        }),
    ),
    CONFERENCE_ENCRYPTION_KEY: optional(
      z.string().refine(
        (value) => {
          try {
            conferenceEncryptionKey(value)
            return true
          } catch {
            return false
          }
        },
        { error: 'CONFERENCE_ENCRYPTION_KEY must be 32 random bytes encoded as base64' },
      ),
    ),
    MICROSOFT_CLIENT_ID: optional(z.string()),
    MICROSOFT_CLIENT_SECRET: optional(z.string()),
    MICROSOFT_CALENDAR_CLIENT_ID: optional(z.string().trim().min(1)),
    MICROSOFT_CALENDAR_CLIENT_SECRET: optional(z.string().trim().min(1)),
    // Who may create an account; existing users can always sign in. first-user suits a
    // self-hosted instance: whoever signs in first, then only SIGNUP_ALLOWED_DOMAINS.
    SIGNUP: z.preprocess(
      (v) => (v === '' ? undefined : v),
      z
        .enum(SIGNUP_MODES, { error: 'SIGNUP must be open, first-user or closed' })
        .default('first-user'),
    ),
    // Email domains whose addresses may always sign up, comma-separated; exact match, so
    // subdomains must be listed too.
    SIGNUP_ALLOWED_DOMAINS: optional(
      z
        .string()
        .transform((v) =>
          v
            .split(',')
            .map((e) => e.trim().toLowerCase())
            .filter(Boolean),
        )
        .refine((list) => list.every((d) => EMAIL_DOMAIN.test(d)), {
          error:
            'SIGNUP_ALLOWED_DOMAINS must be comma-separated email domains such as example.com (no @, no wildcards)',
        }),
    ),
    // Reverse proxies in front of the app, comma-separated IPs or CIDR ranges. Only their
    // X-Forwarded-For is believed when working out the client IP (rate limiting).
    TRUSTED_PROXIES: optional(
      z
        .string()
        .transform((v) =>
          v
            .split(',')
            .map((e) => e.trim())
            .filter(Boolean),
        )
        .refine((list) => list.every(isTrustedProxyEntry), {
          error: 'TRUSTED_PROXIES must be comma-separated IP addresses or CIDR ranges',
        }),
    ),
    // Self-hosted instances migrate on start; set to "false" to run `npm run db:migrate` yourself.
    AUTO_MIGRATE: z
      .enum(['true', 'false'])
      .default('true')
      .transform((v) => v === 'true'),
    // Built web app to serve; unset in development, where Vite serves it.
    WEB_DIST: z.string().optional(),
    // Strict-Transport-Security max-age in seconds, sent only when PUBLIC_URL is https on a
    // real host name; 0 tells browsers to forget an earlier policy.
    HSTS_MAX_AGE: z.preprocess(
      (v) => (v === '' ? undefined : v),
      z.coerce
        .number({ error: HSTS_MAX_AGE_FORMAT })
        .int({ error: HSTS_MAX_AGE_FORMAT })
        .min(0, { error: HSTS_MAX_AGE_FORMAT })
        .default(DEFAULT_HSTS_MAX_AGE),
    ),
    // How long a client may take to send a request's headers, to send the whole request, and
    // how long an idle connection stays open between requests (see http-timeouts.ts).
    HTTP_HEADERS_TIMEOUT: timeoutSeconds('HTTP_HEADERS_TIMEOUT', DEFAULT_HTTP_TIMEOUTS.headers),
    HTTP_REQUEST_TIMEOUT: timeoutSeconds('HTTP_REQUEST_TIMEOUT', DEFAULT_HTTP_TIMEOUTS.request),
    HTTP_KEEP_ALIVE_TIMEOUT: timeoutSeconds(
      'HTTP_KEEP_ALIVE_TIMEOUT',
      DEFAULT_HTTP_TIMEOUTS.keepAlive,
    ),
    // What this process runs: `all` (the default: API and background jobs in one process),
    // `web` (API only, jobs are only queued) or `worker` (background jobs only, with
    // /api/health on PORT for container health checks).
    HOURMERE_ROLE: optional(
      z.enum(['all', 'web', 'worker'], {
        error: 'HOURMERE_ROLE must be all, web or worker',
      }),
    ).transform((v) => v ?? 'all'),
  })
  .superRefine((c, ctx) => {
    validateSmsConfig(c, ctx)
    if (
      c.SMS_HASH_KEY &&
      [
        c.BETTER_AUTH_SECRET,
        c.CALENDAR_ENCRYPTION_KEY,
        c.SSO_ENCRYPTION_KEY,
        c.CONFERENCE_ENCRYPTION_KEY,
        c.WEBHOOK_ENCRYPTION_KEY,
      ].some(
        (key) =>
          key === c.SMS_HASH_KEY ||
          (key && Buffer.from(c.SMS_HASH_KEY ?? '', 'base64').equals(Buffer.from(key))),
      )
    )
      ctx.addIssue({
        code: 'custom',
        path: ['SMS_HASH_KEY'],
        message:
          'Use an independent SMS_HASH_KEY, separate from authentication and encryption keys',
      })
    if (c.PORT === 0 && !c.PUBLIC_URL)
      ctx.addIssue({
        code: 'custom',
        path: ['PUBLIC_URL'],
        message: 'PUBLIC_URL is required when PORT=0 selects an OS-assigned listening port',
      })
    if (c.CUSTOM_DOMAINS_ENABLED) {
      const main = c.PUBLIC_URL && URL.canParse(c.PUBLIC_URL) ? new URL(c.PUBLIC_URL) : undefined
      if (
        main?.protocol !== 'https:' ||
        main.username ||
        main.password ||
        main.hash ||
        main.hostname.endsWith('.')
      )
        ctx.addIssue({
          code: 'custom',
          path: ['PUBLIC_URL'],
          message: 'Custom domains require an HTTPS PUBLIC_URL origin',
        })
      if (!c.CUSTOM_DOMAINS_TARGET || c.CUSTOM_DOMAINS_TARGET === main?.hostname)
        ctx.addIssue({
          code: 'custom',
          path: ['CUSTOM_DOMAINS_TARGET'],
          message: 'Custom domains require an ingress hostname distinct from PUBLIC_URL',
        })
    }
    if (c.EMBED_ALLOWED_ORIGINS.length && c.PUBLIC_URL && !embedOrigin(c.PUBLIC_URL))
      ctx.addIssue({
        code: 'custom',
        path: ['PUBLIC_URL'],
        message: 'Embedding requires an HTTPS PUBLIC_URL except on loopback development hosts',
      })
    if (
      c.GOOGLE_MEET_ENABLED &&
      (!c.GOOGLE_CALENDAR_CLIENT_ID ||
        !c.GOOGLE_CALENDAR_CLIENT_SECRET ||
        !c.CALENDAR_ENCRYPTION_KEY)
    )
      ctx.addIssue({
        code: 'custom',
        path: ['GOOGLE_MEET_ENABLED'],
        message: 'Automatic Google Meet requires Google Calendar write configuration',
      })
    if (c.WEBHOOKS_ENABLED && !c.WEBHOOK_ENCRYPTION_KEY)
      ctx.addIssue({
        code: 'custom',
        path: ['WEBHOOK_ENCRYPTION_KEY'],
        message: 'Webhooks require WEBHOOK_ENCRYPTION_KEY',
      })
    if (c.MCP_OAUTH_ENABLED && c.PUBLIC_URL) {
      const url = new URL(c.PUBLIC_URL)
      if (url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
        ctx.addIssue({
          code: 'custom',
          path: ['PUBLIC_URL'],
          message: 'MCP OAuth requires HTTPS except on loopback development hosts',
        })
    }
    if (c.MICROSOFT_CALENDAR_CLIENT_ID || c.MICROSOFT_CALENDAR_CLIENT_SECRET) {
      for (const key of [
        'MICROSOFT_CALENDAR_CLIENT_ID',
        'MICROSOFT_CALENDAR_CLIENT_SECRET',
        'CALENDAR_ENCRYPTION_KEY',
      ] as const) {
        if (!c[key])
          ctx.addIssue({
            code: 'custom',
            path: [key],
            message:
              'Microsoft Calendar requires MICROSOFT_CALENDAR_CLIENT_ID, MICROSOFT_CALENDAR_CLIENT_SECRET and CALENDAR_ENCRYPTION_KEY together',
          })
      }
      if (c.PUBLIC_URL) {
        const url = new URL(c.PUBLIC_URL)
        if (
          url.protocol !== 'https:' &&
          !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
        )
          ctx.addIssue({
            code: 'custom',
            path: ['PUBLIC_URL'],
            message: 'Microsoft Calendar requires HTTPS except on loopback development hosts',
          })
      }
    }
    if (c.GOOGLE_CALENDAR_CLIENT_ID || c.GOOGLE_CALENDAR_CLIENT_SECRET) {
      for (const key of [
        'GOOGLE_CALENDAR_CLIENT_ID',
        'GOOGLE_CALENDAR_CLIENT_SECRET',
        'CALENDAR_ENCRYPTION_KEY',
      ] as const) {
        if (!c[key])
          ctx.addIssue({
            code: 'custom',
            path: [key],
            message:
              'Google Calendar requires GOOGLE_CALENDAR_CLIENT_ID, GOOGLE_CALENDAR_CLIENT_SECRET and CALENDAR_ENCRYPTION_KEY together',
          })
      }
      if (c.PUBLIC_URL) {
        const url = new URL(c.PUBLIC_URL)
        if (
          url.protocol !== 'https:' &&
          !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
        )
          ctx.addIssue({
            code: 'custom',
            path: ['PUBLIC_URL'],
            message: 'Google Calendar requires HTTPS except on loopback development hosts',
          })
      }
    }
    if (
      c.CALENDAR_ENCRYPTION_KEY &&
      ([c.WEBHOOK_ENCRYPTION_KEY, c.BETTER_AUTH_SECRET].includes(c.CALENDAR_ENCRYPTION_KEY) ||
        Buffer.from(c.CALENDAR_ENCRYPTION_KEY, 'base64').equals(Buffer.from(c.BETTER_AUTH_SECRET)))
    )
      ctx.addIssue({
        code: 'custom',
        path: ['CALENDAR_ENCRYPTION_KEY'],
        message:
          'Use an independent CALENDAR_ENCRYPTION_KEY, separate from authentication and webhook keys',
      })
    if (
      c.SSO_ENCRYPTION_KEY &&
      ([
        c.CALENDAR_ENCRYPTION_KEY,
        c.CONFERENCE_ENCRYPTION_KEY,
        c.WEBHOOK_ENCRYPTION_KEY,
        c.SMS_HASH_KEY,
        c.BETTER_AUTH_SECRET,
      ].includes(c.SSO_ENCRYPTION_KEY) ||
        Buffer.from(c.SSO_ENCRYPTION_KEY, 'base64').equals(Buffer.from(c.BETTER_AUTH_SECRET)))
    )
      ctx.addIssue({
        code: 'custom',
        path: ['SSO_ENCRYPTION_KEY'],
        message:
          'Use an independent SSO_ENCRYPTION_KEY, separate from authentication and other encryption keys',
      })
    if (
      c.CONFERENCE_ENCRYPTION_KEY &&
      ([c.CALENDAR_ENCRYPTION_KEY, c.WEBHOOK_ENCRYPTION_KEY, c.BETTER_AUTH_SECRET].includes(
        c.CONFERENCE_ENCRYPTION_KEY,
      ) ||
        Buffer.from(c.CONFERENCE_ENCRYPTION_KEY, 'base64').equals(
          Buffer.from(c.BETTER_AUTH_SECRET),
        ))
    )
      ctx.addIssue({
        code: 'custom',
        path: ['CONFERENCE_ENCRYPTION_KEY'],
        message:
          'Use an independent CONFERENCE_ENCRYPTION_KEY, separate from authentication, calendar and webhook keys',
      })
    if (
      c.ZOOM_MEETINGS_ENABLED &&
      !(c.ZOOM_CLIENT_ID && c.ZOOM_CLIENT_SECRET && c.CONFERENCE_ENCRYPTION_KEY)
    )
      ctx.addIssue({
        code: 'custom',
        path: ['ZOOM_MEETINGS_ENABLED'],
        message: 'Automatic Zoom meetings require separately configured Zoom credentials',
      })
    if (c.ZOOM_CLIENT_ID || c.ZOOM_CLIENT_SECRET) {
      for (const key of [
        'ZOOM_CLIENT_ID',
        'ZOOM_CLIENT_SECRET',
        'CONFERENCE_ENCRYPTION_KEY',
      ] as const)
        if (!c[key])
          ctx.addIssue({
            code: 'custom',
            path: [key],
            message:
              'Zoom connections require ZOOM_CLIENT_ID, ZOOM_CLIENT_SECRET and CONFERENCE_ENCRYPTION_KEY together',
          })
      if (c.PUBLIC_URL) {
        const url = new URL(c.PUBLIC_URL)
        if (
          url.protocol !== 'https:' &&
          !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
        )
          ctx.addIssue({
            code: 'custom',
            path: ['PUBLIC_URL'],
            message:
              'Zoom connections require HTTPS except on loopback development hosts; actual client redirect acceptance must be verified separately',
          })
      }
    }
    if (c.SMTP_URL && !c.MAIL_FROM) {
      ctx.addIssue({
        code: 'custom',
        path: ['MAIL_FROM'],
        message: 'MAIL_FROM is required with SMTP_URL, e.g. "Hourmere <hourmere@example.com>"',
      })
    }
    if (
      c.MAIL_SUPPRESSION_ADMIN_TOKEN &&
      c.MAIL_SUPPRESSION_ADMIN_TOKEN === c.MAIL_WEBHOOK_SECRET
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['MAIL_SUPPRESSION_ADMIN_TOKEN'],
        message: 'MAIL_SUPPRESSION_ADMIN_TOKEN must be different from MAIL_WEBHOOK_SECRET',
      })
    }
    if (
      c.CALENDAR_REPLY_INGRESS_SECRET_PREVIOUS &&
      c.CALENDAR_REPLY_INGRESS_SECRET_PREVIOUS === c.CALENDAR_REPLY_INGRESS_SECRET
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['CALENDAR_REPLY_INGRESS_SECRET_PREVIOUS'],
        message:
          'CALENDAR_REPLY_INGRESS_SECRET_PREVIOUS must be different from CALENDAR_REPLY_INGRESS_SECRET',
      })
    }
    // Padded base64 plus room for two 254-byte ASCII mailboxes, JSON escaping of
    // their 64-byte local parts, the JSON keys and 29 bytes of encryption overhead.
    const minimumPendingBytes = 4 * Math.ceil(c.CALENDAR_REPLY_MAX_BYTES / 3) + 1024
    if (c.CALENDAR_REPLY_MAX_PENDING_BYTES < minimumPendingBytes) {
      ctx.addIssue({
        code: 'custom',
        path: ['CALENDAR_REPLY_MAX_PENDING_BYTES'],
        message: `CALENDAR_REPLY_MAX_PENDING_BYTES must be at least ${minimumPendingBytes} to store one encrypted message of CALENDAR_REPLY_MAX_BYTES bytes`,
      })
    }
    if (c.CALENDAR_REPLIES_ENABLED) {
      for (const key of [
        'CALENDAR_REPLY_DOMAIN',
        'CALENDAR_REPLY_INGRESS_SECRET',
        'CALENDAR_REPLY_TRUSTED_AUTHSERV_ID',
      ] as const) {
        if (!c[key]) {
          ctx.addIssue({
            code: 'custom',
            path: [key],
            message: `${key} is required when CALENDAR_REPLIES_ENABLED=true`,
          })
        }
      }
    }
    if (c.CALENDAR_REPLIES_ENABLED && !c.SMTP_URL) {
      ctx.addIssue({
        code: 'custom',
        path: ['SMTP_URL'],
        message: 'SMTP_URL is required when CALENDAR_REPLIES_ENABLED=true',
      })
    }
    if (
      c.CALENDAR_REPLY_DOMAIN &&
      c.CALENDAR_REPLY_LOCAL_PART.length + c.CALENDAR_REPLY_DOMAIN.length > 226
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['CALENDAR_REPLY_DOMAIN'],
        message:
          'CALENDAR_REPLY_DOMAIN and CALENDAR_REPLY_LOCAL_PART must total at most 226 characters',
      })
    }
    // Most likely meant to restrict sign-up, which open does not.
    if (c.SIGNUP === 'open' && c.SIGNUP_ALLOWED_DOMAINS?.length) {
      ctx.addIssue({
        code: 'custom',
        path: ['SIGNUP_ALLOWED_DOMAINS'],
        message:
          'SIGNUP_ALLOWED_DOMAINS has no effect with SIGNUP=open, where anyone can sign up; use SIGNUP=first-user or closed',
      })
    }
    // Node refuses to start otherwise: the whole request includes its headers.
    if (c.HTTP_HEADERS_TIMEOUT > c.HTTP_REQUEST_TIMEOUT) {
      ctx.addIssue({
        code: 'custom',
        path: ['HTTP_HEADERS_TIMEOUT'],
        message: 'HTTP_HEADERS_TIMEOUT must not be longer than HTTP_REQUEST_TIMEOUT',
      })
    }
    for (const provider of ['GOOGLE', 'MICROSOFT'] as const) {
      const id = c[`${provider}_CLIENT_ID`]
      const secret = c[`${provider}_CLIENT_SECRET`]
      if (Boolean(id) !== Boolean(secret)) {
        ctx.addIssue({
          code: 'custom',
          path: [id ? `${provider}_CLIENT_SECRET` : `${provider}_CLIENT_ID`],
          message: `set both ${provider}_CLIENT_ID and ${provider}_CLIENT_SECRET, or neither`,
        })
      }
    }
  })

export interface OAuthClient {
  clientId: string
  clientSecret: string
}

export type Config = Omit<
  z.infer<typeof schema>,
  | 'PUBLIC_URL'
  | 'TRUSTED_PROXIES'
  | 'SIGNUP'
  | 'SIGNUP_ALLOWED_DOMAINS'
  | 'HTTP_HEADERS_TIMEOUT'
  | 'HTTP_REQUEST_TIMEOUT'
  | 'HTTP_KEEP_ALIVE_TIMEOUT'
  | 'DATABASE_CONNECTION_TIMEOUT'
> & {
  PUBLIC_URL: string
  CLOUD_DEFAULT_PLAN?: EntitlementPlan
  CLOUD_WORKFLOW_TEMPLATES_ENABLED: boolean
  hostFeedback?: ReturnType<typeof hostFeedbackConfiguration>
  hostMail?: ReturnType<typeof hostMailConfiguration>
  trustedProxies: string[]
  signup: SignupPolicy
  /** HTTP_*_TIMEOUT, in milliseconds. */
  httpTimeouts: HttpTimeouts
  /** DATABASE_CONNECTION_TIMEOUT, in milliseconds, for the application and auth pools. */
  databaseConnectionTimeout: number
  /** Social sign-in providers whose credentials are set. */
  socialProviders: { google?: OAuthClient; microsoft?: OAuthClient }
  stripe?: StripeConfig
}

function oauthClient(clientId?: string, clientSecret?: string): OAuthClient | undefined {
  return clientId && clientSecret ? { clientId, clientSecret } : undefined
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const cloud = env.HOURMERE_DEPLOYMENT === 'cloud' ? cloudProfile.safeParse(env) : undefined
  if (cloud && !cloud.success) {
    throw new Error(
      `invalid configuration: HOURMERE_DEPLOYMENT=cloud\n${z.prettifyError(cloud.error)}`,
    )
  }
  const parsed = schema.safeParse(resolveSmsSecretFiles(env))
  if (!parsed.success) {
    throw new Error(`invalid configuration: ${z.prettifyError(parsed.error)}`)
  }
  const c = parsed.data
  const google = oauthClient(c.GOOGLE_CLIENT_ID, c.GOOGLE_CLIENT_SECRET)
  const microsoft = oauthClient(c.MICROSOFT_CLIENT_ID, c.MICROSOFT_CLIENT_SECRET)
  const stripe = loadStripeConfig(env)
  const {
    TRUSTED_PROXIES,
    SIGNUP,
    SIGNUP_ALLOWED_DOMAINS,
    HTTP_HEADERS_TIMEOUT,
    HTTP_REQUEST_TIMEOUT,
    HTTP_KEEP_ALIVE_TIMEOUT,
    DATABASE_CONNECTION_TIMEOUT,
    ...rest
  } = c
  return {
    ...rest,
    CLOUD_WORKFLOW_TEMPLATES_ENABLED: cloud?.data.CLOUD_WORKFLOW_TEMPLATES_ENABLED === 'true',
    ...(cloud?.data.CLOUD_WORKFLOW_TEMPLATES_ENABLED === 'true' && {
      hostMail: hostMailConfiguration(env, c),
    }),
    ...(cloud && {
      hostFeedback: hostFeedbackConfiguration(env, c),
      CLOUD_DEFAULT_PLAN: cloud.data.CLOUD_DEFAULT_PLAN,
    }),
    trustedProxies: TRUSTED_PROXIES ?? [],
    signup: { mode: SIGNUP, allowedDomains: SIGNUP_ALLOWED_DOMAINS ?? [] },
    httpTimeouts: {
      headers: HTTP_HEADERS_TIMEOUT * 1000,
      request: HTTP_REQUEST_TIMEOUT * 1000,
      keepAlive: HTTP_KEEP_ALIVE_TIMEOUT * 1000,
    },
    databaseConnectionTimeout: DATABASE_CONNECTION_TIMEOUT * 1000,
    PUBLIC_URL: c.PUBLIC_URL ? new URL(c.PUBLIC_URL).origin : `http://localhost:${c.PORT}`,
    socialProviders: { ...(google && { google }), ...(microsoft && { microsoft }) },
    ...(stripe && { stripe }),
  }
}
