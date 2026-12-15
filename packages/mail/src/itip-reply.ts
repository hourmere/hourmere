const MAX_REPLY_BYTES = 1_048_576
const MAX_SEQUENCE = 2_147_483_647
const MAX_CONTENT_LINES = 50_000
const ASCII_TOKEN = /^[a-z0-9-]+$/i
const RECURRENCE_PROPERTIES = ['RECURRENCE-ID', 'RRULE', 'RDATE', 'EXDATE', 'EXRULE']
const REPLY_PROPERTIES = new Set([
  'ATTENDEE',
  'UID',
  'DTSTAMP',
  'SEQUENCE',
  'ORGANIZER',
  'REQUEST-STATUS',
  'COMMENT',
  ...RECURRENCE_PROPERTIES,
])

export type ItipPartstat = 'ACCEPTED' | 'DECLINED' | 'TENTATIVE'

export interface ItipReply {
  method: 'REPLY'
  uid: string
  sequence: number
  dtstamp: Temporal.Instant
  organizer: string
  attendee: { address: string; partstat: ItipPartstat }
  /** Untrusted text for the caller to discard before processing RSVP state. */
  comment?: string
}

export type ItipReplyIgnoreReason =
  | 'missing_method'
  | 'unsupported_method'
  | 'event_count'
  | 'attendee_count'
  | 'invalid_partstat'
  | 'missing_uid'
  | 'missing_dtstamp'
  | 'invalid_dtstamp'
  | 'invalid_sequence'
  | 'invalid_organizer'
  | 'invalid_attendee'
  | 'recurrence'
  | 'delegation'
  | 'unsuccessful_request_status'
  | 'oversize'
  | 'malformed'

type IgnoredReply = { kind: 'ignored'; reason: ItipReplyIgnoreReason }
export type ItipReplyResult = ItipReply | IgnoredReply
const ignored = (reason: ItipReplyIgnoreReason): IgnoredReply => ({ kind: 'ignored', reason })

type Property = { name: string; params: Map<string, string[]>; value: string }
const malformed = (): never => {
  throw new SyntaxError('Malformed iCalendar')
}

function unfold(input: string | Uint8Array): string {
  if (typeof input === 'string' && !input.isWellFormed()) return malformed()
  // Latin-1 gives a reversible view of the bytes, so folding can split a UTF-8 code point.
  const wire = typeof input === 'string' ? input : Buffer.from(input).toString('latin1')
  const lines = wire.replaceAll('\r\n', '\n')
  if (lines.includes('\r') || /(?:^|\n\n|^\n)[ \t]|\n[ \t](?:\n|$)/.test(lines)) {
    return malformed()
  }
  const unfolded = lines.replace(/\n[ \t]/g, '')
  const decoded =
    typeof input === 'string'
      ? unfolded
      : new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
          Buffer.from(unfolded, 'latin1'),
        )
  // biome-ignore lint/suspicious/noControlCharactersInRegex: iCalendar permits only tab and line breaks here.
  if (/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/.test(decoded)) return malformed()
  return decoded.endsWith('\n') ? decoded.slice(0, -1) : decoded
}

function property(line: string): Property {
  const name = /^[a-z0-9-]+/i.exec(line)?.[0]
  if (!name) return malformed()
  const params = new Map<string, string[]>()
  const keyToken = /;([a-z0-9-]+)=/iy
  const valueToken = /"([^"]*)"|([^";:,]*)/y
  let position = name.length
  while (line[position] === ';') {
    keyToken.lastIndex = position
    const key = keyToken.exec(line)?.[1]?.toUpperCase()
    if (!key || params.has(key)) return malformed()
    const values: string[] = []
    position = keyToken.lastIndex
    for (;;) {
      valueToken.lastIndex = position
      const match = valueToken.exec(line)
      if (!match) return malformed()
      values.push(match[1] ?? match[2] ?? '')
      position = valueToken.lastIndex
      if (line[position] !== ',') break
      position++
    }
    params.set(key, values)
  }
  if (line[position] !== ':') return malformed()
  return { name: name.toUpperCase(), params, value: line.slice(position + 1) }
}

