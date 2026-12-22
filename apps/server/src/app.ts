import { randomUUID } from 'node:crypto'
import { relative } from 'node:path'
import { serveStatic } from '@hono/node-server/serve-static'
import { createRoute, type Hook, OpenAPIHono, z } from '@hono/zod-openapi'
import {
  ApiKeyScopeError,
  apiKeyAllows,
  type CallerResolver,
  escapeControlCharacters,
  InvalidApiKeyError,
  inspectLogDetails,
  MCP_OAUTH_SCOPE,
  MCP_OAUTH_SCOPES,
  redactLogDetails,
  redactWebhookSigningSecrets,
  ScimTokenError,
  withScimResources,
} from '@hourmere/auth'
import { embedParent } from '@hourmere/core/embed'
import { type Db, isConnectionTimeout } from '@hourmere/db'
import { withAuditRequest } from '@hourmere/db/audit'
import { EntitlementDenied, EntitlementUnavailable } from '@hourmere/db/entitlements'
import {
  BookingSeriesRateLimitError,
  DomainError,
  type DomainErrorKind,
  EventRecurrenceError,
  InvalidBookingAnswerError,
  MeetingPollKeyMismatchError,
  MeetingPollRateLimitError,
  ONE_TIME_LINK_ALREADY_CREATED_MESSAGE,
  RoutingAdmissionError,
} from '@hourmere/scheduling'
import type { Context, Env } from 'hono'
import { etag } from 'hono/etag'
import { createMiddleware } from 'hono/factory'
import { HTTPException } from 'hono/http-exception'
import { logger } from 'hono/logger'
import { matchedRoutes, routePath } from 'hono/route'
import { apiBodyLimit, checkBodyAsRead } from './body-limit.ts'
import { type CallerEnv, requireCaller } from './caller.ts'
import { clientIp, withClientIp } from './client-ip.ts'
import {
  bookingFrameError,
  customDomainRouting,
  type DomainRouting,
} from './custom-domain-routing.ts'
import { type DiscoverEntitlements, OrganizationEntitlements } from './entitlement-discovery.ts'
import { errorAliasFor } from './error-aliases.ts'
import { bookingPreviewMetadata, mountEventOgImages, OG_IMAGE_PREFIX } from './event-og-preview.ts'
import { registerHostMailControls } from './host-mail-controls.ts'
import type { McpModule } from './mcp/endpoint.ts'
import { describeCaller, describeTeamManagementPermissions, Me } from './me.ts'
import {
  isOneTimeCapabilityPath,
  isOneTimeLinkPath,
  redactOneTimeLogDetails,
} from './one-time-link-privacy.ts'
import { authenticated, ErrorBody, errorResponses, json, type RouteModule } from './openapi.ts'
import { budgetedResolver } from './organization-budget.ts'
import { allowsCloudEmbed, type CloudEmbed } from './organization-embed.ts'
import { OwnershipTransferRateLimitError } from './ownership-transfer.ts'
import { pwaStatic } from './pwa-static.ts'
import { createRateLimiter, rateLimit, routeRateLimits } from './rate-limit.ts'
import { installRestApiKeyScopes } from './rest-scopes.ts'
import {
  CALENDAR_REPLIES_PATH,
  type CalendarReplyIngressDeps,
  mountCalendarReplies,
} from './routes/calendar-replies.ts'
import { type MailFeedbackDeps, mountMailFeedback } from './routes/mail-feedback.ts'
import { MAIL_SUPPRESSIONS_PATH } from './routes/mail-suppressions.ts'
import { isPublicRoutingFormPath, privateRoutingApiPrefix } from './routing-form-privacy.ts'
import { mountScim, type ScimOptions } from './scim.ts'
import {
  DEFAULT_HSTS_MAX_AGE,
  isManagedSeriesRequest,
  isPrivateHandoffPath,
  isPublicSeriesCreationPath,
  securityHeaders,
  strictTransportSecurity,
} from './security-headers.ts'
import { MAGIC_LINK_CONFIRM_PATH, signInConfirmPage } from './sign-in-confirm.ts'
import { ssoRetained } from './sso.ts'
import type { MailboxProofModule } from './sso-mailbox-proof.ts'
import { readSsoMe } from './sso-me.ts'
import type { OidcSignInModule } from './sso-oidc-sign-in.ts'
import { restTeamReadAccess } from './sso-read-routes.ts'
import type { SamlSignInModule } from './sso-saml-sign-in.ts'
import { ssoStorageDiagnostic } from './sso-storage-errors.ts'
import type { SsoTeamReadDeps } from './sso-team-reads.ts'
import { mountStripeWebhook, type StripeWebhookDeps } from './stripe-webhook.ts'
import {
  successRedirectErrorField,
  successRedirectIssueField,
  successRedirectUnsafeField,
} from './success-redirect-errors.ts'
import { VERSION } from './version.ts'
import { registerWaitlistConfirmation } from './waitlist-confirm.ts'

