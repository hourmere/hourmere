// The MCP tool framework: each tool declares its schemas, annotations and a handler that
// calls the service layer; runTool turns the outcome into an MCP tool result with the same
// error codes and messages as the REST API.
import { getOpenApiMetadata } from '@asteasolutions/zod-to-openapi'
import { z } from '@hono/zod-openapi'
import {
  ApiKeyScopeError,
  apiKeyAllows,
  InvalidApiKeyError,
  inspectLogDetails,
  type Principal,
  redactWebhookSigningSecrets,
  requireApiKeyOperation,
} from '@hourmere/auth'
import { EntitlementDenied, EntitlementUnavailable } from '@hourmere/db/entitlements'
import {
  BookingSeriesRateLimitError,
  DomainError,
  type DomainErrorKind,
  EventRecurrenceError,
  InvalidBookingAnswerError,
  MeetingPollAlreadyCreatedError,
  MeetingPollAlreadyScheduledError,
  MeetingPollKeyMismatchError,
  MeetingPollRateLimitError,
  MeetingPollSlotUnavailableError,
  RoutingAdmissionError,
  WaitlistRateLimitError,
} from '@hourmere/scheduling'
import {
  type CallToolResult,
  type McpServer,
  ProtocolError,
  ProtocolErrorCode,
  type StandardSchemaWithJSON,
} from '@modelcontextprotocol/server'
import { hasUnsafeJsonText } from '../app.ts'
import { MeetingPollHostOutput } from '../meeting-poll-host-schemas.ts'
import { redactOneTimeLogDetails } from '../one-time-link-privacy.ts'
import type { RateLimiter } from '../rate-limit.ts'
import type { TeamReadAccess } from '../sso-team-reads.ts'
import {
  type SuccessRedirectErrorField,
  successRedirectErrorField,
  successRedirectIssueField,
  successRedirectUnsafeField,
} from '../success-redirect-errors.ts'

/**
 * MCP accepts API keys and verified OAuth grants; both retain resource permissions.
 */
export type McpCaller = Extract<Principal, { kind: 'api_key' | 'oauth' }>

/** What a tool's handler gets besides its arguments. */
export interface ToolCall {
  caller: McpCaller
  checkTeamRead?:
    | ((toolName: string, mode: string | undefined) => Promise<TeamReadAccess | undefined>)
    | undefined
  /** The team read decision established for the current tool invocation. */
  teamRead?: TeamReadAccess | undefined
  runTeamWrite?:
    | (<T>(tool: string, mode: string | undefined, run: () => Promise<T>) => Promise<T>)
    | undefined
  /** Trusted socket/proxy address resolved by the HTTP transport, never tool input. */
  trustedIp?: string | undefined
  /**
   * Counts this call against `limiter` for the caller's user, all of their API keys together
   * (one person cannot multiply a limit by creating keys). Over the limit, the call stops
   * here and the tool answers `rate_limited` with the seconds to wait.
   */
  rateLimit(limiter: RateLimiter): void
}

/**
 * MCP tool annotations, all required so every tool states them. Clients treat them as hints
 * (e.g. to ask the user before a destructive call), never as guarantees.
 */
export interface ToolAnnotations {
  /** Changes nothing. */
  readOnlyHint: boolean
  /** May undo or overwrite something, e.g. cancel a booking (only meaningful for writes). */
  destructiveHint: boolean
  /** Repeating the call with the same arguments has no further effect. */
  idempotentHint: boolean
  /** Reaches people or systems beyond Hourmere's own data, e.g. a host's calendar. */
  openWorldHint: boolean
}

