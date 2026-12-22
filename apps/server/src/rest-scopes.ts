import { type OpenAPIHono, z } from '@hono/zod-openapi'
import {
  API_KEY_NATIVE_REST_BOUNDARIES,
  API_KEY_REST_OPERATIONS,
  type CallerResolver,
  type Principal,
  requireApiKeyOperation,
  SCIM_MAPPING_SCOPE_OPERATIONS,
} from '@hourmere/auth'
import { auditActor } from '@hourmere/db/audit'
import type { BookingOrigin } from '@hourmere/scheduling'
import type { Context, Handler, MiddlewareHandler } from 'hono'
import { createMiddleware } from 'hono/factory'
import { matchedRoutes } from 'hono/route'
import { isRouteBodyLimit } from './body-limit.ts'
import { withClientIpHeader } from './client-ip.ts'
import { ErrorBody, json } from './openapi.ts'
import { isRouteRateLimit } from './rate-limit.ts'
import { teamReadMiddleware, teamReadRoute } from './sso-read-routes.ts'
import type { SsoTeamReadDeps } from './sso-team-reads.ts'
import { teamWriteMiddleware } from './sso-write-middleware.ts'
import { teamWriteRoute } from './sso-write-routes.ts'

// Bound from the declared route at registration, never from a caller-controlled URL.
const operations = new WeakMap<Context, string>()
const auditPrincipals = new WeakMap<Context, Extract<Principal, { kind: 'api_key' }>>()

/** Preserve public capability/idempotency semantics while attributing a validated key. */
export function publicBookingAuditOrigin(
  c: Context,
  source: BookingOrigin['source'] = 'web',
): BookingOrigin {
  const principal = auditPrincipals.get(c)
  return { source, apiKeyId: null, ...(principal ? { audit: auditActor(principal) } : {}) }
}

/** Routed and series booking retries are bound to the credential that made the booking. */
export function credentialBoundBookingOrigin(c: Context): BookingOrigin {
  const principal = auditPrincipals.get(c)
  return principal
    ? {
        source: 'api',
        apiKeyId: principal.apiKeyId,
        actorUserId: principal.user.id,
        audit: auditActor(principal),
      }
    : { source: 'web', apiKeyId: null }
}

// The check of each featureGate middleware, and the gate of the route a request matched.
const gateChecks = new WeakMap<object, () => void>()
const routeGates = new WeakMap<Context, () => void>()
// requireCaller's middleware: the only one that validates credentials before a featureGate.
const credentialMiddlewares = new WeakSet<object>()

/** Marks requireCaller's middleware, which may precede a featureGate. */
export function credentialMiddleware<T extends object>(middleware: T): T {
  credentialMiddlewares.add(middleware)
  return middleware
}

/** Runs a feature check, which must answer synchronously: anything it returns means off. */
function runCheck(check: () => void) {
  const result: unknown = check()
  if (result === undefined) return
  // A promise's rejection would otherwise go unhandled; its outcome is never waited for.
  if (result instanceof Promise) result.catch(() => {})
  throw new Error('A feature check must be synchronous')
}

/**
 * Route middleware for an operation of a feature that can be switched off: `check` throws
 * the feature's error (a DomainError) while it is off. List it last in the route's
 * `middleware`, after nothing but the caller, rateLimit and routeBodyLimit (createApp counts
 * and enforces those two up front); registration refuses anything else. The route's scope
 * binding then also runs `check` right after credential validation and before the API-key
 * scope check: in requireCaller, and where the binding validates a supplied bearer itself
 * (public and unclassified operations). The middleware runs it where it is listed, which is
 * what meets an anonymous request. So the transport checks (body limit, rate limits) and
 * credential validation are unchanged, and every caller with valid credentials, or none,
 * gets the same refusal before any scope or role check, lookup, body read or input
 * validation. OpenAPI routes only (`app.openapi`): run anywhere else, it refuses every
 * request with an error.
 */
export function featureGate(check: () => void): MiddlewareHandler {
  const gate = createMiddleware(async (c, next) => {
    if (!routeGates.has(c)) throw new Error('featureGate is only for app.openapi routes')
    runCheck(check)
    await next()
  })
  gateChecks.set(gate, check)
  return gate
}