function unescapeText(value: string): string {
  return value.replace(/\\([\s\S]|$)/g, (_escape, char: string) => {
    if (char === 'n' || char === 'N') return '\n'
    if (char === ',' || char === ';' || char === '\\') return char
    return malformed()
  })
}

function mailbox(uri: string): string | undefined {
  // Disallow query, fragment and address-list delimiters before a single URI decode.
  const encoded = /^mailto:([a-z0-9._~!$'*+@%-]+)$/i.exec(uri)?.[1]
  if (!encoded) return undefined
  let address: string
  try {
    address = decodeURIComponent(encoded)
  } catch {
    return undefined
  }
  const [local, domain, extra] = address.split('@')
  if (!local || !domain || extra !== undefined || local.length > 64 || address.length > 254) {
    return undefined
  }
  if (!/^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/i.test(local)) {
    return undefined
  }
  if (!domain.split('.').every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))) {
    return undefined
  }
  return `${local}@${domain.toLowerCase()}`
}

function valueType(property: Property, type: string): boolean {
  if (property.params.has('ENCODING')) return false
  const values = property.params.get('VALUE')
  if (!values) return true
  const [value] = values
  return values.length === 1 && !!value && ASCII_TOKEN.test(value) && value.toUpperCase() === type
}

function timestamp(stamp: Property): Temporal.Instant | undefined {
  if (!valueType(stamp, 'DATE-TIME') || stamp.params.has('TZID')) return undefined
  const fields = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)([0-5]\d)Z$/i.exec(stamp.value)
  if (!fields || fields[1] === '0000') return undefined
  const [, year, month, day, hour, minute, second] = fields
  try {
    return Temporal.Instant.from(`${year}-${month}-${day}T${hour}:${minute}:${second}Z`)
  } catch {
    return undefined
  }
}

function eventReply(event: Property[]): ItipReplyResult {
  const single = (name: string) => {
    const matches = event.filter((p) => p.name === name)
    return matches.length > 1 ? malformed() : matches[0]
  }
  if (event.some((p) => RECURRENCE_PROPERTIES.includes(p.name))) {
    return ignored('recurrence')
  }
  const attendees = event.filter((p) => p.name === 'ATTENDEE')
  const attendee = attendees[0]
  if (attendees.length !== 1 || !attendee) return ignored('attendee_count')
  if (['DELEGATED-TO', 'DELEGATED-FROM', 'SENT-BY'].some((key) => attendee.params.has(key))) {
    return ignored('delegation')
  }
  const [rawPartstat, extra] = attendee.params.get('PARTSTAT') ?? []
  const partstat = rawPartstat && /^[a-z]+$/i.test(rawPartstat) && rawPartstat.toUpperCase()
  if (
    extra !== undefined ||
    (partstat !== 'ACCEPTED' && partstat !== 'DECLINED' && partstat !== 'TENTATIVE')
  ) {
    return ignored('invalid_partstat')
  }

  const uidProperty = single('UID')
  if (!uidProperty?.value) return ignored('missing_uid')
  if (!valueType(uidProperty, 'TEXT')) return malformed()
  const uid = unescapeText(uidProperty.value)
  if (!uid.trim() || /[\t\n]/.test(uid)) return malformed()
  const stamp = single('DTSTAMP')
  if (!stamp) return ignored('missing_dtstamp')
  const dtstamp = timestamp(stamp)
  if (!dtstamp) return ignored('invalid_dtstamp')

  const sequenceProperty = single('SEQUENCE')
  const sequence = sequenceProperty ? Number(sequenceProperty.value) : 0
  if (
    sequenceProperty &&
    (!valueType(sequenceProperty, 'INTEGER') ||
      !/^\+?\d+$/.test(sequenceProperty.value) ||
      sequence > MAX_SEQUENCE)
  ) {
    return ignored('invalid_sequence')
  }

  const organizerProperty = single('ORGANIZER')
  if (!organizerProperty || !valueType(organizerProperty, 'CAL-ADDRESS')) {
    return ignored('invalid_organizer')
  }
  const sentBy = organizerProperty.params.get('SENT-BY')
  if (sentBy && (sentBy.length !== 1 || !sentBy[0] || !mailbox(sentBy[0]))) {
    return ignored('invalid_organizer')
  }
  const organizer = mailbox(organizerProperty.value)
  if (!organizer) return ignored('invalid_organizer')
  const address = valueType(attendee, 'CAL-ADDRESS') && mailbox(attendee.value)
  if (!address) return ignored('invalid_attendee')
  if (
    event.some(
      (p) =>
        p.name === 'REQUEST-STATUS' &&
        (!valueType(p, 'TEXT') || !/^2\.\d+(?:\.\d+)?;[^;]/.test(p.value)),
    )
  ) {
    return ignored('unsuccessful_request_status')
  }

  const comment = event.find((p) => p.name === 'COMMENT')
  if (comment && !valueType(comment, 'TEXT')) return malformed()
  return {
    method: 'REPLY',
    uid,
    sequence,
    dtstamp,
    organizer,
    attendee: { address, partstat },
    ...(comment ? { comment: unescapeText(comment.value) } : {}),
  }
}

