// Runtime-neutral so the Email Worker can bundle this file without Node or SMTP dependencies.
export const calendarReplyHeaderLimit = 8 * 1024

export function calendarReplyCanonical(
  timestamp: string,
  deliveryId: string,
  envelopeTo: string,
  envelopeFrom: string,
  bodyHash: string,
): string {
  return ['v1', timestamp, deliveryId, envelopeTo, envelopeFrom, bodyHash].join('\n')
}
