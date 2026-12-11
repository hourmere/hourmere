import { describe, expect, it } from 'vitest'
import { parseCalendarReplyMime } from './calendar-reply-mime.ts'

const authservId = 'mx.receiver.example'
const fromHeader = 'From: Invitee <invitee@example.net>'
const passHeader = `Authentication-Results: ${authservId}; dmarc=pass header.from=example.net`
const replyType = 'Content-Type: text/calendar; method=REPLY; charset=UTF-8'
const wire = (...lines: string[]) => lines.join('\r\n')

function entity(headers: string[], body: string) {
  return wire(...headers, '', body)
}

function multipart(kind: string, boundary: string, parts: string[]) {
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

function message(part: string, headers = [passHeader, fromHeader]) {
  return Buffer.from(wire(...headers, 'MIME-Version: 1.0', part))
}

const ics = wire(
  'BEGIN:VCALENDAR',
  'VERSION:2.0',
  'PRODID:-//Example//Reply fixture//EN',
  'METHOD:REPLY',
  'BEGIN:VEVENT',
  'UID:synthetic@example.net',
  'DTSTAMP:20260113T100000Z',
  'ORGANIZER:mailto:reply@example.org',
  'ATTENDEE;PARTSTAT=ACCEPTED:mailto:invitee@example.net',
  'END:VEVENT',
  'END:VCALENDAR',
  '',
)
const calendar = entity([replyType], ics)
const textPart = entity(['Content-Type: text/plain; charset=US-ASCII'], 'Response: Accepted')

function parse(raw: Uint8Array) {
  return parseCalendarReplyMime(raw, authservId)
}

function parsed(raw: Uint8Array) {
  const result = parse(raw)
  expect(result.kind).toBe('parsed')
  if (result.kind === 'ignored') throw new Error(result.reason)
  return result
}

function expectCalendar(raw: Uint8Array, content: string) {
  const result = parsed(raw)
  expect(result.calendar).toMatchObject({ charset: 'utf-8', method: 'REPLY' })
  expect(Buffer.from(result.calendar.bytes)).toEqual(Buffer.from(content))
  return result
}

describe('calendar reply MIME extraction', () => {
  it('extracts a Gmail-style inline reply from nested alternative and related parts', () => {
    const html = entity(['Content-Type: text/html; charset=UTF-8'], '<p>Accepted</p>')
    const picture = entity(
      ['Content-Type: image/png', 'Content-Transfer-Encoding: base64', 'Content-ID: <logo>'],
      'iVBORw0KGgo=',
    )
    const related = multipart('related', 'gmail-image', [html, picture, calendar])
    const alternative = multipart('alternative', 'gmail-alternative', [textPart, related])
    const raw = message(alternative, [
      `Authentication-Results: ${authservId}; dkim=pass header.d=example.net;`,
      '\tdmarc=pass (p=none dis=none) header.from=example.net',
      fromHeader,
      'Subject: Accepted: Calendar invite',
    ])
    const result = expectCalendar(raw, ics)
    expect(result.from).toEqual({
      address: 'invitee@example.net',
      domain: 'example.net',
      localPart: 'invitee',
    })
    expect(result.authenticationResults).toEqual({
      authservId,
      dmarc: 'pass',
      headerFrom: 'example.net',
    })
  })

  it('extracts an Outlook-style base64 .ics attachment and prefers its REPLY method', () => {
    const encoded = Buffer.from(ics).toString('base64')
    const attachment = entity(
      [
        'Content-Type: text/calendar; name="response.ics";',
        ' method="reply"; charset="UTF-8"',
        'Content-Disposition: attachment; filename="response.ics"',
        'Content-Transfer-Encoding: base64',
      ],
      wire(encoded.slice(0, 76), encoded.slice(76, 152), encoded.slice(152)),
    )
    const nonReply = entity(['Content-Type: text/calendar'], 'BEGIN:VCALENDAR\r\nEND:VCALENDAR')
    const raw = message(multipart('mixed', 'outlook-mixed', [textPart, nonReply, attachment]))
    expectCalendar(raw, ics)
  })

  it('preserves decoded UTF-8 bytes and calendar folding in an Apple-style reply', () => {
    const quotedPrintable = ics
      .replace('PARTSTAT=ACCEPTED', 'PARTSTAT=3DACCEPTED')
      .replace(
        'END:VEVENT',
        wire('COMMENT:Accept=C3=A9e =', 'avec plaisir', ' suite', 'END:VEVENT'),
      )
    const expected = ics.replace(
      'END:VEVENT',
      wire('COMMENT:Acceptée avec plaisir', ' suite', 'END:VEVENT'),
    )
    const raw = message(
      entity([replyType, 'Content-Transfer-Encoding: quoted-printable'], quotedPrintable),
      [passHeader, 'From: =?UTF-8?Q?Invit=C3=A9e=2C_Exemple?= <Invitee@EXAMPLE.NET>'],
    )
    const result = expectCalendar(raw, expected)
    expect(result.from).toEqual({
      address: 'invitee@example.net',
      domain: 'example.net',
      localPart: 'Invitee',
    })
  })

  it('returns a text/calendar fallback without an explicit method', () => {
    const result = parsed(message(entity(['Content-Type: text/calendar'], ics)))
    expect(result.calendar).toMatchObject({ method: null, charset: null })
    expect(Buffer.from(result.calendar.bytes)).toEqual(Buffer.from(ics))
  })

  it('rejects conflicting REPLY parts and accepts identical decoded copies', () => {
    const different = entity([replyType], ics.replace('ACCEPTED', 'DECLINED'))
    const encodedCopy = entity(
      [replyType, 'Content-Transfer-Encoding: base64'],
      Buffer.from(ics).toString('base64'),
    )
    expect(parse(message(multipart('mixed', 'duplicates', [calendar, different])))).toEqual({
      kind: 'ignored',
      reason: 'conflicting-reply',
    })
    expectCalendar(message(multipart('mixed', 'duplicates', [calendar, encodedCopy])), ics)
  })

  it('ignores filename-only calendar attachments and does not unwrap attached mail', () => {
    const filenameOnly = entity(
      ['Content-Type: application/octet-stream', 'Content-Disposition: attachment; filename=a.ics'],
      ics,
    )
    const forwarded = entity(['Content-Type: message/rfc822'], message(calendar).toString('utf8'))
    expect(parse(message(multipart('mixed', 'attachments', [filenameOnly, forwarded])))).toEqual({
      kind: 'ignored',
      reason: 'no-calendar',
    })
  })
})

describe('calendar reply sender evidence', () => {
  it('keeps the trusted failure even when a lower field claims a pass', () => {
    const failHeader = `Authentication-Results: ${authservId}; dmarc=fail header.from=example.org`
    const result = parsed(message(calendar, [failHeader, passHeader, fromHeader]))
    expect(result.authenticationResults).toEqual({
      authservId,
      dmarc: 'fail',
      headerFrom: 'example.org',
    })
  })

  it('returns none when the topmost trusted field has no DMARC verdict', () => {
    const noneHeader = `Authentication-Results: ${authservId}; none`
    const result = parsed(message(calendar, [noneHeader, passHeader, fromHeader]))
    expect(result.authenticationResults).toEqual({ authservId, dmarc: 'none', headerFrom: null })
  })

  it('reads DMARC syntax only outside comments and quoted reasons', () => {
    const raw = message(calendar, [
      `Authentication-Results: ${authservId} (outer (; dmarc=pass header.from=example.net));`,
      '\tdmarc=fail reason="synthetic; dmarc=pass header.from=example.net" header.from=example.org',
      fromHeader,
    ])
    expect(parsed(raw).authenticationResults).toEqual({
      authservId,
      dmarc: 'fail',
      headerFrom: 'example.org',
    })
  })

  it('does not project a pass from conflicting DMARC results in the trusted field', () => {
    const ambiguous = `${passHeader}; dmarc=fail header.from=example.net`
    expect(parsed(message(calendar, [ambiguous, fromHeader])).authenticationResults).toEqual({
      authservId,
      dmarc: 'none',
      headerFrom: null,
    })
  })

  it('ignores a forged topmost field with a near-match id even above a trusted pass', () => {
    const forged = `Authentication-Results: ${authservId}.example.org; dmarc=pass header.from=example.net`
    expect(parse(message(calendar, [forged, passHeader, fromHeader]))).toEqual({
      kind: 'ignored',
      reason: 'unauthenticated',
    })
  })

  it('requires Authentication-Results even when ARC and Received-SPF claim passes', () => {
    const raw = message(calendar, [
      `ARC-Authentication-Results: i=1; ${authservId}; dmarc=pass header.from=example.net`,
      'Received-SPF: pass (example.net: permitted sender)',
      fromHeader,
    ])
    expect(parse(raw)).toEqual({ kind: 'ignored', reason: 'unauthenticated' })
  })

  it.each([
    ['missing From', []],
    ['multiple mailboxes', ['From: <invitee@example.net>, <guest@example.net>']],
    ['multiple From fields', [fromHeader, fromHeader]],
  ])('rejects %s', (_name, fromFields) => {
    expect(parse(message(calendar, [passHeader, ...fromFields]))).toEqual({
      kind: 'ignored',
      reason: 'invalid-from',
    })
  })
})

describe('calendar reply MIME limits and errors', () => {
  it('rejects raw mail beyond 1 MiB', () => {
    expect(parse(new Uint8Array(1_048_577))).toEqual({ kind: 'ignored', reason: 'limit-exceeded' })
  })

  it('enforces 64 KiB of decoded calendar data, even across parts', () => {
    function withEncodedLength(size: number) {
      return entity(
        [replyType, 'Content-Transfer-Encoding: base64'],
        Buffer.alloc(size, 'A').toString('base64'),
      )
    }

    expect(parsed(message(withEncodedLength(65_536))).calendar.bytes).toHaveLength(65_536)
    expect(parse(message(withEncodedLength(65_537)))).toEqual({
      kind: 'ignored',
      reason: 'limit-exceeded',
    })
    const raw = message(multipart('mixed', 'over-budget', [withEncodedLength(65_536), calendar]))
    expect(parse(raw)).toEqual({ kind: 'ignored', reason: 'limit-exceeded' })
  })

  it('counts ignored attachments against the 32-entity cap', () => {
    const binary = entity(
      ['Content-Type: application/octet-stream', 'Content-Disposition: attachment; filename=a.bin'],
      'example',
    )
    const withAttachments = (count: number) =>
      message(multipart('mixed', 'counted', [calendar, ...Array<string>(count).fill(binary)]))
    expectCalendar(withAttachments(30), ics)
    expect(parse(withAttachments(31))).toEqual({ kind: 'ignored', reason: 'limit-exceeded' })
  })

  it('stops walking multipart entities beyond calendar depth four', () => {
    function nested(depth: number) {
      let part = calendar
      for (let index = 0; index < depth; index++) {
        part = multipart('mixed', `nest-${index}`, [part])
      }
      return message(part)
    }

    expectCalendar(nested(4), ics)
    expect(parse(nested(5))).toEqual({ kind: 'ignored', reason: 'limit-exceeded' })
    expect(parse(nested(1500))).toEqual({ kind: 'ignored', reason: 'limit-exceeded' })
  })

  it.each(['QUJD*REVG', 'QUJ=REVG', 'QQ='])('rejects malformed base64 %s', (body) => {
    const raw = message(entity([replyType, 'Content-Transfer-Encoding: base64'], body))
    expect(parse(raw)).toEqual({ kind: 'ignored', reason: 'invalid-transfer-encoding' })
  })

  it('rejects a malformed quoted-printable escape', () => {
    const raw = message(entity([replyType, 'Content-Transfer-Encoding: quoted-printable'], 'a=GF'))
    expect(parse(raw)).toEqual({ kind: 'ignored', reason: 'invalid-transfer-encoding' })
  })

  it('rejects an unsupported calendar charset', () => {
    const raw = message(entity(['Content-Type: text/calendar; charset=iso-8859-1'], ics))
    expect(parse(raw)).toEqual({ kind: 'ignored', reason: 'unsupported-charset' })
  })

  it('requires an explicit UTF-8 charset for non-ASCII 8bit calendar data', () => {
    const withNonAscii = ics.replace('END:VEVENT', wire('COMMENT:Acceptée', 'END:VEVENT'))
    const encoding = 'Content-Transfer-Encoding: 8bit'
    expectCalendar(message(entity([replyType, encoding], withNonAscii)), withNonAscii)
    const unlabeled = message(entity(['Content-Type: text/calendar', encoding], withNonAscii))
    expect(parse(unlabeled)).toEqual({ kind: 'ignored', reason: 'unsupported-charset' })
  })

  it('returns a typed result for truncated mail and arbitrary bytes', () => {
    const raw = message(multipart('mixed', 'truncation', [textPart, calendar]))
    for (let length = 0; length <= raw.length; length++) {
      expect(['ignored', 'parsed']).toContain(parse(raw.subarray(0, length)).kind)
    }

    const bytes = Uint8Array.from({ length: 256 }, (_, i) => i)
    for (let length = 0; length <= bytes.length; length++) {
      expect(parse(bytes.subarray(0, length)).kind).toBe('ignored')
    }
  })

  it('returns a typed result for a detached byte array', () => {
    const bytes = new Uint8Array(1)
    structuredClone(bytes, { transfer: [bytes.buffer] })
    expect(parse(bytes)).toEqual({ kind: 'ignored', reason: 'invalid-mime' })
  })
})