export interface Tool<I extends z.ZodType = z.ZodType, O extends z.ZodType = z.ZodType> {
  /** snake_case, stable: agents and their prompts refer to it. */
  name: string
  /** For people, in client UIs. */
  title: string
  /**
   * For the model: when to use the tool, what it returns, units and time zones. This and the
   * schemas' descriptions are all a model knows about the tool.
   */
  description: string
  /** The arguments, a strict zod object; reuse the REST route's schemas where they exist. */
  input: I
  /** The result (structuredContent). Only its fields are sent. */
  output: O
  annotations: ToolAnnotations
  /** Explicit dispatch modes, checked against the shared scope policy by interface parity. */
  scopeModes?: readonly string[]
  /** Identifies a dispatch branch only; permission decisions belong to the shared policy. */
  scopeMode?(args: unknown): string
  /** Capability-bearing requests must not repeat validation input or unsanitized errors. */
  privateInput?(args: unknown): boolean
  /** Static validation wording for private configuration inputs. */
  privateValidationMessage?: string
  /** An operation-specific safe error for invalid arguments. Unsafe text has no Zod issues. */
  invalidInputError?(issues?: readonly z.core.$ZodIssue[]): ToolErrorBody | undefined
  /** Omit arbitrary exception details for requests containing private contact information. */
  privateDiagnostics?: boolean | ((args: unknown) => boolean)
  /**
   * The switch of the feature the tool belongs to, set only by that feature's registration
   * helper (routingFormTools in ../routing-forms.ts). While it throws, the tool is left out
   * of tools/list, and a direct call answers the thrown DomainError's code before the
   * API-key scope check, argument checks or the handler: the same result for every caller
   * and every argument.
   */
  requireEnabled?(): void
  /**
   * The availability check of a feature whose operations keep the API-key scope check first,
   * set only by that feature's registration helper (workflowFeatureTools in ../workflows.ts).
   * While it throws, the tool is left out of tools/list, and a direct call answers the scope
   * check and then the thrown DomainError's code, before argument checks or the handler.
   */
  requireAvailable?(args?: unknown): void
  /** Controls discovery while keeping a tool available to authorized direct calls. */
  discoverable?(): boolean
  /** Charges the call before argument validation, after feature and scope checks. */
  checkRateLimit?(call: ToolCall): void
  /** Calls the service layer. Throw DomainError for failures the caller can act on. */
  run(args: z.output<I>, call: ToolCall): Promise<z.input<O>>
}

/** Declares a tool, checking its handler against its schemas. */
export function defineTool<I extends z.ZodType, O extends z.ZodType>(tool: Tool<I, O>): Tool {
  return tool as unknown as Tool
}

/** The body of an error result: the REST API's error shape, plus Retry-After's value. */
export interface ToolErrorBody {
  key?: string
  error: string
  field?:
    | SuccessRedirectErrorField
    | InvalidBookingAnswerError['field']
    | EventRecurrenceError['field']
  message?: string
  poll?: z.output<typeof MeetingPollHostOutput>
  pollId?: string | null
  unavailableStarts?: string[]
  retryAfterSeconds?: number
}

/** A failed call: the model sees it (and may correct itself), unlike a protocol error. */
function errorResult(body: ToolErrorBody): CallToolResult {
  return { isError: true, content: [{ type: 'text', text: JSON.stringify(body) }] }
}

/** Same text as the REST API's guard for JSON bodies. */
const UNSAFE_TEXT = 'Text in the request must not contain NUL characters or malformed Unicode'

/** Refuses a tool call with its retry delay; never leaves runTool. */
export class RateLimited extends Error {
  readonly retryAfterSeconds: number
  readonly scope: 'user' | 'ip'
  constructor(retryAfterSeconds: number, scope: 'user' | 'ip' = 'user') {
    super('rate limited')
    this.retryAfterSeconds = retryAfterSeconds
    this.scope = scope
  }
}

const DOMAIN_KINDS: ReadonlySet<DomainErrorKind> = new Set([
  'invalid',
  'forbidden',
  'not_found',
  'conflict',
  'unavailable',
])

/**
 * `text`, cut to `max` characters with a note of how much was left out. For anything that
 * repeats client input (field names, tool names) into a response or a log line.
 */
export function clip(text: string, max: number): string {
  if (text.length <= max) return text
  // Never cut a surrogate pair in half: a lone surrogate breaks JSON consumers and encoders.
  const end = /[\uD800-\uDBFF]/.test(text[max - 1] ?? '') ? max - 1 : max
  return `${text.slice(0, end)}…(+${text.length - end} chars)`
}

/**
 * "path: message; …", as the REST API reports request validation failures. Zod repeats
 * unknown field names in its messages, so each part and the whole are bounded.
 */
function describeIssues(issues: readonly z.core.$ZodIssue[]): string {
  const parts = issues.map((i) => {
    const path = i.path.map((p) => clip(redactWebhookSigningSecrets(String(p)), 100)).join('.')
    const message = redactWebhookSigningSecrets(i.message)
    return clip(path ? `${path}: ${message}` : message, 300)
  })
  return clip(parts.join('; '), 2000)
}

/** Logs one line about a failed call; the endpoint escapes it (see endpoint.ts). */
export type ToolErrorLog = (label: string, detail: unknown) => void

