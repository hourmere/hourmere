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
const TOKEN_BYTES = 16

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

function tokenDigest(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

/** Keep the opaque token out of all persistence and diagnostics in plaintext. */
export function stageCalendarReplyOrganizer(
  { secret, domain, localPart }: CalendarReplyOrganizerConfig,
  scope: CalendarReplyOrganizerScope,
): { protectedOrganizer: string; tokenDigest: string } {
  const token = randomBytes(TOKEN_BYTES).toString('base64url')
  const sealed = sealSecret(organizerKey(secret), organizerBinding(scope, localPart, domain), token)
  return {
    protectedOrganizer: `${PREFIX}${localPart}+${sealed.toString('base64url')}@${domain}`,
    tokenDigest: tokenDigest(token),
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
      /^crsv1::([^@]+)\+([A-Za-z0-9_-]{68})@([^@]+)$/.exec(value) ?? []
    if (!localPart || !sealed || !domain) throw new Error()
    const token = openSecret(
      organizerKey(secret),
      organizerBinding(scope, localPart, domain),
      Buffer.from(sealed, 'base64url'),
    )
    if (!/^[A-Za-z0-9_-]{22}$/.test(token)) throw new Error()
    return { address: `${localPart}+${token}@${domain}`, tokenDigest: tokenDigest(token) }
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
