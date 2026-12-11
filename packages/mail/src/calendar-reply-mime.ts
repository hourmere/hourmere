import {
  parseCalendarReplyAuthentication,
  parseCalendarReplyFrom,
} from './calendar-reply-identity.ts'

const MAX_RAW_BYTES = 1024 * 1024
const MAX_DECODED_CALENDAR_BYTES = 64 * 1024
// Count every visited MIME entity, including containers, the root and opaque attachments.
const MAX_ENTITIES = 32
const MAX_DEPTH = 4

const multipartTypes = new Set(['multipart/alternative', 'multipart/mixed', 'multipart/related'])
const messageFields = new Set(['from', 'authentication-results'])
const mimeFields = new Set(['content-type', 'content-transfer-encoding'])

export type CalendarReplyMimeIgnoredReason =
  | 'unauthenticated'
  | 'invalid-from'
  | 'invalid-mime'
  | 'no-calendar'
  | 'conflicting-reply'
  | 'limit-exceeded'
  | 'invalid-transfer-encoding'
  | 'unsupported-charset'

export interface CalendarReplyMimePart {
  bytes: Uint8Array
  charset: string | null
  method: string | null
}

export type CalendarReplyMimeResult =
  | {
      kind: 'parsed'
      from: NonNullable<ReturnType<typeof parseCalendarReplyFrom>>
      authenticationResults: NonNullable<ReturnType<typeof parseCalendarReplyAuthentication>>
      calendar: CalendarReplyMimePart
    }
  | { kind: 'ignored'; reason: CalendarReplyMimeIgnoredReason }

interface EntityHeaders {
  fields: Map<string, string[]>
  bodyStart: number
}

function trimHeaderValue(value: string): string {
  const start = value.search(/[^ \t]/)
  if (start < 0) return ''
  let end = value.length
  while (value[end - 1] === ' ' || value[end - 1] === '\t') end--
  return value.slice(start, end)
}

function readHeaders(
  source: string,
  start: number,
  end: number,
  root: boolean,
): EntityHeaders | null {
  const fields = new Map<string, string[]>()
  let name = ''
  let lines: string[] | undefined
  const save = () => {
    if (!lines) return
    const values = fields.get(name) ?? []
    values.push(trimHeaderValue(lines.join('')))
    fields.set(name, values)
  }

  while (start < end) {
    const newline = source.indexOf('\n', start)
    if (newline < 0 || newline >= end) return null
    const lineEnd = source[newline - 1] === '\r' ? newline - 1 : newline
    const line = source.slice(start, lineEnd)
    start = newline + 1

    if (!line) {
      save()
      return { fields, bodyStart: start }
    }
    if (/[^\t\x20-\x7e\x80-\xff]/.test(line)) return null
    if (/^[ \t]/.test(line)) {
      if (!name) return null
      lines?.push(line)
      continue
    }

    save()
    const colon = line.indexOf(':')
    if (colon < 1 || !/^[!-9;-~]+$/.test(line.slice(0, colon))) return null
    name = line.slice(0, colon).toLowerCase()
    const needed =
      mimeFields.has(name) ||
      (root && messageFields.has(name) && (name !== 'authentication-results' || !fields.has(name)))
    lines = needed ? [line.slice(colon + 1)] : undefined
  }
  return null
}

