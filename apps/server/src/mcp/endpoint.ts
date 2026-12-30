// The remote MCP server: Streamable HTTP at /mcp on the same server as the REST API,
// stateless, authenticated with API keys or optional OAuth grants. See https://hourmere.com/docs/mcp.
import type { OpenAPIHono } from '@hono/zod-openapi'
import {
  API_KEY_MCP_OPERATIONS,
  type CallerResolver,
  type createMcpOAuthResolver,
  escapeControlCharacters,
  inspectLogDetails,
  redactLogDetails,
} from '@hourmere/auth'
import type { Db } from '@hourmere/db'
import { type AuthInfo, createMcpHandler, McpServer } from '@modelcontextprotocol/server'
import type { Context } from 'hono'
import { createMiddleware } from 'hono/factory'
import { routeBodyLimit } from '../body-limit.ts'
import { withClientIpHeader } from '../client-ip.ts'
import { budgetedResolver, chargeOrganization } from '../organization-budget.ts'
import { createRateLimiter } from '../rate-limit.ts'
import { BOOKING_BODY_LIMIT } from '../routes/public.ts'
import { teamReadRoute } from '../sso-read-routes.ts'
import { requireTeamRead, type SsoTeamReadDeps, teamReadAccess } from '../sso-team-reads.ts'
import { withTeamWriteAccess } from '../sso-write-middleware.ts'
import { teamWriteTool } from '../sso-write-routes.ts'
import { VERSION } from '../version.ts'
import { hiddenVersionedTools } from './team-tools.ts'
import {
  clip,
  type McpCaller,
  prepareTools,
  registerTools,
  type Tool,
  type ToolCall,
} from './tools.ts'

export const MCP_PATH = '/mcp'

/**
 * Booking tools use the REST booking body limit. A largest legal booking body takes about
 * 1.23 MB with every character escaped, leaving room within 2 MB for the bounded series
 * preview, public link selector, idempotency key and JSON-RPC envelope.
 */
export const MCP_BODY_LIMIT = BOOKING_BODY_LIMIT

const SERVER_INFO = { name: 'hourmere', title: 'Hourmere', version: VERSION }

const INSTRUCTIONS = `Hourmere schedules meetings. You act as the user in the organization bound to your API key or OAuth grant (whoami tells you who that is).
To book time with someone, call find_available_slots for their event type (handle and slug come from their booking link https://<host>/<handle>/<slug>), then create_booking with the exact start of one of the returned slots.
Times are RFC 3339: results give each time in UTC (Z) and, where you pass a timeZone, in that IANA time zone too.
create_booking returns a manageToken once for a new booking (idempotent replays return null): keep it to reschedule or cancel as the invitee. reschedule_booking with manageToken returns a new token; the previous response token stays on the cancelled booking. Tokens from invitee emails follow the meeting.
For host flows, use bookingId from list_bookings to reschedule or cancel a booking you host in this organization. Host reschedules return manageToken: null and preserve the invitee's existing token on the successor; they never reveal an invitee token. For a series occurrence, use the primary booker’s seriesManageToken with ordinal and expectedRevision from get_booking_series. A series move returns manageToken: null, and cancel_booking returns the cancelled occurrence. When answering a host request as the invitee, include rescheduleRequestId to safely replay the same pick or cancellation. Never automatically retry ordinary reschedules.`

const REFRESH_DISCOVERY =
  'Reconnect or refresh tool discovery when switching API keys; the available tools depend on the key scope.'

function instructionsFor(caller: McpCaller): string {
  if (caller.kind !== 'api_key') return INSTRUCTIONS
  if (caller.apiKeyScope === 'read')
    return `Hourmere schedules meetings. This API key allows discovery and inspection only. Use whoami to inspect the bound user, organization and API key scope. Use the available tools to inspect profiles, event types, schedules, integrations, bookings and available slots. This connection cannot change bookings or configuration. Times are RFC 3339; returned times are UTC unless an IANA time zone is requested. ${REFRESH_DISCOVERY}`
  if (caller.apiKeyScope === 'bookings')
    return `${INSTRUCTIONS}\nThis API key allows booking workflows, including retries for an existing booking's meeting and your own calendar copy. It does not allow raw schedule or integration-account discovery or configuration changes. ${REFRESH_DISCOVERY}`
  return `${INSTRUCTIONS}\n${REFRESH_DISCOVERY}`
}