/** Runs a feature check, which must answer synchronously: a return value means off. */
function synchronousCheck(
  tool: Tool,
  check: ((args?: unknown) => void) | undefined,
  args?: unknown,
) {
  const result: unknown = check?.(args)
  if (result === undefined) return
  // A promise's rejection would otherwise go unhandled; its outcome is never waited for.
  if (result instanceof Promise) result.catch(() => {})
  throw new Error(`${tool.name}: a feature switch must be synchronous`)
}

/** Runs a tool's feature switch (Tool.requireEnabled). */
function checkFeature(tool: Tool) {
  synchronousCheck(tool, tool.requireEnabled)
}

/** Runs a tool's availability check (Tool.requireAvailable), after the scope check. */
function checkAvailable(tool: Tool, args?: unknown) {
  synchronousCheck(tool, tool.requireAvailable, args)
}

/**
 * Whether the feature and tool are visible in discovery. A failed check hides the tool.
 */
function isDiscoverable(tool: Tool): boolean {
  try {
    if (tool.discoverable && tool.discoverable() !== true) return false
    checkFeature(tool)
    checkAvailable(tool)
    return true
  } catch {
    return false
  }
}

/**
 * The answer for a tool whose feature is off, before anything reads the call: the switch's
 * DomainError code alone. An unexpected throw is logged and answered `internal_error`.
 */
function disabledResult(tool: Tool, logError: ToolErrorLog): CallToolResult | undefined {
  try {
    checkFeature(tool)
    return undefined
  } catch (err) {
    if (err instanceof DomainError && DOMAIN_KINDS.has(err.kind))
      return errorResult({ error: err.code })
    logError(`${tool.name}: `, err)
    return errorResult({ error: 'internal_error' })
  }
}

/**
 * Runs one tool call: checks the tool's feature switch, the caller's scope, the tool's
 * availability and the arguments (text guard, then the zod schema), runs the handler and
 * checks its result against the output schema. Failures the caller can act on become error
 * results with the REST API's codes; anything else is logged and answered with an opaque
 * `internal_error`.
 */