/** Parse a transfer-decoded text/calendar part using the single-event RSVP profile. */
export function parseItipReply(input: string | Uint8Array): ItipReplyResult {
  try {
    if (
      input.length > MAX_REPLY_BYTES ||
      (typeof input === 'string' && Buffer.byteLength(input, 'utf8') > MAX_REPLY_BYTES)
    ) {
      return ignored('oversize')
    }
    const stack: string[] = []
    const event: Property[] = []
    let events = 0
    let method: string | undefined
    let closed = false
    let extraComponent = false
    const lines = unfold(input).split('\n', MAX_CONTENT_LINES + 1)
    if (lines.length > MAX_CONTENT_LINES) return malformed()
    for (const line of lines) {
      if (closed) return malformed()
      const p = property(line)
      const parent = stack.at(-1)
      if (p.name === 'BEGIN' || p.name === 'END') {
        if (p.params.size || !ASCII_TOKEN.test(p.value)) return malformed()
        const component = p.value.toUpperCase()
        if (p.name === 'END') {
          if (stack.pop() !== component) return malformed()
          closed = stack.length === 0
          continue
        }
        if ((component === 'VCALENDAR') !== (parent === undefined) || stack.length >= 3) {
          return malformed()
        }
        if (component === 'VEVENT') {
          if (parent !== 'VCALENDAR') return malformed()
          events++
        } else if (
          parent &&
          !(
            (parent === 'VCALENDAR' && component === 'VTIMEZONE') ||
            (parent === 'VTIMEZONE' && (component === 'STANDARD' || component === 'DAYLIGHT'))
          )
        ) {
          extraComponent = true
        }
        stack.push(component)
      } else if (!parent) {
        return malformed()
      } else if (p.name === 'METHOD') {
        if (
          parent !== 'VCALENDAR' ||
          method !== undefined ||
          !valueType(p, 'TEXT') ||
          !ASCII_TOKEN.test(p.value)
        )
          return malformed()
        method = p.value.toUpperCase()
      } else if (parent === 'VEVENT' && events === 1 && REPLY_PROPERTIES.has(p.name)) {
        event.push(p)
      }
    }
    if (!closed) return malformed()
    if (method === undefined) return ignored('missing_method')
    if (method !== 'REPLY') return ignored('unsupported_method')
    if (events !== 1) return ignored('event_count')
    if (extraComponent) return malformed()
    return eventReply(event)
  } catch {
    return ignored('malformed')
  }
}
