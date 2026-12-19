import {
  type CalendarReplyResult,
  type CaptureCalendarReplyTransition,
  type Db,
  findCalendarReplyRootByTokenDigest,
  recordCalendarReply,
} from '@hourmere/db'
import { parseCalendarReplyMime } from '@hourmere/mail/calendar-reply-mime'
import { parseItipReply } from '@hourmere/mail/ics'
import { latestBookingId } from './booking-chain.ts'
import {
  calendarReplyRoutingTokenDigest,
  isCalendarReplyRoutingToken,
} from './calendar-reply-organizer.ts'

export interface CalendarReplyDelivery {
  raw: Uint8Array
  envelopeRecipient: string
  trustedAuthservId: string
  /** First trusted receipt time, retained on every retry. */
  receivedAt: Date
}

export interface CalendarReplyRoute {
  domain: string
  localPart?: string
}

export type CalendarReplyOutcome =
  | CalendarReplyResult
  | 'unauthenticated'
  | 'invalid_mime'
  | 'invalid_itip'
  | 'method_mismatch'
  | 'uid_mismatch'

const dotAtom = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/i

/** Validate the signed envelope shape without looking up a booking or parsing mail. */
export function parseCalendarReplyAlias(envelopeRecipient: string, route: CalendarReplyRoute) {
  const [local, domain, extra] = envelopeRecipient.split('@')
  const prefix = `${route.localPart ?? 'rsvp'}+`
  const normalizedLocal = local?.toLowerCase()
  const normalizedDomain = domain?.toLowerCase()
  if (
    !local ||
    !normalizedDomain ||
    normalizedDomain !== route.domain.toLowerCase() ||
    extra !== undefined ||
    envelopeRecipient.length > 254 ||
    local.length > 64 ||
    dotAtom.exec(local)?.[0] !== local ||
    !normalizedLocal?.startsWith(prefix.toLowerCase())
  ) {
    return undefined
  }

  const token = normalizedLocal.slice(prefix.length)
  if (!isCalendarReplyRoutingToken(token)) return undefined
  return { token, prefix, normalizedLocal, normalizedDomain }
}

/**
 * Process one verified, decrypted delivery. The caller owns ingress verification and
 * receipt-generation enablement. Outcomes contain no mail data.
 */
export async function processCalendarReply(
  db: Db,
  delivery: CalendarReplyDelivery,
  route: CalendarReplyRoute,
  captureTransition?: CaptureCalendarReplyTransition,
): Promise<CalendarReplyOutcome> {
  const { raw, envelopeRecipient, trustedAuthservId, receivedAt } = delivery
  const alias = parseCalendarReplyAlias(envelopeRecipient, route)
  if (!alias) return 'ineligible'
  const { token, prefix, normalizedLocal, normalizedDomain } = alias
  const tokenDigest = calendarReplyRoutingTokenDigest(token)
  const root = await findCalendarReplyRootByTokenDigest(db, tokenDigest)
  if (!root) return 'ineligible'

  const mime = parseCalendarReplyMime(raw, trustedAuthservId)
  if (mime.kind === 'ignored') {
    return mime.reason === 'unauthenticated' ? 'unauthenticated' : 'invalid_mime'
  }
  const { authenticationResults, from, calendar } = mime
  if (authenticationResults.dmarc !== 'pass' || authenticationResults.headerFrom !== from.domain) {
    return 'unauthenticated'
  }

  const reply = parseItipReply(calendar.bytes)
  if ('kind' in reply) return 'invalid_itip'
  if (calendar.method !== reply.method) return 'method_mismatch'
  if (reply.uid !== `${root.bookingRootId}@hourmere`) return 'uid_mismatch'
  if (reply.organizer.toLowerCase() !== `${normalizedLocal}@${normalizedDomain}`)
    return 'organizer_mismatch'
  const attendeeAddress = `${from.localPart}@${from.domain}`
  if (reply.attendee.address !== attendeeAddress) return 'unknown_attendee'

  const { bookingId } = await db
    .selectNoFrom(latestBookingId(root.bookingRootId, root.organizationId).as('bookingId'))
    .executeTakeFirstOrThrow()
  return recordCalendarReply(
    db,
    {
      ...root,
      bookingId,
      tokenDigest,
      // Match the exact emitted organizer digest even when the client rewrites alias case.
      organizer: `${prefix}${token}@${normalizedDomain}`,
      attendeeAddress,
      sequence: reply.sequence,
      partstat: reply.attendee.partstat,
      dtstamp: new Date(reply.dtstamp.epochMilliseconds),
      receivedAt,
    },
    captureTransition,
  )
}
