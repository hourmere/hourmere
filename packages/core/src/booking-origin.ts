/** Only a reusable, full-page invitation may leave the operator's origin.
 * The server supplies an already validated, live customer name for that event.
 * Never put it in persisted widget markup, private actions or metadata. */
export function bookingOrigin(
  publicUrl: string,
  purpose: 'share' | 'slot' | 'open' | 'embed' | 'canonical' | 'manage' | 'host',
  activeName?: string,
): string {
  if (activeName && (purpose === 'share' || purpose === 'slot' || purpose === 'open'))
    return `https://${activeName}`
  return new URL(publicUrl).origin
}
