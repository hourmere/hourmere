import { EMBED_ID, embedOrigin } from '@hourmere/core/embed'
import { explicitLanguage } from '@hourmere/core/language'
import { createContext, useContext } from 'react'

// A server-admitted full-page booking frame never participates in widget messaging.
export const BookingFrameContext = createContext<string | undefined>(undefined)
export const useBookingFrame = () => !!useContext(BookingFrameContext)

export const EmbeddedContext = createContext(false)
export const useEmbedded = () => useContext(EmbeddedContext)
export function embedMessageContext() {
  const q = new URLSearchParams(window.location.search),
    origin = embedOrigin(q.get('parentOrigin') ?? ''),
    id = q.get('embedId')
  if (
    !origin ||
    !id ||
    !EMBED_ID.test(id) ||
    q.getAll('parentOrigin').length !== 1 ||
    q.getAll('embedId').length !== 1 ||
    q.getAll('language').length > 1 ||
    (q.has('language') && !explicitLanguage(q.get('language'))) ||
    window.parent === window
  )
    return undefined
  return { origin, id }
}
/** Completion is deliberately data-free: no identifiers, attendees, answers or tokens. */
export function notifyEmbedBooked() {
  const target = embedMessageContext()
  if (target) window.parent.postMessage({ type: 'hourmere:booked', id: target.id }, target.origin)
}
/** Only the saved capability is disclosed; the continuation target stays in the frame. */
export function notifyEmbedReady(allowEmbedParent: boolean) {
  const target = embedMessageContext()
  if (target)
    window.parent.postMessage(
      { type: 'hourmere:ready', id: target.id, allowEmbedParent },
      target.origin,
    )
}
/** The widget marker can only narrow saved permission, including after a policy race. */
export function embedParentRedirectAllowed() {
  const query = new URLSearchParams(window.location.search),
    values = query.getAll('parentRedirect')
  // Legacy widgets have an embed ID but cannot grant parent navigation. Manual iframe
  // integrations have neither marker and own their sandbox configuration.
  return (
    (values.length === 0 && !query.has('embedId')) ||
    (values.length === 1 && values[0] === 'enabled')
  )
}