/** The MCP module as createApp mounts it. */
export interface McpModule {
  /**
   * Whether OAuth grants authenticate /mcp. createApp reads the authorize boundary from
   * this, so the provider's authorize endpoint cannot be enabled without its guard.
   */
  readonly oauth: boolean
  mount(shared: {
    app: OpenAPIHono
    /** The REST resolver handles API keys; optional OAuth is verified separately. */
    resolveCaller: CallerResolver
    budgetDb?: Db | undefined
    /** PUBLIC_URL: the only origin browsers may send requests from. */
    publicUrl: string
    ssoTeamReads?: SsoTeamReadDeps | undefined
    /** Tools for in-process resource tests, supplied only while those resources are mounted. */
    additionalTools?: readonly Tool[]
  }): void
}

type McpEnv = { Variables: { mcpCaller: McpCaller } }

/** Longest text of one log line, before escaping. */
const MAX_LOG_TEXT = 2000

/**
 * Redacts diagnostic text before clipping and escaping it, since tool errors can repeat
 * client input. Bound the length so an authenticated client cannot fill the disk.
 */
function logLine(level: 'ERROR' | 'WARN', what: string, detail: unknown): void {
  const shown =
    typeof detail === 'string'
      ? detail
      : inspectLogDetails(detail, {
          maxStringLength: MAX_LOG_TEXT,
          maxArrayLength: 20,
        })
  const text = clip(redactLogDetails(`${what}${shown}`), MAX_LOG_TEXT)
  const log = level === 'ERROR' ? console.error : console.warn
  log(`${new Date().toISOString()} ${level} ${escapeControlCharacters(text)}`)
}

const teamReadTools = new Set(
  API_KEY_MCP_OPERATIONS.filter((op) => op.rest.some(teamReadRoute)).map((op) => op.id),
)

/** Whether the tool's calls pass the team read proof check before argument parsing. */
export function teamReadTool(toolName: string, mode: string | undefined): boolean {
  return teamReadTools.has(mode === undefined ? `mcp:${toolName}` : `mcp:${toolName}:${mode}`)
}

/**
 * The caller as the SDK carries it to the tools. Verification happened in front of the
 * handler (it never reads credentials itself), so the key's secret is not passed on: the
 * SDK only needs `token` for OAuth helpers that are not used here.
 */
function toAuthInfo(
  caller: McpCaller,
  trustedIp: string | undefined,
  ssoTeamReads: SsoTeamReadDeps | undefined,
): AuthInfo {
  // The transport principal is shared by every call in this HTTP request.
  // Writes still recheck authorization in their own transactions.
  const check = ssoTeamReads && teamReadAccess(ssoTeamReads, caller)
  const checkTeamRead: ToolCall['checkTeamRead'] =
    check &&
    (async (toolName, mode) => {
      if (!teamReadTool(toolName, mode)) return
      const access = await check()
      requireTeamRead(access)
      return access
    })
  const runTeamWrite: ToolCall['runTeamWrite'] =
    ssoTeamReads &&
    check &&
    ((tool, mode, run) =>
      teamWriteTool(tool, mode) ? withTeamWriteAccess(ssoTeamReads, caller, check, run) : run())
  return {
    token: '',
    clientId: caller.kind === 'api_key' ? caller.apiKeyId : caller.clientId,
    scopes: caller.kind === 'oauth' ? [...caller.scopes] : [],
    extra: { caller, trustedIp, checkTeamRead, runTeamWrite },
  }
}

function callerOf(authInfo: AuthInfo | undefined): McpCaller {
  const caller = authInfo?.extra?.caller as McpCaller | undefined
  // Only reachable if a request got past the endpoint without authentication.
  if (caller?.kind !== 'api_key' && caller?.kind !== 'oauth')
    throw new Error('MCP request without an authenticated caller')
  return caller
}

/**
 * 401 with the RFC 6750 challenge: `error="invalid_token"` when a bearer token was sent but
 * is not valid, a bare `Bearer` when there was none. OAuth adds resource metadata below.
 */
const unauthorized = (c: Context, message: string, invalidToken = false) => {
  c.header('WWW-Authenticate', invalidToken ? 'Bearer error="invalid_token"' : 'Bearer')
  return c.json({ error: 'unauthorized', message }, 401)
}

const BEARER = /^Bearer[ \t]+\S/i