export interface AppDeps {
  /** Resolves when the database answers; rejects otherwise. */
  checkDb: () => Promise<void>
  scim?: ScimOptions | undefined
  smsInbound?: ((request: Request) => Promise<Response>) | undefined
  stripeWebhook?: StripeWebhookDeps | undefined
  mailFeedback?: MailFeedbackDeps | undefined
  calendarReplyIngress?: CalendarReplyIngressDeps | undefined
  hostMailControls?: { db: Db; key: string }
  /** Minimal confirmation transports for emailed waitlist capabilities. */
  waitlist?:
    | {
        verify: (token: string) => Promise<unknown>
        remove: (token: string) => Promise<unknown>
      }
    | undefined
  /** Better Auth's request handler (sign-in, sessions, API keys), served at /api/auth/*. */
  authHandler: (request: Request) => Promise<Response>
  /** Identifies the caller of authenticated routes (session cookie or API key). */
  resolveCaller: CallerResolver
  /** Database for the browser caller's versioned team permission summary. */
  teamPermissionsDb?: Db
  discoverEntitlements?: DiscoverEntitlements
  /** PUBLIC_URL: cookie-authenticated writes must come from its origin. */
  publicUrl: string
  /** Exact parent origins allowed to embed dedicated public booking pages. */
  embedOrigins?: readonly string[] | undefined
  cloudEmbed?: CloudEmbed | undefined
  domainRouting?: DomainRouting | undefined
  /**
   * HSTS_MAX_AGE in seconds (default DEFAULT_HSTS_MAX_AGE); Strict-Transport-Security is only
   * sent when publicUrl is https on a real host name.
   */
  hstsMaxAge?: number | undefined
  /** Reverse proxies (IPs or CIDR ranges) whose X-Forwarded-For names the client. */
  trustedProxies?: readonly string[] | undefined
  /** Absolute path of the built web app, if this process should serve it. */
  webDist?: string | undefined
  eventOgImageDb?: Db
  routingFormsEnabled?: boolean | undefined
  calendarRepliesEnabled?: boolean | undefined
  /** Groups of /api/v1 routes, created by the composition root with their services. */
  routes?: readonly RouteModule[]
  /**
   * The remote MCP server, served at /mcp (see apps/server/src/mcp). When it accepts OAuth
   * grants, the provider's authorize endpoint is guarded here as well.
   */
  mcp?: McpModule | undefined
  /**
   * The SSO mailbox proof endpoints (docs/sso.md, Mailbox proof), mounted ahead of Better
   * Auth's /api/auth/* so that they answer `404 sso_disabled` themselves while hard-off.
   */
  ssoMailboxProof?: MailboxProofModule | undefined
  ssoOidcSignIn?: OidcSignInModule | undefined
  ssoSamlSignIn?: SamlSignInModule | undefined
  ssoTeamReads?: SsoTeamReadDeps | undefined
}

const Health = z
  .object({
    status: z.enum(['ok', 'degraded']),
    database: z.enum(['ok', 'unreachable']),
  })
  .openapi('Health')

const healthRoute = createRoute({
  method: 'get',
  path: '/api/health',
  summary: 'Service health',
  responses: {
    200: {
      description: 'Service and database are up',
      content: { 'application/json': { schema: Health } },
    },
    503: {
      description: 'Database is unreachable',
      content: { 'application/json': { schema: Health } },
    },
  },
})

// HTTP status for each kind of DomainError (see https://hourmere.com/docs/api-conventions).
const domainStatus = {
  invalid: 400,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
  unavailable: 503,
} as const satisfies Record<DomainErrorKind, number>

// Codes for errors raised by the framework itself (e.g. malformed JSON), so every error
// response has the documented `{ "error": code }` shape.
// Other 4xx statuses fall back to invalid_request; 5xx are internal_error, except a database
// connection timeout, which is 503 service_unavailable.
const httpErrorCodes: Record<number, string> = {
  400: 'invalid_request',
  401: 'unauthorized',
  403: 'forbidden',
  404: 'not_found',
  405: 'method_not_allowed',
  413: 'payload_too_large',
  415: 'unsupported_media_type',
  429: 'rate_limited',
}

/** Slack URLs are bearer secrets; suppress validation echoes and diagnostics. */
function isSlackDestinationPath(path: string): boolean {
  return /^\/api\/v1\/slack-destinations(?:\/|$)/i.test(path)
}

/** SSO protocol requests and trust writes, including team ownership, carry proof material. */
function isSsoTrustPath(path: string, method: string): boolean {
  try {
    path = decodeURIComponent(path)
  } catch {}
  return (
    (method === 'PUT' && /^\/api\/v1\/team\/sso\/policy\/?$/i.test(path)) ||
    /^\/api\/v1\/team\/sso\/(?:providers|domains|delegations|recovery)(?:\/|$)/i.test(path) ||
    /^\/api\/v1\/scim\/team-mappings(?:\/|$)/i.test(path) ||
    /^\/api\/v1\/organizations\/[^/]+\/provisioning\/sso-binding\/?$/i.test(path) ||
    /^\/api\/v1\/organizations\/[^/]+\/provisioning\/users\/[^/]+\/renew-claim\/?$/i.test(path) ||
    /^\/api\/v1\/account\/deletion(?:\/|$)/i.test(path) ||
    /^\/api\/v1\/teams\/[^/]+\/ownership-transfer(?:\/|$)/i.test(path) ||
    /^\/api\/auth\/(?:sign-in\/sso|sso\/(?:callback|oidc\/complete|saml2\/(?:complete|sp\/(?:acs|metadata))))(?:\/|$)/i.test(
      path,
    )
  )
}

/** CalDAV credential input must never be reflected, including invalid property names. */
function isCalDavConnectionPath(path: string): boolean {
  return /^\/api\/v1\/calendar-connections\/caldav(?:\/|$)/i.test(path)
}

/** Admission bodies carry private contacts and arbitrary keys can themselves contain PII. */
function isWaitlistAdmissionPath(path: string): boolean {
  let decoded = path
  try {
    decoded = decodeURIComponent(path)
  } catch {}
  const admission = /^\/api\/v1\/public\/(?:teams\/)?[^/]+\/[^/]+\/waitlist(?:\/resend)?\/?$/i
  // Hono keeps encoded slashes inside route parameters; decoding must not hide a match.
  return admission.test(path) || admission.test(decoded)
}

/** Management queries and deletes can expose retained contacts in driver errors. */
function isWaitlistEntryPath(path: string): boolean {
  return /^\/api\/v1\/event-types\/[^/]+\/waitlist\/entries(?:\/[^/]+)?\/?$/i.test(path)
}

// Request validation failures (zod schemas on routes) answer like every other client error.
const validationHook: Hook<unknown, Env, string, unknown> = (result, c) => {
  if (result.success) return
  if (isMeetingPollPath(c.req.path) || isPrivateHandoffPath(c.req.path))
    return c.json({ error: 'invalid_request' }, 400)
  if (isSsoTrustPath(c.req.path, c.req.method) || isCalDavConnectionPath(c.req.path))
    return c.json({ error: 'invalid_request' }, 400)
  if (isWaitlistAdmissionPath(c.req.path)) return c.json({ error: 'invalid_request' }, 400)
  if (isPublicRoutingFormPath(c.req.path)) return c.json({ error: 'invalid_request' }, 400)
  if (isManagedSeriesRequest(c)) return c.json({ error: 'invalid_request' }, 400)
  if (isOneTimeLinkPath(c.req.path) || isSlackDestinationPath(c.req.path))
    return c.json({ error: 'invalid_request' }, 400)
  if (c.req.path.includes('/provisioning-tokens')) return c.json({ error: 'invalid_request' }, 400)
  const message = result.error.issues
    .map((i) => (i.path.length ? `${i.path.join('.')}: ${i.message}` : i.message))
    .join('; ')
  const field = successRedirectIssueField(result.error.issues)
  return c.json(
    {
      error: 'invalid_request',
      message: redactWebhookSigningSecrets(message),
      ...(field && { field }),
    },
    400,
  )
}

