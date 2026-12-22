// A single stateless MCP call. No automatic retries: a lost reschedule response is ambiguous.
import { readFileSync } from 'node:fs'

// The standalone tarball carries this synchronized copy of the root product version.
export const { version } = JSON.parse(
  readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
) as { version: string }

export const MAX_INPUT_BYTES = 2 * 1024 * 1024 - 4096
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024
// Publication returns two configurations (current form and immutable version), each
// encoded twice by MCP. Draft fields can be saved in separate bounded requests.
const MAX_PUBLICATION_RESPONSE_BYTES = 32 * 1024 * 1024
const PROTOCOL = '2026-07-28'

type ScheduledMeetingPoll = {
  id: string
  bookingId: string
  chosenSlotId: string
  hostRevision: number
  status: 'scheduled'
}

type MeetingPollErrorDetails =
  | { poll: ScheduledMeetingPoll }
  | { pollId: string | null }
  | { unavailableStarts: string[] }

export class CliError extends Error {
  readonly code: string
  readonly status?: number
  readonly retryAfterSeconds?: number
  readonly detail?: string
  readonly field?: string
  readonly key?: string
  readonly meetingPoll?: MeetingPollErrorDetails

  constructor(
    code: string,
    status?: number,
    retryAfterSeconds?: number,
    detail?: string,
    field?: string,
    meetingPoll?: MeetingPollErrorDetails,
    key?: string,
  ) {
    super(code)
    this.code = code
    this.status = status
    this.retryAfterSeconds = retryAfterSeconds
    this.detail = detail
    this.field = field
    this.meetingPoll = meetingPoll
    this.key = key
  }
}

export const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

