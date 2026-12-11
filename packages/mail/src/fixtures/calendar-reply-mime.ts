export const wire = (...lines: string[]) => lines.join('\r\n')

export function entity(headers: string[], body: string) {
  return wire(...headers, '', body)
}

export function multipart(kind: string, boundary: string, parts: string[]) {
  return entity(
    [`Content-Type: multipart/${kind}; boundary="${boundary}"`],
    wire(
      'MIME multipart preamble',
      ...parts.flatMap((part) => [`--${boundary}`, part]),
      `--${boundary}--`,
      'MIME multipart epilogue',
    ),
  )
}

export const replyType = 'Content-Type: text/calendar; method=REPLY; charset=UTF-8'
export const textPart = entity(['Content-Type: text/plain; charset=US-ASCII'], 'Response: Accepted')

export function gmailReplyPart(ics: string) {
  const html = entity(['Content-Type: text/html; charset=UTF-8'], '<p>Accepted</p>')
  const picture = entity(
    ['Content-Type: image/png', 'Content-Transfer-Encoding: base64', 'Content-ID: <logo>'],
    'iVBORw0KGgo=',
  )
  const calendar = entity([replyType], ics)
  const related = multipart('related', 'gmail-image', [html, picture, calendar])
  return multipart('alternative', 'gmail-alternative', [textPart, related])
}

export function outlookReplyPart(ics: string) {
  const encoded = Buffer.from(ics).toString('base64')
  const attachment = entity(
    [
      'Content-Type: text/calendar; name="response.ics";',
      ' method="reply"; charset="UTF-8"',
      'Content-Disposition: attachment; filename="response.ics"',
      'Content-Transfer-Encoding: base64',
    ],
    wire(...(encoded.match(/.{1,76}/g) ?? [])),
  )
  const nonReply = entity(['Content-Type: text/calendar'], 'BEGIN:VCALENDAR\r\nEND:VCALENDAR')
  return multipart('mixed', 'outlook-mixed', [textPart, nonReply, attachment])
}

export function appleReplyPart(quotedPrintable: string) {
  return entity([replyType, 'Content-Transfer-Encoding: quoted-printable'], quotedPrintable)
}