/**
 * Whether a parsed JSON value has a string or object key containing NUL or a lone surrogate.
 * Postgres refuses NUL in text and jsonb, and malformed Unicode breaks email, calendars and
 * logs downstream; no route has a use for either. Iterative, so deep nesting cannot
 * overflow the stack.
 */
export function hasUnsafeJsonText(value: unknown): boolean {
  const unsafe = (text: string) => text.includes('\u0000') || !text.isWellFormed()
  const pending: unknown[] = [value]
  while (pending.length) {
    const item = pending.pop()
    if (typeof item === 'string') {
      if (unsafe(item)) return true
    } else if (Array.isArray(item)) {
      // One by one: spreading a large array into push() exceeds V8's argument limit.
      for (const child of item) pending.push(child)
    } else if (typeof item === 'object' && item !== null) {
      for (const [key, child] of Object.entries(item)) {
        if (unsafe(key)) return true
        pending.push(child)
      }
    }
  }
  return false
}

/**
 * Whether `err` (or an error in its cause chain) is what a client's disconnect looks like to
 * the code reading its request: Node's exact "aborted" message, an AbortError
 * (e.g. a fetch given the request's signal), or a 4xx HTTPException, which is how a route's
 * validator reports a body it could not read (and never a server error anyway).
 */
function isDisconnect(err: unknown): boolean {
  let e: unknown = err
  for (let depth = 0; depth < 5 && typeof e === 'object' && e !== null; depth++) {
    if (e instanceof HTTPException && e.status < 500) return true
    const { name, message } = e as { name?: unknown; message?: unknown }
    // Transport codes alone also describe database and upstream failures.
    if (name === 'AbortError') return true
    if (message === 'aborted') return true
    e = (e as { cause?: unknown }).cause
  }
  return false
}

/** Sent with 503 service_unavailable when no database connection was free in time. */
const DATABASE_RETRY_AFTER_SECONDS = '5'

/** An error's name, message and code, cut to 200 characters: enough to recognize it. */
function summary(err: unknown): string {
  if (!(err instanceof Error)) return String(err).slice(0, 200)
  const code = (err as { code?: unknown }).code
  return `${err.name}: ${err.message}${typeof code === 'string' ? ` (${code})` : ''}`.slice(0, 200)
}

const JSON_CONTENT_TYPE = /^application\/([a-z0-9.+-]+\+)?json/i

/** Refuse malformed authorization attempts locally, before a provider can redirect them. */
async function validMcpAuthorization(request: Request, publicUrl: string) {
  let query: URLSearchParams
  if (request.method === 'POST') {
    if (!request.headers.get('content-type')?.startsWith('application/x-www-form-urlencoded'))
      return false
    query = new URLSearchParams(await request.clone().text())
  } else query = new URL(request.url).searchParams
  for (const key of new Set(query.keys())) if (query.getAll(key).length !== 1) return false
  const scopes = query.get('scope')?.split(' ') ?? []
  return (
    Boolean(query.get('client_id')) &&
    Boolean(query.get('redirect_uri')) &&
    query.get('response_type') === 'code' &&
    query.get('resource') === new URL('/mcp', publicUrl).href &&
    query.get('code_challenge_method') === 'S256' &&
    /^[\w-]{43}$/.test(query.get('code_challenge') ?? '') &&
    scopes.includes(MCP_OAUTH_SCOPE) &&
    scopes.every((scope) => MCP_OAUTH_SCOPES.includes(scope)) &&
    !query.get('prompt')?.split(' ').includes('none')
  )
}