export async function runTool(
  tool: Tool,
  args: unknown,
  call: ToolCall,
  logError: ToolErrorLog,
): Promise<CallToolResult> {
  const disabled = disabledResult(tool, logError)
  if (disabled) return disabled
  const privateInput = tool.privateInput?.(args) === true
  const privateDiagnostics =
    typeof tool.privateDiagnostics === 'function'
      ? tool.privateDiagnostics(args)
      : tool.privateDiagnostics
  const diagnostic = (detail: unknown) =>
    privateDiagnostics
      ? '[private request diagnostic omitted]'
      : privateInput
        ? redactOneTimeLogDetails(inspectLogDetails(detail))
        : detail
  try {
    requireApiKeyOperation(call.caller, `mcp:${tool.name}`)
    const mode = tool.scopeMode?.(args)
    if (mode !== undefined) requireApiKeyOperation(call.caller, `mcp:${tool.name}:${mode}`)
    // A feature that is not available answers its DomainError code here, after the scope
    // check and before the argument checks.
    checkAvailable(tool, args)
    tool.checkRateLimit?.(call)
    const teamRead = await call.checkTeamRead?.(tool.name, mode)
    if (hasUnsafeJsonText(args)) {
      const error = tool.invalidInputError?.()
      if (error) return errorResult(error)
      const field = privateInput ? undefined : successRedirectUnsafeField(args, hasUnsafeJsonText)
      return errorResult({
        error: 'invalid_request',
        message: UNSAFE_TEXT,
        ...(field && { field }),
      })
    }
    const parsed = tool.input.safeParse(args ?? {})
    if (!parsed.success) {
      const error = tool.invalidInputError?.(parsed.error.issues)
      if (error) return errorResult(error)
      return errorResult({
        error: 'invalid_request',
        ...(!privateInput &&
          successRedirectIssueField(parsed.error.issues) && {
            field: successRedirectIssueField(parsed.error.issues),
          }),
        message: privateInput
          ? (tool.privateValidationMessage ?? 'Invalid booking request')
          : describeIssues(parsed.error.issues),
      })
    }
    const run = () => tool.run(parsed.data, { ...call, teamRead })
    const value = call.runTeamWrite ? await call.runTeamWrite(tool.name, mode, run) : await run()
    const result = tool.output.safeParse(value)
    if (!result.success) {
      logError(
        `${tool.name} returned a result outside its output schema: `,
        diagnostic(result.error),
      )
      return errorResult({ error: 'internal_error' })
    }
    // Clients that predate structuredContent read the text.
    return {
      content: [{ type: 'text', text: JSON.stringify(result.data) }],
      structuredContent: result.data as Record<string, unknown>,
    }
  } catch (err) {
    if (err instanceof EntitlementDenied)
      return errorResult({ error: 'entitlement_denied', key: err.key })
    if (err instanceof EntitlementUnavailable) return errorResult({ error: 'service_unavailable' })
    if (err instanceof ApiKeyScopeError)
      return errorResult({ error: err.error, message: err.message })
    if (err instanceof InvalidApiKeyError) return errorResult({ error: 'unauthorized' })
    if (err instanceof RateLimited) {
      const scope = err.scope === 'user' ? ' for this user' : ''
      return errorResult({
        error: 'rate_limited',
        message: `Too many ${tool.name} calls${scope}; try again in ${err.retryAfterSeconds} s`,
        retryAfterSeconds: err.retryAfterSeconds,
      })
    }
    if (err instanceof BookingSeriesRateLimitError || err instanceof WaitlistRateLimitError)
      return errorResult({ error: 'rate_limited', retryAfterSeconds: err.retryAfterSeconds })
    if (err instanceof MeetingPollRateLimitError)
      return errorResult({ error: 'rate_limited', retryAfterSeconds: err.retryAfterSeconds })
    if (err instanceof RoutingAdmissionError) return errorResult({ error: 'rate_limited' })
    if (err instanceof MeetingPollKeyMismatchError)
      return errorResult({ error: 'meeting_poll_key_mismatch' })
    if (err instanceof MeetingPollAlreadyCreatedError)
      return errorResult({ error: err.code, pollId: err.pollId })
    if (err instanceof MeetingPollAlreadyScheduledError) {
      const poll = MeetingPollHostOutput.safeParse(err.poll)
      return errorResult({ error: err.code, ...(poll.success && { poll: poll.data }) })
    }
    if (err instanceof MeetingPollSlotUnavailableError)
      return errorResult({ error: err.code, unavailableStarts: err.unavailableStarts })
    // An unknown kind (only possible by bypassing the type) is a bug, as in the REST API.
    if (err instanceof DomainError && DOMAIN_KINDS.has(err.kind)) {
      // The lower-level error a service wrapped is for us, not the client.
      if (err.cause !== undefined)
        logError(`${tool.name}: ${err.code} caused by `, diagnostic(err.cause))
      // Routed booking answer errors expose only the rejected question's stable field.
      const field = privateInput
        ? tool.name === 'create_booking' &&
          privateDiagnostics &&
          err instanceof InvalidBookingAnswerError &&
          err.field
        : err instanceof EventRecurrenceError
          ? err.field
          : err.detail && successRedirectErrorField(err.code, err.detail)
      return errorResult({
        error: err.code,
        ...(err.detail && !privateInput && { message: err.detail }),
        ...(field && { field }),
      })
    }
    logError(`${tool.name}: `, diagnostic(err))
    return errorResult({ error: 'internal_error' })
  }
}

type JsonSchema = Record<string, unknown>

/**
 * Adapts zod's JSON Schema to what tools/list should say:
 * - adds what the REST schemas say through `.openapi()` (descriptions, examples), which
 *   zod's own conversion leaves out, so tools document the same fields as the OpenAPI
 *   document;
 * - drops zod's generated `pattern` from strings that have a `format`: it says the same at
 *   length, in every model's context, and the server validates anyway;
 * - leaves results open to new fields (zod closes every object it describes as output):
 *   fields are added within a version, and clients must ignore those they do not know.
 *   Strict objects (arguments) stay closed.
 */
function adaptJsonSchema(ctx: { zodSchema: unknown; jsonSchema: JsonSchema }): void {
  const meta = getOpenApiMetadata(ctx.zodSchema as z.ZodType)
  if (typeof meta.description === 'string') ctx.jsonSchema.description = meta.description
  if (meta.example !== undefined) ctx.jsonSchema.examples = [meta.example]
  // Some inputs document service-validated names without duplicating their validation.
  if (Array.isArray(meta.enum)) ctx.jsonSchema.enum = [...meta.enum]
  if (typeof ctx.jsonSchema.format === 'string') delete ctx.jsonSchema.pattern
  const def = (ctx.zodSchema as { _zod?: { def?: { type?: string; catchall?: unknown } } })._zod
    ?.def
  if (def?.type === 'object' && def.catchall === undefined) {
    if (ctx.jsonSchema.additionalProperties === false) delete ctx.jsonSchema.additionalProperties
  }
}