/**
 * Authenticates with `Authorization: Bearer hm_…` only. Cookies are dropped before caller
 * resolution, so a browser's session can never act through this JSON-RPC endpoint, which
 * pages on any site could post to (CSRF). Per-key rate limits apply as for REST: resolving
 * the key counts the request.
 */
/** OAuth MCP calls per consent and minute. Exported so tests can fill a window directly. */
export const oauthLimits = createRateLimiter({ limit: 120, windowSeconds: 60 })

function requireApiKey(
  resolveCaller: CallerResolver,
  db: Db | undefined,
  oauth?: McpEndpointOptions['oauth'],
  publicUrl?: string,
) {
  return createMiddleware<McpEnv>(async (c, next) => {
    if (c.req.header('authorization') === undefined) {
      return unauthorized(
        c,
        oauth
          ? 'Connect with OAuth or send an API key as Authorization: Bearer hm_…; session cookies do not authenticate MCP requests'
          : c.req.header('cookie') === undefined
            ? 'Send an API key as Authorization: Bearer hm_…'
            : 'The MCP endpoint does not accept session cookies; send an API key as Authorization: Bearer hm_…',
      )
    }
    if (oauth && !/^Bearer[ \t]+hm_/i.test(c.req.header('authorization') ?? '')) {
      const result = await oauth.resolve(c.req.raw)
      if (!result.ok) {
        c.header(
          'WWW-Authenticate',
          `Bearer resource_metadata="${new URL('/.well-known/oauth-protected-resource/mcp', publicUrl).href}", error="${result.error}"${result.error === 'insufficient_scope' ? ', scope="mcp:tools"' : ''}`,
        )
        return c.json({ error: result.error }, result.error === 'insufficient_scope' ? 403 : 401)
      }
      const retry =
        oauthLimits.hit(result.principal.oauthConsentId) ??
        (await chargeOrganization(db, result.principal.organization.id))
      if (retry !== undefined) {
        c.header('Retry-After', String(retry))
        return c.json({ error: 'rate_limited' }, 429)
      }
      c.set('mcpCaller', result.principal)
      return next()
    }
    const headers = withClientIpHeader(c.req.raw.headers, c.var.clientIp)
    headers.delete('cookie')
    const result = await resolveCaller(headers)
    if (!result.ok) {
      if (result.error === 'rate_limited') {
        if (result.retryAfterSeconds !== null)
          c.header('Retry-After', String(result.retryAfterSeconds))
        return c.json({ error: 'rate_limited' }, 429)
      }
      return unauthorized(
        c,
        'The API key is malformed, unknown, expired or revoked',
        BEARER.test(c.req.header('authorization') ?? ''),
      )
    }
    // With an Authorization header the resolver only accepts API keys; checked regardless.
    if (result.principal.kind !== 'api_key') {
      return unauthorized(c, 'Send an API key as Authorization: Bearer hm_…')
    }
    c.set('mcpCaller', result.principal)
    await next()
  })
}

/**
 * DNS rebinding and cross-site protection (MCP Streamable HTTP, "Security"): a request with
 * an Origin header comes from a web page, and only Hourmere's own pages may send one.
 * Clients that are not browsers send no Origin and pass.
 */
function checkOrigin(allowedOrigin: string) {
  return createMiddleware(async (c, next) => {
    const origin = c.req.header('origin')
    if (origin !== undefined && origin !== allowedOrigin) {
      return c.json(
        { error: 'forbidden', message: 'MCP requests from web pages on other sites are refused' },
        403,
      )
    }
    await next()
  })
}

/** Responses carry private data and depend on the caller: never cached, errors included. */
const noStore = createMiddleware(async (c, next) => {
  await next()
  c.res.headers.set('Cache-Control', 'no-store')
})

/**
 * Stateless Streamable HTTP: one POST per JSON-RPC message, no sessions, no GET stream,
 * so any instance can answer any request. 2026-07-28 clients and 2025-era clients (which
 * still send `initialize`) are both served; GET and DELETE, the 2025 session operations,
 * are answered 405 as the specification asks of servers without sessions.
 */
function postOnly() {
  return createMiddleware(async (c, next) => {
    if (c.req.method !== 'POST') {
      c.header('Allow', 'POST')
      return c.json(
        {
          error: 'method_not_allowed',
          message: 'This MCP endpoint is stateless: send each JSON-RPC message as a POST',
        },
        405,
      )
    }
    await next()
  })
}