function mcpAuthorizationError(c: Context) {
  return c.html(
    '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Unable to connect to Hourmere</title><h1>Unable to connect to Hourmere</h1><p>This authorization request is invalid. Return to the connector and start again.</p></html>',
    400,
    { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' },
  )
}

/**
 * Defense in depth for every /api/v1 route, present and future: a JSON body with NUL or
 * malformed Unicode anywhere is refused when it is read, so no route gets to use it. The
 * check rides along as the route reads the body (checkBodyAsRead) instead of reading it up
 * front, which would happen before the route authenticates the caller. Services still check
 * each field's text with specific codes. Malformed JSON is left to the route's validator.
 */
const jsonTextGuard = createMiddleware(async (c, next) => {
  if (!JSON_CONTENT_TYPE.test(c.req.header('content-type') ?? '')) return next()
  const decoder = new TextDecoder()
  let text = ''
  return checkBodyAsRead(c, next, {
    chunk(bytes) {
      text += decoder.decode(bytes, { stream: true })
    },
    end() {
      let parsed: unknown
      try {
        parsed = JSON.parse(text + decoder.decode())
      } catch {
        return
      } finally {
        text = ''
      }
      if (hasUnsafeJsonText(parsed)) {
        const message = 'Text in the request must not contain NUL characters or malformed Unicode'
        const field =
          isOneTimeLinkPath(c.req.path) ||
          isMeetingPollPath(c.req.path) ||
          isPublicRoutingFormPath(c.req.path)
            ? undefined
            : successRedirectUnsafeField(parsed, hasUnsafeJsonText)
        throw new HTTPException(400, {
          message,
          ...(field && { res: c.json({ error: 'invalid_request', message, field }, 400) }),
        })
      }
    },
  })
})

/**
 * Product API responses carry private data (attendees, answers, manage links) and depend on
 * who asks, so no shared or browser cache may keep them, errors included: a cached 404 for a
 * mistyped token must not hide the real booking later. A route that wants caching sets its
 * own Cache-Control, which is left alone.
 */
const noStoreByDefault = createMiddleware(async (c, next) => {
  await next()
  if (!c.res.headers.has('Cache-Control')) c.res.headers.set('Cache-Control', 'no-store')
})

// Hono's terminal colors (ESC sequences around the status); the one-line console would
// print them as visible escapes.
// biome-ignore lint/suspicious/noControlCharactersInRegex: matching the ESC character is the point
const COLORS = /\u001b\[[0-9;]*m/g

/**
 * Logs requests without query strings (sign-in links and OAuth callbacks carry secrets
 * there) and without colors.
 */
function isWaitlistLinkPath(path: string): boolean {
  // Detect encoded segments/slashes too without changing request routing.
  let decoded = path
  try {
    decoded = decodeURIComponent(path)
  } catch {}
  return /^\/(?:team\/[^/]+\/[^/]+|[^/]+\/[^/]+)\/waitlist\/[^/]+(?:\/|$)/i.test(decoded)
}

/** Poll requests may carry invitee mailboxes, idempotency keys and voting capabilities. */
function isMeetingPollPath(path: string): boolean {
  return path.toLowerCase().includes('/meeting-polls')
}

const requestLineLogger = logger((line, ...rest) =>
  console.log(
    escapeControlCharacters(
      redactWebhookSigningSecrets(line.replace(/\?\S*/, '').replace(COLORS, '')),
    ),
    ...rest,
  ),
)

// Use the decoded path to catch encoded route segments too. Confirmation transports
// carry their capabilities in fragments/bodies; booking suggestions carry them here.
const ordinaryRequestLogger = createMiddleware((c, next) =>
  isWaitlistLinkPath(c.req.path) ||
  isMeetingPollPath(c.req.path) ||
  isPrivateHandoffPath(c.req.path)
    ? next()
    : requestLineLogger(c, next),
)

const isOgImagePath = (path: string) => path.startsWith(`${OG_IMAGE_PREFIX}/`)

const isMailSuppressionPath = (path: string) =>
  path === MAIL_SUPPRESSIONS_PATH || path.startsWith(`${MAIL_SUPPRESSIONS_PATH}/`)

// Keep one-time capabilities and public routing addresses out of URL logs.
const requestLogger = createMiddleware(async (c, next) => {
  if (isOneTimeCapabilityPath(c.req.path)) return next()
  if (isPublicRoutingFormPath(c.req.path)) return next()
  if (isOgImagePath(c.req.path)) return next()
  if (isMailSuppressionPath(c.req.path)) {
    await next()
    console.log(`--> ${c.req.method} ${MAIL_SUPPRESSIONS_PATH} ${c.res.status}`)
    return
  }
  if (c.req.path.includes('/provisioning-tokens')) {
    await next()
    const managementRoute = routePath(c)
    console.log(escapeControlCharacters(`--> ${c.req.method} ${managementRoute} ${c.res.status}`))
    return
  }
  if (
    !isOneTimeLinkPath(c.req.path) &&
    !isSlackDestinationPath(c.req.path) &&
    !(isSsoTrustPath(c.req.path, c.req.method) || isCalDavConnectionPath(c.req.path))
  )
    return ordinaryRequestLogger(c, next)
  await next()
  console.log(escapeControlCharacters(`--> ${c.req.method} ${routePath(c)} ${c.res.status}`))
})

export function createApp({
  checkDb,
  scim,
  smsInbound,
  stripeWebhook,
  mailFeedback,
  calendarReplyIngress,
  authHandler,
  resolveCaller: rawResolver,
  teamPermissionsDb,
  discoverEntitlements,
  publicUrl,
  embedOrigins = [],
  cloudEmbed,
  domainRouting,
  hstsMaxAge = DEFAULT_HSTS_MAX_AGE,
  trustedProxies = [],
  webDist,
  eventOgImageDb,
  routingFormsEnabled,
  calendarRepliesEnabled = false,
  routes = [],
  mcp,
  waitlist,
  hostMailControls,
  ssoMailboxProof,
  ssoOidcSignIn,
  ssoSamlSignIn,
  ssoTeamReads: ssoTeamReadOptions,
}: AppDeps) {
  const app = new OpenAPIHono({ defaultHook: validationHook })
  const resolveCaller = budgetedResolver(rawResolver, teamPermissionsDb ?? ssoTeamReadOptions?.db)
  const scimResourcesEnabled = Boolean(scim?.enabled && scim.resources)
  const ssoTeamReads = ssoTeamReadOptions && {
    ...ssoTeamReadOptions,
    capabilities: withScimResources(ssoTeamReadOptions.capabilities, scimResourcesEnabled),
    scimResourcesEnabled,
  }
  app.use(
    '*',
    customDomainRouting(publicUrl, trustedProxies, webDist, scimResourcesEnabled, domainRouting),
  )
  // Generate correlation IDs locally; caller headers may contain private or forged values.
  app.use('*', async (_c, next) => withAuditRequest(randomUUID(), next))
  app.use('/api/v1/public/meeting-polls/*', async (c, next) => {
    c.header('Cache-Control', 'private, no-store')
    c.header('Referrer-Policy', 'no-referrer')
    c.header('X-Robots-Tag', 'noindex, nofollow')
    await next()
  })
  const apiNotFound = (c: Context) => c.json({ error: 'not_found' }, 404)
  const unclassifiedScopeGuard = installRestApiKeyScopes(
    app,
    resolveCaller,
    apiNotFound,
    ssoTeamReads && { ...ssoTeamReads, publicUrl },
  )
  // Logs one line with control characters escaped: error text can carry request input
  // (e.g. Postgres echoing a malformed value) and must not be able to forge log lines.
  // c.req.path is percent-decoded, so it is escaped too.
  const logLine = (c: Context, level: 'ERROR' | 'WARN', detail: () => string) => {
    if (isOgImagePath(c.req.path)) {
      const write = level === 'ERROR' ? console.error : console.warn
      write(`${new Date().toISOString()} ${level} ${OG_IMAGE_PREFIX}: image request failed`)
      return
    }
    if (c.req.path === CALENDAR_REPLIES_PATH) {
      const write = level === 'ERROR' ? console.error : console.warn
      write(`${new Date().toISOString()} ${level} ${CALENDAR_REPLIES_PATH}: request failed`)
      return
    }
    if (isMailSuppressionPath(c.req.path)) {
      const write = level === 'ERROR' ? console.error : console.warn
      write(`${new Date().toISOString()} ${level} ${MAIL_SUPPRESSIONS_PATH}: request failed`)
      return
    }
    // Driver messages and disconnect causes can echo contact values and malformed keys.
    const routingPrefix = privateRoutingApiPrefix(c.req.path)
    if (routingPrefix) {
      const write = level === 'ERROR' ? console.error : console.warn
      write(
        `${new Date().toISOString()} ${level} ${c.req.method} ${routingPrefix}/[redacted]: private routing form request failed`,
      )
      return
    }
    if (isPrivateHandoffPath(c.req.path)) {
      const write = level === 'ERROR' ? console.error : console.warn
      write(
        `${new Date().toISOString()} ${level} ${c.req.method} /api/v1/booking-handoffs/[redacted]: private handoff request failed`,
      )
      return
    }
    if (isPublicSeriesCreationPath(c.req.path)) {
      const write = level === 'ERROR' ? console.error : console.warn
      write(`${new Date().toISOString()} ${level} Public booking series request failed`)
      return
    }
    if (isManagedSeriesRequest(c)) {
      const write = level === 'ERROR' ? console.error : console.warn
      write(`${new Date().toISOString()} ${level} Booking series manage request failed`)
      return
    }
    const ssoTrust = c.var.ssoInvitationAcceptance || isSsoTrustPath(c.req.path, c.req.method)
    const text = isMeetingPollPath(c.req.path)
      ? 'private meeting poll request failed'
      : isCalDavConnectionPath(c.req.path)
        ? '[private CalDAV diagnostic omitted]'
        : ssoTrust
          ? '[private SSO diagnostic omitted]'
          : isSlackDestinationPath(c.req.path)
            ? '[private Slack diagnostic omitted]'
            : isWaitlistAdmissionPath(c.req.path) || isWaitlistEntryPath(c.req.path)
              ? 'private waitlist request failed'
              : detail()
    const path = isMeetingPollPath(c.req.path)
      ? '/api/v1/meeting-polls/[redacted]'
      : isOneTimeCapabilityPath(c.req.path)
        ? '/book/[redacted]'
        : isOneTimeLinkPath(c.req.path) ||
            isSlackDestinationPath(c.req.path) ||
            ssoTrust ||
            isCalDavConnectionPath(c.req.path)
          ? routePath(c)
          : c.req.path
    const message = c.req.path.includes('/provisioning-tokens')
      ? 'Provisioning credential request failed'
      : `${c.req.method} ${path}: ${text}`
    const write = level === 'ERROR' ? console.error : console.warn
    write(
      `${new Date().toISOString()} ${level} ${
        isOneTimeLinkPath(c.req.path)
          ? redactOneTimeLogDetails(message)
          : escapeControlCharacters(redactLogDetails(message))
      }`,
    )
  }
  // A database error of the SSO storage tables keeps only its names: the row or key it
  // repeats holds mailboxes and IdP subjects.
  const logError = (c: Context, label: string, detail: unknown) =>
    logLine(c, 'ERROR', () =>
      isSlackDestinationPath(c.req.path) || isMeetingPollPath(c.req.path)
        ? ''
        : `${label}${ssoStorageDiagnostic(detail) ?? inspectLogDetails(detail)}`,
    )

  // Unexpected errors (including Better Auth's, which it rethrows) are logged and answered
  // with an opaque 500; only failures the caller can act on get a specific code.
  app.onError((err, c) => {
    // The client went away before it got an answer (it closed the connection, or the
    // server's request timeout cut it off and Node answered it 408), and the error is that
    // disconnect: reading the rest of the body failed (Better Auth throws "aborted", a
    // /api/v1 validator refuses the JSON). That is no server error and nobody gets the
    // answer: one WARN line naming the error, without a stack, and 499 (nginx's "client
    // closed request") for the request log. Any other error is logged as usual, even when
    // the client has left meanwhile.
    if (c.req.raw.signal.aborted && isDisconnect(err)) {
      logLine(c, 'WARN', () => `client closed the connection before the answer (${summary(err)})`)
      return new Response(null, { status: 499 })
    }
    if (err instanceof HTTPException && err.status < 500) {
      // A prepared response (e.g. from middleware) is sent as is; otherwise use our shape.
      if (err.res) return err.getResponse()
      const error = httpErrorCodes[err.status] ?? 'invalid_request'
      return c.json(
        err.message &&
          !isOneTimeLinkPath(c.req.path) &&
          !isWaitlistAdmissionPath(c.req.path) &&
          !isPublicRoutingFormPath(c.req.path) &&
          !isMeetingPollPath(c.req.path) &&
          !isPrivateHandoffPath(c.req.path) &&
          !isPublicSeriesCreationPath(c.req.path) &&
          !isManagedSeriesRequest(c) &&
          !isSlackDestinationPath(c.req.path) &&
          !(isSsoTrustPath(c.req.path, c.req.method) || isCalDavConnectionPath(c.req.path))
          ? { error, message: err.message }
          : { error },
        err.status,
      )
    }
    if (c.var.bookingBinding) {
      if (err instanceof EntitlementUnavailable || isConnectionTimeout(err))
        return bookingFrameError(503, err)
      if (
        err instanceof EntitlementDenied ||
        (err instanceof DomainError && err.kind === 'not_found')
      )
        return bookingFrameError(404, err)
    }
    if (err instanceof EntitlementUnavailable) return c.json({ error: 'service_unavailable' }, 503)
    if (err instanceof EntitlementDenied) {
      if (c.req.path.startsWith('/api/v1/public/')) return c.json({ error: 'not_found' }, 404)
      return c.json({ error: 'entitlement_denied', key: err.key }, 403)
    }
    if (err instanceof MeetingPollRateLimitError) {
      if (err.retryAfterSeconds !== undefined)
        c.header('Retry-After', String(err.retryAfterSeconds))
      return c.json({ error: 'rate_limited' }, 429)
    }
    if (err instanceof BookingSeriesRateLimitError) {
      c.header('Retry-After', String(err.retryAfterSeconds))
      return c.json({ error: err.code }, 429)
    }
    if (err instanceof OwnershipTransferRateLimitError) {
      c.header('Retry-After', String(err.retryAfterSeconds))
      return c.json({ error: err.code }, 429)
    }
    if (err instanceof RoutingAdmissionError) return c.json({ error: 'rate_limited' }, 429)
    if (err instanceof MeetingPollKeyMismatchError)
      return c.json({ error: 'meeting_poll_key_mismatch' }, 503)
    if (err instanceof ScimTokenError)
      return c.json({ error: `scim_token_${err.code}` }, err.status)
    if (err instanceof ApiKeyScopeError) {
      return c.json({ error: err.error, message: err.message }, 403)
    }
    if (err instanceof InvalidApiKeyError) {
      c.header('WWW-Authenticate', 'Bearer')
      return c.json({ error: 'unauthorized' }, 401)
    }
    // Failures the caller can act on, thrown by the service layer. An unknown kind (only
    // possible by bypassing the type) is a bug and falls through to the 500 below.
    if (err instanceof DomainError && Object.hasOwn(domainStatus, err.kind)) {
      // The lower-level error a service wrapped is for us, not the client.
      if (err.cause !== undefined) logError(c, `${err.code} caused by `, err.cause)
      if (isManagedSeriesRequest(c) && err.code === 'booking_not_found')
        return c.json({ error: 'booking_not_found', message: 'No such booking' }, 404)
      if (
        isPrivateHandoffPath(c.req.path) ||
        isPublicSeriesCreationPath(c.req.path) ||
        isManagedSeriesRequest(c)
      )
        return c.json({ error: err.code }, domainStatus[err.kind])
      const errorAlias = errorAliasFor(err.code)
      const privateRouting = isPublicRoutingFormPath(c.req.path)
      const field =
        err instanceof EventRecurrenceError ||
        (privateRouting && err instanceof InvalidBookingAnswerError)
          ? err.field
          : successRedirectErrorField(err.code, err.detail)
      const body = {
        error: err.code,
        ...(field && !isOneTimeLinkPath(c.req.path) && { field }),
        ...(errorAlias !== undefined && { errorAlias }),
        ...(err.detail &&
          !isOneTimeLinkPath(c.req.path) &&
          !(isSsoTrustPath(c.req.path, c.req.method) || isCalDavConnectionPath(c.req.path)) && {
            message: err.detail,
          }),
        ...(err.code === 'one_time_link_already_created' &&
          /\/one-time-links(?:\/|$)/i.test(c.req.path) && {
            message: ONE_TIME_LINK_ALREADY_CREATED_MESSAGE,
          }),
      }
      if (
        isWaitlistAdmissionPath(c.req.path) ||
        privateRouting ||
        isSlackDestinationPath(c.req.path) ||
        isMeetingPollPath(c.req.path)
      )
        delete body.message
      return c.json(body, domainStatus[err.kind])
    }
    // Every database connection stayed busy (or the database did not answer) for the whole
    // DATABASE_CONNECTION_TIMEOUT. Temporary: the client may retry. One line, no stack.
    if (isConnectionTimeout(err)) {
      logLine(c, 'ERROR', () => `database connection unavailable (${summary(err)})`)
      c.header('Retry-After', DATABASE_RETRY_AFTER_SECONDS)
      return c.json({ error: 'service_unavailable' }, 503)
    }
    logError(c, '', err)
    return c.json({ error: 'internal_error' }, 500)
  })
  // First, so it also covers what every later middleware, route and onError answers.
  app.use(
    '*',
    securityHeaders({
      hsts: strictTransportSecurity(publicUrl, hstsMaxAge),
      routingFormsEnabled,
    }),
  )
  // The private TLS listener is never reachable through public routing or the SPA.
  app.all('/internal/tls/ask/*', (c) => c.body(null, 403, { 'Cache-Control': 'no-store' }))
  const resolveClientIp = clientIp(trustedProxies)
  mountMailFeedback(app, resolveClientIp, mailFeedback)
  mountCalendarReplies(app, resolveClientIp, calendarReplyIngress)
  // Hard-off answers even precede the general auth credential and body checks.
  ssoOidcSignIn?.mount({ app, publicUrl, requestLogger, clientIp: resolveClientIp })
  ssoSamlSignIn?.mount({ app, publicUrl, requestLogger, clientIp: resolveClientIp })
  app.use('/api/*', resolveClientIp)
  app.use('/api/v1/*', noStoreByDefault)
  app.use(`${OG_IMAGE_PREFIX}/*`, noStoreByDefault)
  // Routing submissions and continuations count even when credentials or body lengths are refused.
  app.use('/api/v1/*', routeRateLimits({ beforeBodyLimit: true }))
  // Provisioning credentials never fall back to a browser cookie on another surface.
  app.use('*', async (c, next) => {
    if (
      /^Bearer[ \t]+scim_/i.test(c.req.header('authorization') ?? '') &&
      !c.req.path.startsWith('/scim/v2/')
    ) {
      c.header('Cache-Control', 'no-store')
      // Match registered route templates so these session-only writes return uniform
      // denial without letting a provisioning credential reach any resolver.
      if (
        matchedRoutes(c).some(
          ({ path }) =>
            path ===
              '/api/v1/organizations/:organizationId/provisioning/users/:scimUserId/renew-claim' ||
            /^\/api\/v1\/team\/bookings\/(?::id\/handoff-(?:offers|preview)|handoff-runs)(?:\/|$)/.test(
              path,
            ),
        )
      )
        return c.json({ error: 'team_management_access_denied' }, 403)
      c.header('WWW-Authenticate', 'Bearer')
      return c.json({ error: 'unauthorized' }, 401)
    }
    await next()
  })
  app.use('/embed/*', async (c, next) => {
    c.header('Cache-Control', 'no-store')
    c.header('Referrer-Policy', 'no-referrer')
    const url = new URL(c.req.url)
    const parent = embedParent(url, embedOrigins)
    if (
      !parent ||
      (cloudEmbed && !(await allowsCloudEmbed(cloudEmbed, url, parent, scimResourcesEnabled)))
    )
      return c.json({ error: 'embedding_not_allowed' }, 403)
    c.set('approvedEmbedParent', parent)
    await next()
  })
  app.use('/oauth/*', async (c, next) => {
    await next()
    c.res.headers.set('Cache-Control', 'no-store')
    c.res.headers.set('Referrer-Policy', 'no-referrer')
  })
  app.use('/api/*', requestLogger)
  // 64 KB unless the route declares more (routeBodyLimit). A Content-Length over the limit
  // gets 413 here; any other body is counted while whoever needs it reads it, so the size
  // check precedes every read without reading anything itself.
  app.use('/api/*', apiBodyLimit())
  // Routes' rate limits. Neither they nor the route's authentication read the body: a client
  // over its limit gets 429, an unknown one 401, before the server reads what it sends.
  app.use('/api/v1/*', routeRateLimits())
  // Checks the body while the route reads it. Not /api/auth: Better Auth reads the raw
  // request body itself.
  app.use('/api/v1/*', jsonTextGuard)
  app.use('/api/v1/*', unclassifiedScopeGuard)
  // MCP replies can contain private capabilities. Apply privacy headers even to refusals.
  app.use(
    '/mcp/*',
    noStoreByDefault,
    async (c, next) => {
      await next()
      c.res.headers.set('Referrer-Policy', 'no-referrer')
    },
    requestLogger,
    resolveClientIp,
    apiBodyLimit(),
  )
  app.use('/.well-known/*', resolveClientIp)

  app.post('/api/sms/twilio', (c) => (smsInbound ? smsInbound(c.req.raw) : c.notFound()))
  mountStripeWebhook(app, stripeWebhook)

  app.openapi(healthRoute, async (c) => {
    try {
      await checkDb()
      return c.json({ status: 'ok' as const, database: 'ok' as const }, 200)
    } catch {
      return c.json({ status: 'degraded' as const, database: 'unreachable' as const }, 503)
    }
  })

  // Better Auth's own protocol (sign-in, sign-out, sessions, organizations, API keys); it
  // follows Better Auth's versioning, not ours, so it lives outside /api/v1.
  // Count even malformed requests that are refused before reaching Better Auth. This is
  // the provider's 30/minute authorize limit, independent of NODE_ENV.
  // Mounted exactly when the MCP module accepts OAuth grants, which the composition root
  // enables together with the provider: there is no separate switch to forget. With OAuth
  // off the provider has no authorize endpoint and dispatch stays as it was.
  if (mcp?.oauth) {
    const authorizeLimit = rateLimit(createRateLimiter({ limit: 30, windowSeconds: 60 }))
    for (const path of ['/api/auth/oauth2/authorize', '/api/auth/oauth2/authorize/']) {
      app.use(path, authorizeLimit)
      app.on(['GET', 'POST'], path, async (c) => {
        if (!(await validMcpAuthorization(c.req.raw, publicUrl))) return mcpAuthorizationError(c)
        const response = await authHandler(withClientIp(c.req.raw, c.var.clientIp))
        let location = response.headers.get('location')
        if (!location && response.headers.get('content-type')?.includes('application/json')) {
          const value = (await response.clone().json()) as { url?: unknown; redirect_uri?: unknown }
          const target = value.url ?? value.redirect_uri
          if (typeof target === 'string') location = target
        }
        if (location) {
          const redirect = new URL(location, publicUrl)
          // A missing/invalid client or redirect URI is not an instruction to navigate.
          // Render all authorize errors here, including the provider's local error URL.
          if (
            redirect.searchParams.has('error') ||
            new URLSearchParams(redirect.hash.slice(1)).has('error')
          )
            return mcpAuthorizationError(c)
        }
        return response
      })
    }
  }
  ssoMailboxProof?.mount({
    app,
    resolveCaller,
    publicUrl,
    scimMappingConsentEnabled: scimResourcesEnabled,
  })
  ssoOidcSignIn?.mountInvitationAcceptance(app, publicUrl)
  app.on(['GET', 'POST'], '/api/auth/*', (c) =>
    authHandler(withClientIp(c.req.raw, c.var.clientIp)),
  )

  app.openAPIRegistry.registerComponent('securitySchemes', 'apiKey', {
    type: 'http',
    scheme: 'bearer',
    description: 'An API key (hm_…), created through POST /api/auth/api-key/create',
  })
  app.openAPIRegistry.registerComponent('securitySchemes', 'session', {
    type: 'apiKey',
    in: 'cookie',
    name: 'better-auth.session_token',
    description: 'The web app session (prefixed __Secure- on https)',
  })

  // Authenticated routes list this middleware; it provides c.var.principal.
  const allowedOrigin = new URL(publicUrl).origin
  const caller = requireCaller(resolveCaller, { allowedOrigin })
  const capabilities = ssoTeamReads?.capabilities
  const meCaller =
    capabilities && ssoRetained(capabilities)
      ? requireCaller(resolveCaller, { allowedOrigin, includeSsoRecoveryTeams: true })
      : caller

  const privateDiscovery = createMiddleware<CallerEnv>(async (c, next) => {
    c.header('Cache-Control', 'private, no-store')
    c.header('Vary', 'Cookie, Authorization')
    await next()
  })
  const entitlementPath = '/api/v1/organizations/{organizationId}/entitlements'
  app.openapi(
    createRoute({
      method: 'get',
      path: entitlementPath,
      operationId: 'getOrganizationEntitlements',
      summary: 'Read the current organization’s effective features and limits',
      description:
        'The path must match the active session organization or the organization bound to a read or full API key. Unavailable discovery means unknown.',
      security: authenticated,
      middleware: [privateDiscovery, caller] as [typeof privateDiscovery, typeof caller],
      request: { params: z.object({ organizationId: z.uuid() }) },
      responses: {
        200: {
          description: 'Effective organization entitlements',
          content: json(OrganizationEntitlements),
        },
        ...errorResponses({
          400: 'invalid_request',
          403: 'sso_required or team_management_access_denied',
          404: 'organization_not_found',
        }),
        503: { description: 'service_unavailable', content: json(ErrorBody) },
      },
    }),
    async (c) => {
      const { organization } = c.var.principal
      if (c.req.valid('param').organizationId.toLowerCase() !== organization.id)
        return c.json({ error: 'organization_not_found' }, 404)
      if (!discoverEntitlements) throw new EntitlementUnavailable()
      return c.json(await discoverEntitlements(organization), 200)
    },
  )

  const meRoute = createRoute({
    method: 'get',
    path: '/api/v1/me',
    summary: 'The caller and the organization they act in',
    security: authenticated,
    middleware: [privateDiscovery, meCaller] as [typeof privateDiscovery, typeof meCaller],
    responses: {
      200: { description: 'The signed-in caller', content: json(Me) },
      401: { description: 'No valid session or API key', content: json(ErrorBody) },
      429: { description: "The API key's rate limit is used up", content: json(ErrorBody) },
    },
  })
  app.openapi(meRoute, async (c) => {
    const principal = c.var.principal
    const identity: z.infer<typeof Me> = describeCaller(principal)
    const access = await restTeamReadAccess(c)?.()
    if (access?.allowed === false) {
      // Keep the active context ID needed for enrollment, without exposing team metadata.
      identity.organization = { ...identity.organization, name: '', slug: '' }
    } else if (discoverEntitlements && apiKeyAllows(principal, `GET ${entitlementPath}`)) {
      try {
        const entitlements = await discoverEntitlements(principal.organization)
        identity.organization = { ...identity.organization, entitlements }
      } catch (error) {
        // Keep identity and recovery accessible when the organization policy cannot be read.
        if (!(error instanceof EntitlementUnavailable)) throw error
      }
    }
    const sso =
      ssoTeamReads &&
      !access?.suspended &&
      (await readSsoMe(
        ssoTeamReads,
        principal,
        c.req.raw.headers,
        publicUrl,
        access?.policy ?? null,
        access?.stored,
      ))
    const ssoRecoveryTeams = !access?.suspended && c.var.ssoRecoveryTeams
    const teamPermissions =
      teamPermissionsDb &&
      (await describeTeamManagementPermissions(
        teamPermissionsDb,
        principal,
        access?.allowed !== false,
      ))
    return c.json(
      {
        ...identity,
        ...teamPermissions,
        ...(sso && { sso }),
        ...(ssoRecoveryTeams && { ssoRecoveryTeams }),
      },
      200,
    )
  })

  const routeContext = { app, caller, scimResourcesEnabled, calendarRepliesEnabled }
  for (const register of routes) register(routeContext)
  const mappingAdministration = scimResourcesEnabled ? scim?.mappingAdministration : undefined
  mappingAdministration?.route(routeContext)
  mcp?.mount({
    app,
    resolveCaller: rawResolver,
    budgetDb: teamPermissionsDb,
    publicUrl,
    ssoTeamReads,
    ...(mappingAdministration && { additionalTools: mappingAdministration.tools }),
  })
  mountScim(app, scim, trustedProxies, publicUrl)

  // The product API is versioned under /api/v1 (agents depend on it for years);
  // /api/health is operational and stays unversioned. doc31 renders schemas the 3.1 way:
  // nullable fields as `type: [..., "null"]` (3.1 has no `nullable` keyword).
  app.doc31('/api/v1/openapi.json', {
    openapi: '3.1.0',
    info: { title: 'Hourmere API', version: VERSION },
  })

  if (eventOgImageDb) mountEventOgImages(app, eventOgImageDb, scimResourcesEnabled)
  app.all('/api/*', apiNotFound)

  // Where emailed sign-in links lead; served here, ahead of the web app.
  app.get(MAGIC_LINK_CONFIRM_PATH, signInConfirmPage)
  if (hostMailControls)
    registerHostMailControls(app, { publicUrl, trustedProxies, ...hostMailControls })
  if (waitlist) registerWaitlistConfirmation(app, { publicUrl, trustedProxies, ...waitlist })

  // Explicit discovery routes are mounted above. Unknown well-known resources must never
  // resolve to a static file or the SPA, including on self-hosted instances.
  app.all('/.well-known/*', (c) => c.text('Not found', 404))

  if (webDist) {
    // serveStatic resolves paths against the working directory.
    const root = relative(process.cwd(), webDist) || '.'
    app.on('GET', ['/app/sw.js', '/app/manifest.webmanifest'], pwaStatic(root))
    // Vite's hashed bundles never change, so cache them for a year. A missing bundle (an old
    // tab asking for a file from the previous deploy) is a real 404, not the app's HTML.
    app.use('/assets/*', async (c, next) => {
      await next()
      if (c.res.status === 200)
        c.res.headers.set('Cache-Control', 'public, max-age=31536000, immutable')
    })
    app.get('/assets/*', serveStatic({ root }))
    app.get('/assets/*', (c) => c.text('Not found', 404))
    // The stable widget and translation URLs must pick up upgrades on every visit.
    // Keep an ETag so unchanged scripts can be validated without downloading them again.
    const widgetLocaleScript = /^\/hourmere-embed-locale-[^/]+\.js$/
    const validateWidgetScript = etag()
    const cacheWidgetScript = createMiddleware(async (c, next) => {
      await validateWidgetScript(c, next)
      c.res.headers.set('Cache-Control', 'no-cache')
    })
    app.use('/hourmere-embed.js', cacheWidgetScript)
    app.use('*', (c, next) =>
      widgetLocaleScript.test(c.req.path) ? cacheWidgetScript(c, next) : next(),
    )
    // The app shell must be revalidated on every load; a cached index.html would keep
    // pointing at bundles from the previous deploy, which now return 404.
    app.use('*', async (c, next) => {
      await next()
      if (c.res.headers.get('content-type')?.startsWith('text/html')) {
        if (!c.res.headers.has('Cache-Control')) c.res.headers.set('Cache-Control', 'no-cache')
      }
    })
    app.use('*', serveStatic({ root }))
    if (eventOgImageDb)
      app.get(
        '*',
        bookingPreviewMetadata(
          webDist,
          publicUrl,
          domainRouting?.policy && { db: eventOgImageDb, scimResourcesEnabled },
        ),
      )
    app.get(
      '*',
      (c, next) => {
        if (widgetLocaleScript.test(c.req.path)) return c.text('Not found', 404)
        return next()
      },
      serveStatic({ root, path: 'index.html' }),
    )
  }

  return app
}
