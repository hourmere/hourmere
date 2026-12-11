import { createHash, randomBytes } from 'node:crypto'
import { derivePurposeKey, openSecret, sealSecret } from './sealed-secret.ts'

export interface CalendarReplyOrganizerConfig {
  secret: string
  domain: string
  localPart: string
}

export interface CalendarReplyOrganizerScope {
  bookingRootId: string
  organizationId: string
}

const PREFIX = 'crsv1::'
const TOKEN_LENGTH = 26
const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567'

function randomRoutingToken(): string {
  // Append two zero bits to the 128 random bits to encode 26 full base32 symbols.
  let bits = BigInt(`0x${randomBytes(16).toString('hex')}`) << 2n
  let token = ''
  for (let i = 0; i < TOKEN_LENGTH; i++) {
    token = BASE32.charAt(Number(bits & 31n)) + token
    bits >>= 5n
  }
  return token
}

export function isCalendarReplyRoutingToken(token: string): boolean {
  return token.length === TOKEN_LENGTH && !/[^a-z2-7]/.test(token)
}

export function calendarReplyRoutingTokenDigest(token: string): string {
  return createHash('sha256').update(token.toLowerCase()).digest('hex')
}

function organizerKey(secret: string): Buffer {
  return derivePurposeKey(secret, 'hourmere/calendar-replies', 'outbound-organizer')
}

function organizerBinding(
  scope: CalendarReplyOrganizerScope,
  localPart: string,
  domain: string,
): Buffer {
  return Buffer.from(JSON.stringify([scope.organizationId, scope.bookingRootId, localPart, domain]))
}

/** Keep the opaque token out of all persistence and diagnostics in plaintext. */
export function stageCalendarReplyOrganizer(
  { secret, domain, localPart }: CalendarReplyOrganizerConfig,
  scope: CalendarReplyOrganizerScope,
): { protectedOrganizer: string; tokenDigest: string } {
  const token = randomRoutingToken()
  const sealed = sealSecret(organizerKey(secret), organizerBinding(scope, localPart, domain), token)
  return {
    protectedOrganizer: `${PREFIX}${localPart}+${sealed.toString('base64url')}@${domain}`,
    tokenDigest: calendarReplyRoutingTokenDigest(token),
  }
}

export function isProtectedCalendarReplyOrganizer(value: string): boolean {
  // The colon-delimited marker cannot start an ordinary sender mailbox.
  return value.startsWith(PREFIX)
}

/** Validate protected storage before constructing the SMTP-visible organizer. */
export function openCalendarReplyOrganizer(
  secret: string,
  scope: CalendarReplyOrganizerScope,
  value: string,
): { address: string; tokenDigest: string } {
  try {
    const [, localPart, sealed, domain] =
      /^crsv1::([^@]+)\+([A-Za-z0-9_-]+)@([^@]+)$/.exec(value) ?? []
    // The 29-byte framing plus either 22 or 26 bytes of token encode to 68 or 74 symbols.
    if (!localPart || !sealed || !domain || (sealed.length !== 68 && sealed.length !== 74)) {
      throw new Error()
    }
    const token = openSecret(
      organizerKey(secret),
      organizerBinding(scope, localPart, domain),
      Buffer.from(sealed, 'base64url'),
    )
    // Pre-release organizers keep their issued address and exact digest for outbound mail.
    if (token.length === 22 && !/[^A-Za-z0-9_-]/.test(token)) {
      return {
        address: `${localPart}+${token}@${domain}`,
        tokenDigest: createHash('sha256').update(token).digest('hex'),
      }
    }
    if (!isCalendarReplyRoutingToken(token)) throw new Error()
    return {
      address: `${localPart}+${token}@${domain}`,
      tokenDigest: calendarReplyRoutingTokenDigest(token),
    }
  } catch {
    throw new Error('Invalid protected calendar reply organizer')
  }
}

export function stagedCalendarReplyOrganizer(snapshot: unknown): string | undefined {
  if (snapshot === null || typeof snapshot !== 'object' || !('calendarReplyOrganizer' in snapshot))
    return
  const value = snapshot.calendarReplyOrganizer
  return typeof value === 'string' && isProtectedCalendarReplyOrganizer(value) ? value : undefined
}