/**
 * A zod schema as the SDK sees it: its JSON Schema for tools/list (converted once), and a
 * `validate` that lets everything through, because runTool validates with the zod schema
 * itself so that failures get the REST API's error shape.
 */
function advertised(schema: z.ZodType): StandardSchemaWithJSON {
  const converted = new Map<string, JsonSchema>()
  const jsonSchema = (io: 'input' | 'output') => (options: { target: string }) => {
    const target = options.target === 'draft-07' ? 'draft-7' : 'draft-2020-12'
    const key = `${io} ${target}`
    let found = converted.get(key)
    if (!found) {
      found = z.toJSONSchema(schema, {
        target,
        io,
        unrepresentable: 'any',
        override: adaptJsonSchema,
      }) as JsonSchema
      converted.set(key, found)
    }
    // A copy: the SDK may adjust what it gets, and the cached one is shared by all requests.
    return structuredClone(found)
  }
  return {
    '~standard': {
      version: 1,
      vendor: 'hourmere',
      validate: (value: unknown) => ({ value }),
      jsonSchema: { input: jsonSchema('input'), output: jsonSchema('output') },
    },
  }
}

/** A tool ready to be registered on each request's McpServer. */
export interface PreparedTool {
  tool: Tool
  inputSchema: StandardSchemaWithJSON
  outputSchema: StandardSchemaWithJSON
}

const TOOL_NAME = /^[a-z][a-z0-9_]{0,63}$/

/** Checks the tools once, at startup: names valid and unique. */
export function prepareTools(tools: readonly Tool[]): PreparedTool[] {
  const names = new Set<string>()
  return tools.map((tool) => {
    if (!TOOL_NAME.test(tool.name)) throw new Error(`invalid MCP tool name: ${tool.name}`)
    if (names.has(tool.name)) throw new Error(`duplicate MCP tool name: ${tool.name}`)
    names.add(tool.name)
    return { tool, inputSchema: advertised(tool.input), outputSchema: advertised(tool.output) }
  })
}

/** Registers the tools on a server that serves one request for `caller`. */
export function registerTools(
  server: McpServer,
  tools: readonly PreparedTool[],
  caller: McpCaller,
  logError: ToolErrorLog,
  trustedIp?: string | undefined,
  checkTeamRead?: ToolCall['checkTeamRead'],
  runTeamWrite?: ToolCall['runTeamWrite'],
  hiddenTeamTools?: ReadonlySet<string>,
): void {
  const call: ToolCall = {
    caller,
    checkTeamRead,
    runTeamWrite,
    trustedIp,
    rateLimit(limiter) {
      const retryAfter = limiter.hit(`user:${caller.user.id}`)
      if (retryAfter !== undefined) throw new RateLimited(retryAfter)
    },
  }
  const visible = new Map<string, PreparedTool>()
  for (const prepared of tools) {
    const { tool, inputSchema, outputSchema } = prepared
    if (
      hiddenTeamTools?.has(tool.name) ||
      !isDiscoverable(tool) ||
      !apiKeyAllows(caller, `mcp:${tool.name}`)
    )
      continue
    visible.set(tool.name, prepared)
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema,
        outputSchema,
        annotations: { title: tool.title, ...tool.annotations },
      },
      (args: unknown) => runTool(tool, args, call, logError),
    )
  }
  // Use the SDK's public dispatch seam: protocol/envelope validation still happens in
  // Server before this callback, while a hidden catalog tool (switched off, unavailable, or
  // outside the key's scope) is answered by runTool before lookup in the SDK's visible
  // registry. Unknown names retain its native protocol error.
  const catalog = new Map(tools.map((prepared) => [prepared.tool.name, prepared]))
  server.server.setRequestHandler('tools/call', async (request) => {
    const known = catalog.get(request.params.name)
    if (known && !visible.has(known.tool.name))
      return runTool(known.tool, request.params.arguments, call, logError)
    const prepared = visible.get(request.params.name)
    if (!prepared)
      throw new ProtocolError(
        ProtocolErrorCode.InvalidParams,
        `Tool ${clip(request.params.name, 100)} not found`,
      )
    const result = await runTool(prepared.tool, request.params.arguments, call, logError)
    return server.server.projectCallToolResult(
      result,
      prepared.outputSchema['~standard'].jsonSchema.output({ target: 'draft-2020-12' }),
    )
  })
}