export interface McpEndpointOptions {
  /** Served to every caller, in this order (clients may cache the list). */
  tools: readonly Tool[]
  db?: Db | undefined
  oauth?: {
    resolve: ReturnType<typeof createMcpOAuthResolver>
    handler: (request: Request) => Promise<Response>
  }
}

/**
 * The MCP endpoint at /mcp. The composition root (server.ts) creates it with the tools,
 * which hold their services; createApp mounts it.
 *
 * Optional OAuth and metadata are supplied by the composition root. API keys keep their
 * existing resolver and rate limits; cookies never authenticate a JSON-RPC request.
 */
export function mcpEndpoint({ tools, oauth, db }: McpEndpointOptions): McpModule {
  const prepared = prepareTools(tools)
  const makeHandler = (prepared: ReturnType<typeof prepareTools>, db?: Db) =>
    createMcpHandler(
      async ({ authInfo }) => {
        const caller = callerOf(authInfo)
        const server = new McpServer(SERVER_INFO, {
          // The tools never change while the server runs, so there is nothing to subscribe to.
          capabilities: { tools: { listChanged: false } },
          instructions: instructionsFor(caller),
        })
        registerTools(
          server,
          prepared,
          caller,
          (what, detail) => logLine('ERROR', `POST ${MCP_PATH} tools/call ${what}`, detail),
          typeof authInfo?.extra?.trustedIp === 'string' ? authInfo.extra.trustedIp : undefined,
          authInfo?.extra?.checkTeamRead as ToolCall['checkTeamRead'],
          authInfo?.extra?.runTeamWrite as ToolCall['runTeamWrite'],
          db && (await hiddenVersionedTools(db, caller)),
        )
        return server
      },
      {
        maxRequestBodySize: MCP_BODY_LIMIT,
        // The SDK can embed the raw body or headers in errors before dispatching a tool.
        onerror: () => logLine('WARN', `POST ${MCP_PATH}: `, 'MCP protocol request failed'),
      },
    )

  const mount: McpModule['mount'] = ({
    app,
    resolveCaller,
    budgetDb,
    publicUrl,
    ssoTeamReads,
    additionalTools,
  }) => {
    const counterDb = budgetDb ?? db ?? ssoTeamReads?.db
    const handler = makeHandler(
      additionalTools?.length ? prepareTools([...tools, ...additionalTools]) : prepared,
      db ?? ssoTeamReads?.db,
    )
    if (oauth) {
      for (const path of [
        '/.well-known/oauth-protected-resource',
        '/.well-known/oauth-protected-resource/mcp',
        '/.well-known/oauth-authorization-server',
        '/.well-known/oauth-authorization-server/api/auth',
        '/.well-known/openid-configuration/api/auth',
      ]) {
        app.get(path, async (c) => {
          const response = await oauth.handler(
            new Request(new URL(path, publicUrl), {
              headers: withClientIpHeader(new Headers(), c.var.clientIp),
            }),
          )
          response.headers.set('Cache-Control', 'no-store')
          return response
        })
      }
    }
    // `/mcp/` is the same endpoint: clients and proxies add the slash.
    for (const path of [MCP_PATH, `${MCP_PATH}/`]) {
      app.all(
        path,
        // Enforced by createApp's apiBodyLimit, before anything reads the body.
        routeBodyLimit(MCP_BODY_LIMIT),
        noStore,
        checkOrigin(new URL(publicUrl).origin),
        postOnly(),
        createMiddleware(async (c, next) => {
          await next()
          if (
            oauth &&
            c.res.status === 401 &&
            !c.res.headers.get('WWW-Authenticate')?.includes('resource_metadata')
          ) {
            const challenge = c.res.headers.get('WWW-Authenticate') ?? 'Bearer'
            c.res.headers.set(
              'WWW-Authenticate',
              `${challenge}${challenge === 'Bearer' ? ' ' : ', '}resource_metadata="${new URL('/.well-known/oauth-protected-resource/mcp', publicUrl).href}"`,
            )
          }
        }),
        requireApiKey(budgetedResolver(resolveCaller, counterDb), counterDb, oauth, publicUrl),
        (c) =>
          handler.fetch(c.req.raw, {
            authInfo: toAuthInfo(c.var.mcpCaller, c.var.clientIp, ssoTeamReads),
          }),
      )
    }

    // createApp handles unknown well-known resources; MCP subpaths keep API errors.
    app.all(`${MCP_PATH}/*`, (c) => c.json({ error: 'not_found' }, 404))
  }
  return { oauth: oauth !== undefined, mount }
}