// These native protocols authenticate through their own state/signature, or are public
// operational metadata. A new unclassified product route never inherits an exemption.
const nativeProtocols = new Set(API_KEY_NATIVE_REST_BOUNDARIES)
const restPolicies = new Map(
  [...API_KEY_REST_OPERATIONS, ...SCIM_MAPPING_SCOPE_OPERATIONS.rest].map((operation) => [
    operation.id,
    operation,
  ]),
)
// These browser-only routes recheck and consume recovery authority inside their write transaction.
const recoveryWrites = new Set([
  'PUT /api/v1/team/sso/policy',
  'POST /api/v1/team/sso/providers',
  'PATCH /api/v1/team/sso/providers/{providerId}',
  'POST /api/v1/team/sso/providers/{providerId}/test',
  'POST /api/v1/team/sso/providers/{providerId}/activation',
])

async function checkBearer(
  c: Context,
  resolveCaller: CallerResolver,
  operationId: string,
  gate?: () => void,
) {
  const headers = withClientIpHeader(c.req.raw.headers, c.var.clientIp)
  headers.delete('cookie')
  const result = await resolveCaller(headers)
  if (!result.ok) {
    if (result.error === 'rate_limited') {
      if (result.retryAfterSeconds !== null)
        c.header('Retry-After', String(result.retryAfterSeconds))
      return c.json({ error: 'rate_limited' }, 429)
    }
    c.header('WWW-Authenticate', 'Bearer')
    return c.json({ error: 'unauthorized' }, 401)
  }
  if (result.principal.kind !== 'api_key') {
    c.header('WWW-Authenticate', 'Bearer')
    return c.json({ error: 'unauthorized' }, 401)
  }
  if (gate) runCheck(gate)
  requireApiKeyOperation(result.principal, operationId)
  auditPrincipals.set(c, result.principal)
}

/** Called after authentication, before validation or any resource lookup. */
export function requireRestApiKeyOperation(c: Context, principal: Principal) {
  // A switched-off feature answers before the scope decision (see featureGate).
  const gate = routeGates.get(c)
  if (gate) runCheck(gate)
  const operationId = operations.get(c) ?? ''
  // Native session-only services retain their existing credential-boundary errors.
  if (restPolicies.get(operationId)?.authentication === 'session_only') return
  requireApiKeyOperation(principal, operationId)
}

/**
 * Bind every OpenAPI registration to its stable method/template ID. Public booking and
 * manage-link operations additionally validate a supplied bearer before their validators.
 * Anonymous calls keep their original capability, source and idempotency semantics.
 */