export function endpoint(value: string | undefined): URL {
  try {
    const url = new URL(value ?? '')
    if (
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      url.pathname !== '/' ||
      (url.protocol !== 'https:' &&
        !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
    )
      throw new Error()
    return new URL('/mcp', url)
  } catch {
    throw new CliError('invalid_url')
  }
}

function safeCode(value: unknown, fallback: string, tool?: string): string {
  // A signing secret or routing token can resemble a lowercase error code.
  return typeof value === 'string' &&
    /^[a-z][a-z0-9_]{0,79}$/.test(value) &&
    !/whsec_[a-z0-9_]{43}/.test(value) &&
    !(tool === 'route_lead' && value.length === 43)
    ? value
    : fallback
}

// The CLI never prints arbitrary server text. Only these value-free notification
// constraints are allowed through, matching the service contract and parity tests.
function notificationDetail(code: string, value: unknown): string | undefined {
  if (code !== 'invalid_notifications' || typeof value !== 'string') return undefined
  if (
    value === 'notifications.reminders: at most 5 messages are allowed' ||
    value === 'notifications.followUps: at most 3 messages are allowed'
  )
    return value
  const match =
    /^notifications\.(reminders|followUps)\[([0-4])\]\.(id|offsetMinutes|recipients|hostNote): (.+)$/.exec(
      value,
    )
  if (!match) return undefined
  const [, category, index, field, constraint] = match
  if (category === 'followUps' && Number(index) > 2) return undefined
  const constraints: Record<string, readonly string[]> = {
    id: [
      'must be 1–64 letters, digits, "_" or "-"',
      'must not be __proto__',
      'must be unique across reminders and followUps',
    ],
    offsetMinutes: [
      'must be an integer number of minutes',
      'must be between 5 and 43200 minutes',
      'must be unique within this message category',
    ],
    recipients: ['at least one recipient must be selected'],
    hostNote: [
      'must contain at most 2000 UTF-16 code units',
      'must contain well-formed Unicode',
      'must not contain control characters other than LF',
      'host notes are disabled by the operator',
    ],
  }
  if (field === 'hostNote' && category !== 'followUps') return undefined
  return field && constraint && constraints[field]?.includes(constraint) ? value : undefined
}

// A hostile endpoint must not be able to echo an arbitrary capability as a key.
// The CLI ships standalone, so the server parity test checks this list against core.
export const entitlementKeys = new Set([
  'embed.widget',
  'meetings.zoom',
  'meetings.googleMeet',
  'meetings.microsoftTeams',
  'webhooks',
  'slack',
  'routing.forms',
  'workflows',
  'booking.recurring',
  'booking.slotSnippets',
  'mail.hostNotes',
  'booking.group',
  'booking.waitlist',
  'booking.polls',
  'booking.oneTimeLinks',
  'team.roundRobin',
  'team.collective',
  'team.analytics',
  'team.publicHome',
  'team.transfer',
  'team.bulkCancel',
  'team.handoffs',
  'identity.scim',
  'identity.oidc',
  'identity.saml',
  'api.mcpOAuth',
  'booking.paid',
  'mail.sms',
  'team.customRoles',
  'branding',
  'branding.hideAttribution',
  'domain.custom',
  'mail.templates',
  'embed.maxOrigins',
  'team.members',
  'team.pendingInvites',
  'workflows.retained',
  'workflows.enabledPerEvent',
  'workflows.mailPerHour',
  'routing.unarchived',
  'routing.total',
  'routing.versionsPerForm',
  'routing.liveReceiptsPerForm',
  'links.active',
  'links.activePerMember',
  'webhooks.destinations',
  'slack.destinations',
  'identity.scimTokens',
  'waitlist.livePerEvent',
  'booking.inviteeReschedules',
  'api.requestsPerMinute',
])
function denialKey(body: unknown) {
  if (
    isObject(body) &&
    body.error === 'entitlement_denied' &&
    typeof body.key === 'string' &&
    entitlementKeys.has(body.key)
  )
    return body.key
}

function retrySeconds(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

function redirectField(code: string, value: unknown): string | undefined {
  if (!['invalid_request', 'invalid_success_redirect'].includes(code)) return undefined
  return typeof value === 'string' &&
    [
      'successRedirect',
      'successRedirect.url',
      'successRedirect.parameters',
      'successRedirect.includeInviteePersonalData',
      'successRedirect.allowEmbedParent',
    ].includes(value)
    ? value
    : undefined
}

function bookingAnswerField(code: string, value: unknown): string | undefined {
  return code === 'invalid_responses' &&
    typeof value === 'string' &&
    /^responses\.[A-Za-z0-9_-]{1,64}$/.test(value)
    ? value
    : undefined
}

function recurrenceField(code: string, value: unknown): string | undefined {
  return (code === 'invalid_recurrence' || code === 'recurrence_not_supported') &&
    value === 'recurrence'
    ? value
    : undefined
}

function meetingPollErrorDetails(
  tool: string,
  code: string,
  value: unknown,
): MeetingPollErrorDetails | undefined {
  if (!isObject(value)) return undefined
  const uuid = (value: unknown): value is string =>
    typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value)
  if (tool === 'create_meeting_poll') {
    const { pollId, unavailableStarts } = value
    if (code === 'poll_already_created' && (pollId === null || uuid(pollId))) return { pollId }
    if (
      code === 'slot_unavailable' &&
      Array.isArray(unavailableStarts) &&
      unavailableStarts.every(
        (start) =>
          typeof start === 'string' &&
          /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z$/.test(start),
      )
    )
      return { unavailableStarts }
    return undefined
  }
  if (
    tool !== 'finalize_meeting_poll' ||
    code !== 'poll_already_scheduled' ||
    !isObject(value.poll)
  )
    return undefined
  const { id, bookingId, chosenSlotId, hostRevision, status } = value.poll
  if (
    status !== 'scheduled' ||
    !uuid(id) ||
    !uuid(bookingId) ||
    !uuid(chosenSlotId) ||
    typeof hostRevision !== 'number' ||
    !Number.isSafeInteger(hostRevision) ||
    hostRevision < 1
  )
    return undefined
  return { poll: { id, bookingId, chosenSlotId, hostRevision, status } }
}

async function readResponse(response: Response, maxBytes = MAX_RESPONSE_BYTES): Promise<unknown> {
  const reader = response.body?.getReader()
  if (!reader) throw new CliError('invalid_response')
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxBytes) throw new CliError('response_too_large')
      chunks.push(value)
    }
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
  const text = Buffer.concat(chunks).toString('utf8')
  try {
    const mediaType = response.headers.get('content-type')?.split(';')[0]?.trim()
    if (mediaType === 'application/json') return JSON.parse(text)
    if (mediaType !== 'text/event-stream') throw new Error()
    // MCP notifications can precede the one JSON-RPC response. An SSE event's data may span lines.
    const messages: unknown[] = []
    for (const block of text.replaceAll('\r\n', '\n').split('\n\n')) {
      const data = block
        .split('\n')
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).replace(/^ /, ''))
        .join('\n')
      if (!data) continue
      const message: unknown = JSON.parse(data)
      if (isObject(message) && message.id === 1) messages.push(message)
    }
    if (messages.length !== 1) throw new Error()
    return messages[0]
  } catch {
    throw new CliError('invalid_response')
  }
}