function readContentType(value: string) {
  const type = /^[a-z0-9!#$%&'*+.^_`{|}~-]+\/[a-z0-9!#$%&'*+.^_`{|}~-]+/i.exec(value)?.[0]
  if (!type) return null

  const params = new Map<string, string>()
  const parameter =
    /[ \t]*;[ \t]*([a-z0-9!#$%&'*+.^_`{|}~-]+)[ \t]*=[ \t]*(?:"((?:[^"\\]|\\.)*)"|([a-z0-9!#$%&'*+.^_`{|}~-]+))/iy
  parameter.lastIndex = type.length
  while (parameter.lastIndex < value.length) {
    const match = parameter.exec(value)
    if (!match?.[1]) return null
    const name = match[1].toLowerCase()
    const parameterValue = match[2]?.replace(/\\(.)/g, '$1') ?? match[3]
    if (parameterValue === undefined || params.has(name)) return null
    params.set(name, parameterValue)
  }
  return { type: type.toLowerCase(), params }
}

function* multipartRanges(source: string, start: number, end: number, boundary: string) {
  const marker = `--${boundary}`
  let partStart: number | undefined
  while (start < end) {
    const newline = source.indexOf('\n', start)
    const next = newline < 0 || newline >= end ? end : newline + 1
    if (source.startsWith(marker, start)) {
      let lineEnd = next
      if (source[lineEnd - 1] === '\n') lineEnd--
      if (source[lineEnd - 1] === '\r') lineEnd--
      const suffix = source.slice(start + marker.length, lineEnd)
      if (/^(?:--)?[ \t]*$/.test(suffix)) {
        if (partStart !== undefined) yield { start: partStart, end: start }
        if (suffix.startsWith('--')) {
          if (partStart === undefined) yield null
          return
        }
        partStart = next
      }
    }
    start = next
  }
  // A missing closing boundary makes the list of candidates incomplete.
  yield null
}

type Decoded = Uint8Array | CalendarReplyMimeIgnoredReason

function decodeQuotedPrintable(wire: string, remaining: number): Decoded {
  const bytes = new Uint8Array(Math.min(wire.length, remaining))
  let length = 0
  let whitespaceEnd = 0
  for (let index = 0; index < wire.length; index++) {
    let byte = wire.charCodeAt(index)
    if (byte === 0x3d) {
      if (wire.startsWith('\r\n', index + 1)) {
        index += 2
        continue
      }
      if (wire[index + 1] === '\n') {
        index++
        continue
      }
      const hex = wire.slice(index + 1, index + 3)
      if (!/^[\da-f]{2}$/i.test(hex)) return 'invalid-transfer-encoding'
      byte = Number.parseInt(hex, 16)
      index += 2
    } else if (byte === 0x20 || byte === 0x09) {
      if (index >= whitespaceEnd) {
        whitespaceEnd = index + 1
        while (wire[whitespaceEnd] === ' ' || wire[whitespaceEnd] === '\t') whitespaceEnd++
        if (
          whitespaceEnd === wire.length ||
          wire[whitespaceEnd] === '\n' ||
          wire.startsWith('\r\n', whitespaceEnd)
        ) {
          index = whitespaceEnd - 1
          continue
        }
      }
    } else if (byte !== 0x0a && !wire.startsWith('\r\n', index) && (byte < 0x21 || byte > 0x7e)) {
      return 'invalid-transfer-encoding'
    }
    if (length === bytes.length) return 'limit-exceeded'
    bytes[length++] = byte
  }
  return bytes.subarray(0, length)
}

function decodeCalendar(wire: string, encoding: string, remaining: number): Decoded {
  switch (encoding) {
    case '7bit':
    case '8bit':
      if (wire.length > remaining) return 'limit-exceeded'
      if (encoding === '7bit' && /[\x80-\xff]/.test(wire)) return 'invalid-transfer-encoding'
      return Buffer.from(wire, 'latin1')
    case 'base64': {
      const value = wire.replace(/[ \t\r\n]/g, '')
      const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0
      if (value.length % 4 || /[^a-z0-9+/]/i.test(value.slice(0, value.length - padding))) {
        return 'invalid-transfer-encoding'
      }
      if ((value.length / 4) * 3 - padding > remaining) return 'limit-exceeded'
      const bytes = Buffer.from(value, 'base64')
      return bytes.toString('base64') === value ? bytes : 'invalid-transfer-encoding'
    }
    case 'quoted-printable':
      return decodeQuotedPrintable(wire, remaining)
    default:
      return 'invalid-transfer-encoding'
  }
}

function supportsCharset(bytes: Uint8Array, charset: string | null): boolean {
  if (charset !== 'utf-8') {
    return (charset === null || charset === 'us-ascii') && bytes.every((byte) => byte < 0x80)
  }
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    return true
  } catch {
    return false
  }
}

interface CalendarSearch {
  entities: number
  decodedBytes: number
  reply?: CalendarReplyMimePart
  fallback?: CalendarReplyMimePart
}

function findCalendar(
  source: string,
  headers: EntityHeaders,
  end: number,
  depth: number,
  search: CalendarSearch,
): CalendarReplyMimeIgnoredReason | undefined {
  if (++search.entities > MAX_ENTITIES || depth > MAX_DEPTH) return 'limit-exceeded'
  const types = headers.fields.get('content-type') ?? []
  const encodings = headers.fields.get('content-transfer-encoding') ?? []
  if (types.length > 1 || encodings.length > 1) return 'invalid-mime'
  const contentType = readContentType(types[0] ?? 'text/plain')
  if (!contentType) return 'invalid-mime'
  const { type, params } = contentType
  const encoding = encodings[0]?.toLowerCase() ?? '7bit'

  if (multipartTypes.has(type)) {
    const boundary = params.get('boundary')
    if (!boundary || !/^[a-z0-9'()+_,./:=? -]{1,70}$/i.test(boundary) || boundary.endsWith(' ')) {
      return 'invalid-mime'
    }
    if (encoding !== '7bit' && encoding !== '8bit') return 'invalid-transfer-encoding'
    for (const range of multipartRanges(source, headers.bodyStart, end, boundary)) {
      if (!range) return 'invalid-mime'
      if (depth === MAX_DEPTH || search.entities === MAX_ENTITIES) return 'limit-exceeded'
      const child = readHeaders(source, range.start, range.end, false)
      if (!child) return 'invalid-mime'
      const error = findCalendar(source, child, range.end, depth + 1, search)
      if (error) return error
    }
    return
  }

  if (type !== 'text/calendar') return
  // A multipart delimiter owns its leading newline. Keep any earlier body newline.
  let bodyEnd = end
  if (depth > 0 && bodyEnd > headers.bodyStart && source[bodyEnd - 1] === '\n') {
    bodyEnd--
    if (bodyEnd > headers.bodyStart && source[bodyEnd - 1] === '\r') bodyEnd--
  }
  const bytes = decodeCalendar(
    source.slice(headers.bodyStart, bodyEnd),
    encoding,
    MAX_DECODED_CALENDAR_BYTES - search.decodedBytes,
  )
  if (typeof bytes === 'string') return bytes
  search.decodedBytes += bytes.length
  const charset = params.get('charset')?.toLowerCase() ?? null
  if (!supportsCharset(bytes, charset)) return 'unsupported-charset'

  const method = params.get('method')?.toUpperCase() ?? null
  const calendar = { bytes, charset, method }
  if (method === 'REPLY') {
    const prior = search.reply
    if (
      prior &&
      (prior.bytes.length !== bytes.length ||
        !prior.bytes.every((byte, index) => byte === bytes[index]))
    ) {
      return 'conflicting-reply'
    }
    search.reply ??= calendar
  } else {
    search.fallback ??= calendar
  }
}

/**
 * Extract MIME and receiver metadata from raw mail. The caller must verify ingress
 * provenance and require aligned DMARC before using a reply to authorize a write.
 */
export function parseCalendarReplyMime(
  raw: Uint8Array,
  trustedAuthservId: string,
): CalendarReplyMimeResult {
  if (raw.byteLength > MAX_RAW_BYTES) return { kind: 'ignored', reason: 'limit-exceeded' }
  if (raw.byteLength === 0) return { kind: 'ignored', reason: 'invalid-mime' }
  // Latin-1 keeps string offsets aligned with wire bytes, including UTF-8 and binary attachments.
  const source = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength).toString('latin1')
  const headers = readHeaders(source, 0, source.length, true)
  if (!headers) return { kind: 'ignored', reason: 'invalid-mime' }
  const authenticationResults = parseCalendarReplyAuthentication(
    headers.fields.get('authentication-results')?.[0],
    trustedAuthservId,
  )
  if (!authenticationResults) return { kind: 'ignored', reason: 'unauthenticated' }
  const from = parseCalendarReplyFrom(headers.fields.get('from') ?? [])
  if (!from) return { kind: 'ignored', reason: 'invalid-from' }

  const search: CalendarSearch = { entities: 0, decodedBytes: 0 }
  const error = findCalendar(source, headers, source.length, 0, search)
  if (error) return { kind: 'ignored', reason: error }
  const calendar = search.reply ?? search.fallback
  if (!calendar) return { kind: 'ignored', reason: 'no-calendar' }
  return { kind: 'parsed', from, authenticationResults, calendar }
}