export function installRestApiKeyScopes(
  app: OpenAPIHono,
  resolveCaller: CallerResolver,
  notFoundHandler: Handler,
  ssoTeamReads?: SsoTeamReadDeps & { publicUrl: string },
) {
  const boundHandlers = new WeakSet()
  const register = app.openapi
  app.openapi = (route, handler, hook) => {
    const operationId = `${route.method.toUpperCase()} ${route.path}`
    const policy = restPolicies.get(operationId)
    const middleware = route.middleware
    const routeMiddleware = Array.isArray(middleware) ? middleware : middleware ? [middleware] : []
    const firstGate = routeMiddleware.findIndex((entry) => gateChecks.has(entry))
    if (
      firstGate !== -1 &&
      !(
        routeMiddleware.slice(firstGate).every((entry) => gateChecks.has(entry)) &&
        routeMiddleware
          .slice(0, firstGate)
          .every(
            (entry) =>
              credentialMiddlewares.has(entry) ||
              isRouteRateLimit(entry) ||
              isRouteBodyLimit(entry),
          )
      )
    )
      throw new Error(
        `${operationId}: featureGate must come last, after only the caller, rateLimit and routeBodyLimit`,
      )
    const checks = routeMiddleware.flatMap((entry) => gateChecks.get(entry) ?? [])
    const gate = checks.length
      ? () => {
          for (const check of checks) runCheck(check)
        }
      : undefined
    const scope = createMiddleware(async (c, next) => {
      operations.set(c, operationId)
      if (gate) routeGates.set(c, gate)
      if (
        (policy?.authentication === 'optional_key' ||
          (!policy && !nativeProtocols.has(operationId))) &&
        c.req.raw.headers.has('authorization')
      ) {
        const refused = await checkBearer(c, resolveCaller, operationId, gate)
        if (refused) return refused
      }
      await next()
    })
    boundHandlers.add(scope)
    const forbiddenResponse = route.responses[403]
    const forbiddenDescription =
      forbiddenResponse && 'description' in forbiddenResponse
        ? forbiddenResponse.description
        : 'Forbidden'
    const protectedByScope =
      policy?.authentication === 'key' || policy?.authentication === 'optional_key'
    const protectedRead = teamReadRoute(operationId)
    const protectedWrite = teamWriteRoute(operationId)
    const forbiddenJson =
      forbiddenResponse && 'content' in forbiddenResponse
        ? forbiddenResponse.content?.['application/json']
        : undefined
    const forbiddenSchema = forbiddenJson && 'schema' in forbiddenJson && forbiddenJson.schema
    const forbiddenContent =
      protectedWrite && forbiddenSchema instanceof z.ZodType && forbiddenSchema !== ErrorBody
        ? json(z.union([forbiddenSchema, ErrorBody]))
        : json(ErrorBody)
    return register(
      {
        ...route,
        middleware: [
          scope,
          ...routeMiddleware,
          ...(ssoTeamReads && protectedRead
            ? [teamReadMiddleware(ssoTeamReads, protectedRead)]
            : []),
          ...(ssoTeamReads && protectedWrite
            ? [
                teamWriteMiddleware(
                  ssoTeamReads,
                  recoveryWrites.has(operationId) ? ssoTeamReads.publicUrl : undefined,
                ),
              ]
            : []),
        ],
        responses: {
          ...route.responses,
          ...((protectedByScope || protectedRead || protectedWrite) && {
            403: {
              description:
                forbiddenDescription +
                (policy?.authentication === 'key' || policy?.authentication === 'session_only'
                  ? `. entitlement_denied: The organization lacks the requested feature or capacity (key)${protectedByScope ? '' : '.'}`
                  : '') +
                (protectedByScope
                  ? '. insufficient_scope: This API key does not allow this operation.'
                  : '') +
                (protectedRead || protectedWrite
                  ? ' sso_required: This team requires a current SSO proof.'
                  : ''),
              content: forbiddenContent,
            },
          }),
          ...(protectedByScope &&
            !route.responses[429] && {
              429: {
                description: 'rate_limited. Retry-After gives the delay in seconds.',
                content: json(ErrorBody),
              },
            }),
          ...(policy?.authentication === 'optional_key' && {
            401: { description: 'The supplied API key is invalid', content: json(ErrorBody) },
          }),
        },
      },
      handler,
      hook,
    )
  }

  // CI requires OpenAPI registration, but a forgotten bare Hono handler must also fail
  // closed at runtime. Inspect registered handlers, never infer permission from a URL.
  // Mount this after transport/rate guards and before product handlers in createApp.
  return createMiddleware(async (c, next) => {
    // Earlier matches are transport middleware. The next registered handler is either
    // a real operation (including bare ALL handlers) or the explicit API 404 fallback.
    const first = matchedRoutes(c)[c.req.routeIndex + 1]
    if (first?.handler === notFoundHandler) return next()
    if (first && boundHandlers.has(first.handler)) return next()
    const id = first ? `${first.method} ${first.path}` : ''
    if (restPolicies.get(id)?.authentication === 'public_metadata') return next()
    const matchedOperation = first && `${c.req.method} ${first.path}`
    if (
      ssoTeamReads &&
      matchedOperation &&
      (teamReadRoute(matchedOperation) || teamWriteRoute(matchedOperation))
    )
      throw new Error('Team operation must be registered with app.openapi')
    if (c.req.raw.headers.has('authorization')) {
      const refused = await checkBearer(c, resolveCaller, '')
      if (refused) return refused
    }
    await next()
  })
}