export async function callTool(options: {
  url: URL
  key: string
  tool: string
  input: Record<string, unknown>
  fetch?: typeof fetch
}): Promise<Record<string, unknown>> {
  const { url, key, tool, input } = options
  if (!/^hm_[A-Za-z0-9_-]{1,512}$/.test(key)) throw new CliError('invalid_api_key')
  const body = JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: {
      name: tool,
      arguments: input,
      _meta: {
        'io.modelcontextprotocol/protocolVersion': PROTOCOL,
        'io.modelcontextprotocol/clientCapabilities': {},
      },
    },
  })
  if (Buffer.byteLength(body) > 2 * 1024 * 1024) throw new CliError('input_too_large')
  try {
    const response = await (options.fetch ?? fetch)(url, {
      method: 'POST',
      // Never forward a key to a redirect target, even on the same origin.
      redirect: 'error',
      credentials: 'omit',
      signal: AbortSignal.timeout(30_000),
      headers: {
        authorization: `Bearer ${key}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'MCP-Protocol-Version': PROTOCOL,
        'Mcp-Method': 'tools/call',
        'Mcp-Name': tool,
        'User-Agent': `hourmere-cli/${version}`,
      },
      body,
    })
    let reply: unknown
    try {
      const maxBytes =
        response.ok && tool === 'publish_routing_form'
          ? MAX_PUBLICATION_RESPONSE_BYTES
          : MAX_RESPONSE_BYTES
      reply = await readResponse(response, maxBytes)
    } catch (error) {
      if (response.ok) throw error
      // Proxies may answer with HTML. Preserve the HTTP category without echoing their body.
    }
    if (!response.ok) {
      const retry = response.headers.get('retry-after')
      throw new CliError(
        safeCode(isObject(reply) ? reply.error : undefined, 'http_error', tool),
        response.status,
        retry && /^\d{1,9}$/.test(retry) ? retrySeconds(Number(retry)) : undefined,
        undefined,
        undefined,
        undefined,
        denialKey(reply),
      )
    }
    // Disabled snippets are deliberately hidden from MCP discovery. Translate only
    // this tool's exact unknown-tool response; other protocol failures stay errors.
    if (
      tool === 'generate_open_time_snippet' &&
      isObject(reply) &&
      reply.jsonrpc === '2.0' &&
      reply.id === 1 &&
      reply.result === undefined &&
      isObject(reply.error) &&
      reply.error.code === -32602 &&
      reply.error.message === 'Tool generate_open_time_snippet not found'
    )
      throw new CliError('slot_snippets_disabled')
    if (!isObject(reply) || reply.jsonrpc !== '2.0' || reply.id !== 1 || !isObject(reply.result))
      throw new CliError('invalid_response')
    const result = reply.result
    if (result.isError === true) {
      let detail: unknown
      try {
        const content = result.content
        detail =
          Array.isArray(content) && isObject(content[0]) && typeof content[0].text === 'string'
            ? JSON.parse(content[0].text)
            : undefined
      } catch {
        // Neither server errors nor SDK messages are safe to echo into a terminal.
      }
      const code = safeCode(isObject(detail) ? detail.error : undefined, 'tool_error', tool)
      const field = isObject(detail) ? detail.field : undefined
      throw new CliError(
        code,
        undefined,
        retrySeconds(isObject(detail) ? detail.retryAfterSeconds : undefined),
        notificationDetail(code, isObject(detail) ? detail.message : undefined),
        redirectField(code, field) ??
          recurrenceField(code, field) ??
          (tool === 'create_booking' && Object.hasOwn(input, 'routeToken')
            ? bookingAnswerField(code, field)
            : undefined),
        meetingPollErrorDetails(tool, code, detail),
        denialKey(detail),
      )
    }
    if (result.isError !== undefined && result.isError !== false)
      throw new CliError('invalid_response')
    if (!isObject(result.structuredContent)) throw new CliError('invalid_response')
    return result.structuredContent
  } catch (error) {
    if (error instanceof CliError) throw error
    // Do not expose fetch exception causes: they may contain URLs, headers or server text.
    throw new CliError('request_failed')
  }
}

/** Binary uploads use REST; MCP can subsequently reference the returned content hash. */
export async function uploadLogo(options: {
  url: URL
  key: string
  path: string
  contentType: string
  fetch?: typeof fetch
}): Promise<Record<string, unknown>> {
  const { constants } = await import('node:fs')
  const { open } = await import('node:fs/promises')
  const limit = 512 * 1024
  const handle = await open(
    options.path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  )
  let data: Buffer
  try {
    const stat = await handle.stat()
    if (!stat.isFile()) throw new CliError('invalid_input_file')
    if (stat.size > limit) throw new CliError('input_too_large')
    data = Buffer.alloc(limit + 1)
    let size = 0
    for (;;) {
      const { bytesRead } = await handle.read(data, size, data.length - size, null)
      size += bytesRead
      if (size > limit) throw new CliError('input_too_large')
      if (bytesRead === 0) break
    }
    data = data.subarray(0, size)
  } finally {
    await handle.close()
  }
  try {
    const response = await (options.fetch ?? fetch)(new URL('/api/v1/branding/logo', options.url), {
      method: 'POST',
      redirect: 'error',
      credentials: 'omit',
      signal: AbortSignal.timeout(30_000),
      headers: {
        authorization: `Bearer ${options.key}`,
        'content-type': options.contentType,
        accept: 'application/json',
        'User-Agent': `hourmere-cli/${version}`,
      },
      body: new Uint8Array(data),
    })
    let result: unknown
    try {
      result = await readResponse(response)
    } catch (error) {
      if (response.ok) throw error
    }
    if (!response.ok)
      throw new CliError(
        safeCode(isObject(result) ? result.error : undefined, 'http_error'),
        response.status,
        retrySeconds(Number(response.headers.get('retry-after') ?? NaN)),
        undefined,
        undefined,
        undefined,
        denialKey(result),
      )
    if (!isObject(result)) throw new CliError('invalid_response')
    return result
  } catch (error) {
    if (error instanceof CliError) throw error
    throw new CliError('request_failed')
  }
}

/** Stream a same-instance CSV download, awaiting every write for backpressure. */
export async function downloadCsv(options: {
  url: URL
  key: string
  path: unknown
  fetch?: typeof fetch
  write: (chunk: string) => Promise<void>
}): Promise<void> {
  if (typeof options.path !== 'string' || !options.path.startsWith('/api/v1/bookings/export.csv?'))
    throw new CliError('invalid_response')
  const url = new URL(options.path, options.url)
  if (
    url.origin !== options.url.origin ||
    url.pathname !== '/api/v1/bookings/export.csv' ||
    url.hash
  )
    throw new CliError('invalid_response')
  try {
    const response = await (options.fetch ?? fetch)(url, {
      redirect: 'error',
      credentials: 'omit',
      signal: AbortSignal.timeout(300_000),
      headers: { authorization: `Bearer ${options.key}`, accept: 'text/csv' },
    })
    if (!response.ok) {
      const reply = await readResponse(response).catch(() => undefined)
      throw new CliError(
        safeCode(isObject(reply) ? reply.error : undefined, 'http_error'),
        response.status,
        retrySeconds(Number(response.headers.get('retry-after') ?? NaN)),
        undefined,
        undefined,
        undefined,
        denialKey(reply),
      )
    }
    if (response.headers.get('content-type')?.split(';')[0]?.trim() !== 'text/csv') {
      await response.body?.cancel()
      throw new CliError('invalid_response')
    }
    const reader = response.body?.getReader()
    if (!reader) throw new CliError('invalid_response')
    const decoder = new TextDecoder('utf-8', { ignoreBOM: true })
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        await options.write(decoder.decode(value, { stream: true }))
      }
      await options.write(decoder.decode())
    } finally {
      await reader.cancel().catch(() => {})
      reader.releaseLock()
    }
  } catch (error) {
    if (error instanceof CliError) throw error
    throw new CliError('request_failed')
  }
}
