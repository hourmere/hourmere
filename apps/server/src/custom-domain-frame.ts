import { hkdfSync } from 'node:crypto'
import { decryptCredential, encryptCredential } from '@hourmere/calendars'
import { explicitLanguage } from '@hourmere/core/language'
import { parseSlotLink } from '@hourmere/core/slot-link'
import { z } from 'zod'
import type { CustomDomainPage } from './custom-domain-lookup.ts'

export const FRAME_PATH = '/booking/frame'

/** The same canonical hints go to the main fallback and the authenticated frame. */
export function bookingHints(url: URL) {
  const hints = new URLSearchParams()
  const languages = url.searchParams.getAll('language')
  const language = languages.length === 1 && explicitLanguage(languages[0])
  if (language) hints.set('language', language)
  const slot = parseSlotLink(url.search, url.origin + url.pathname)
  if (slot.status === 'valid') {
    hints.set('start', slot.start)
    hints.set('durationMinutes', String(slot.durationMinutes))
  }
  return hints.toString()
}

const frame = z.strictObject({
  id: z.uuid(),
  generation: z.uuid(),
  organizationId: z.uuid(),
  name: z.string(),
  eventId: z.uuid(),
  path: z.string(),
  hints: z.string(),
  expires: z.int(),
})

/** Public context only. Authenticate the complete address and keep internal IDs opaque
 * with the existing AES-GCM envelope. No session, DNS proof or booking capability. */
export function bookingFrames(secret: string, origin: string) {
  const key = Buffer.from(hkdfSync('sha256', secret, 'Hourmere booking domains', 'frame-v1', 32))
  return {
    issue(
      { id, generation, organizationId, name, eventId }: CustomDomainPage,
      path: string,
      hints: string,
    ) {
      const expires = Date.now() + 15 * 60_000
      const data = JSON.stringify({
        id,
        generation,
        organizationId,
        name,
        eventId,
        path,
        hints,
        expires,
      })
      return encryptCredential(key, origin, data).toString('base64url')
    },
    read(context: string) {
      if (!context || context.length > 2048) return
      try {
        const bytes = Buffer.from(context, 'base64url')
        if (bytes.toString('base64url') !== context) return
        const parsed = frame.parse(JSON.parse(decryptCredential(key, origin, bytes)))
        if (parsed.expires > Date.now()) return parsed
      } catch {
        // Malformed, forged and expired references all fail closed.
      }
    },
  }
}
