import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { parseItipReply } from './itip-reply.ts'

const fixture = (name: string) =>
  readFileSync(new URL(`./fixtures/itip-reply/${name}.ics`, import.meta.url), 'utf8')
const gmail = fixture('gmail-accepted')
const organizer = 'rsvp+fixture@example.com'
const attendee = 'ATTENDEE;CN="Ada Example";PARTSTAT=ACCEPTED:MailTo:Ada%2Btag@example.net'
const stamp = 'DTSTAMP:20261211T173234Z'
const uid = 'UID:gmail-example@hourmere'
const targetOrganizer =
  'ORGANIZER;CN="Calendar: RSVPs; Example":MAILTO:rsvp%2Bfixture%40example.com'

describe('parseItipReply', () => {
  it('reads a Gmail-style acceptance, including an omitted sequence and encoded mailboxes', () => {
    expect(parseItipReply(gmail)).toEqual({
      method: 'REPLY',
      uid: 'gmail-example@hourmere',
      sequence: 0,
      dtstamp: Temporal.Instant.from('2026-12-11T17:32:34Z'),
      organizer,
      attendee: { address: 'Ada+tag@example.net', partstat: 'ACCEPTED' },
    })
  })

  it('reads an Outlook-style decline with CRLF, quoted and folded parameters, and client metadata', () => {
    const bytes = Buffer.from(fixture('outlook-declined').replaceAll('\n', '\r\n'))
    expect(parseItipReply(bytes)).toEqual({
      method: 'REPLY',
      uid: 'Outlook-Example@hourmere',
      sequence: 7,
      dtstamp: Temporal.Instant.from('2026-12-11T17:32:35Z'),
      organizer,
      attendee: { address: 'Robin@example.net', partstat: 'DECLINED' },
    })
  })

  it('reads an Apple-style tentative reply and decodes its folded comment and UID', () => {
    const input = fixture('apple-tentative').replace('\n main', '\n\tmain')
    expect(parseItipReply(input)).toEqual({
      method: 'REPLY',
      uid: 'CaseSensitive,apple;test@hourmere',
      sequence: 1,
      dtstamp: Temporal.Instant.from('2026-12-11T17:32:36Z'),
      organizer,
      attendee: { address: 'camille@example.net', partstat: 'TENTATIVE' },
      comment: 'Peut-être, je confirme demain\nCréneau à revoir; merci.',
    })
  })

  it('unfolds a valid UTF-8 sequence split across physical lines', () => {
    const prefix = 'COMMENT:Peut-'
    const input = Buffer.from(gmail.replace('END:VEVENT', `${prefix}être\r\nEND:VEVENT`))
    const fold = input.indexOf(prefix) + prefix.length + 1
    const folded = Buffer.concat([
      input.subarray(0, fold),
      Buffer.from('\r\n '),
      input.subarray(fold),
    ])
    expect(parseItipReply(folded)).toMatchObject({ method: 'REPLY', comment: 'Peut-être' })
  })

  it.each([
    ['gmail-counter', 'unsupported_method'],
    ['outlook-forward', 'unsupported_method'],
    ['malformed-fold', 'malformed'],
  ])('ignores the %s fixture', (name, reason) => {
    expect(parseItipReply(fixture(name))).toEqual({ kind: 'ignored', reason })
  })

  it('accepts ASCII case variations and normalizes only the mailbox domain', () => {
    const input = gmail
      .replace(stamp, 'DTSTAMP:20261211t173234z')
      .replace('PARTSTAT=ACCEPTED', 'partstat=accepted')
      .replace('@example.net', '@ExAmPle.NET')
    expect(parseItipReply(input)).toMatchObject({
      method: 'REPLY',
      dtstamp: Temporal.Instant.from('2026-12-11T17:32:34Z'),
      attendee: { address: 'Ada+tag@example.net', partstat: 'ACCEPTED' },
    })
  })

  it.each(['REQUEST', 'CANCEL', 'COUNTER', 'DECLINECOUNTER', 'REFRESH', 'PUBLISH'])(
    'ignores METHOD:%s',
    (method) => {
      expect(parseItipReply(gmail.replace('METHOD:REPLY', `METHOD:${method}`))).toEqual({
        kind: 'ignored',
        reason: 'unsupported_method',
      })
    },
  )

  it.each([
    ['missing method', gmail.replace('METHOD:REPLY\n', ''), 'missing_method'],
    ['missing event', gmail.replace(/BEGIN:VEVENT[\s\S]*END:VEVENT\n/, ''), 'event_count'],
    [
      'multiple events',
      gmail.replace('END:VCALENDAR', 'BEGIN:VEVENT\nEND:VEVENT\nEND:VCALENDAR'),
      'event_count',
    ],
    ['missing attendee', gmail.replace(`${attendee}\n`, ''), 'attendee_count'],
    ['multiple attendees', gmail.replace(attendee, `${attendee}\n${attendee}`), 'attendee_count'],
    ['absent partstat', gmail.replace(';PARTSTAT=ACCEPTED', ''), 'invalid_partstat'],
    [
      'invalid partstat',
      gmail.replace('PARTSTAT=ACCEPTED', 'PARTSTAT=DELEGATED'),
      'invalid_partstat',
    ],
    ['missing UID', gmail.replace(`${uid}\n`, ''), 'missing_uid'],
    [
      'non-ASCII partstat lookalike',
      gmail.replace('PARTSTAT=ACCEPTED', 'PARTSTAT=TENTATıVE'),
      'invalid_partstat',
    ],
    ['missing DTSTAMP', gmail.replace(`${stamp}\n`, ''), 'missing_dtstamp'],
    ['floating DTSTAMP', gmail.replace(stamp, 'DTSTAMP:20261211T173234'), 'invalid_dtstamp'],
    ['invalid UTC date', gmail.replace(stamp, 'DTSTAMP:20260229T173234Z'), 'invalid_dtstamp'],
    ['invalid UTC time', gmail.replace(stamp, 'DTSTAMP:20261211T246000Z'), 'invalid_dtstamp'],
    ['negative sequence', gmail.replace(uid, `${uid}\nSEQUENCE:-1`), 'invalid_sequence'],
    [
      'out-of-range sequence',
      gmail.replace(uid, `${uid}\nSEQUENCE:2147483648`),
      'invalid_sequence',
    ],
    ['fractional sequence', gmail.replace(uid, `${uid}\nSEQUENCE:1.5`), 'invalid_sequence'],
    ['missing organizer', gmail.replace(`${targetOrganizer}\n`, ''), 'invalid_organizer'],
    ['recurrence ID', gmail.replace(uid, `${uid}\nRECURRENCE-ID:20261215T173000Z`), 'recurrence'],
    ['recurrence rule', gmail.replace(uid, `${uid}\nRRULE:FREQ=DAILY`), 'recurrence'],
    ['recurrence date', gmail.replace(uid, `${uid}\nRDATE:20261216T173000Z`), 'recurrence'],
    [
      'attendee SENT-BY',
      gmail.replace('PARTSTAT=', 'SENT-BY="mailto:proxy@example.org";PARTSTAT='),
      'delegation',
    ],
    [
      'delegated from',
      gmail.replace('PARTSTAT=', 'DELEGATED-FROM="mailto:proxy@example.org";PARTSTAT='),
      'delegation',
    ],
    [
      'delegated to',
      gmail.replace('PARTSTAT=', 'DELEGATED-TO="mailto:proxy@example.org";PARTSTAT='),
      'delegation',
    ],
    [
      'failed request status',
      gmail.replace('2.0;Success', '3.7;Invalid calendar user'),
      'unsuccessful_request_status',
    ],
    [
      'empty request status description',
      gmail.replace('2.0;Success', '2.0;;'),
      'unsuccessful_request_status',
    ],
  ])('ignores %s', (_label, input, reason) => {
    expect(parseItipReply(input)).toEqual({ kind: 'ignored', reason })
  })

  it.each([
    ['duplicate UID', gmail.replace(uid, `${uid}\nuid:another@hourmere`)],
    ['duplicate DTSTAMP', gmail.replace(stamp, `${stamp}\n${stamp}`)],
    ['duplicate method', gmail.replace('METHOD:REPLY', 'METHOD:REPLY\nmethod:REPLY')],
    ['duplicate sequence', gmail.replace(uid, `${uid}\nSEQUENCE:1\nSEQUENCE:2`)],
    [
      'duplicate organizer',
      gmail.replace(targetOrganizer, `${targetOrganizer}\n${targetOrganizer}`),
    ],
    [
      'duplicate attendee parameter',
      gmail.replace('PARTSTAT=ACCEPTED', 'PARTSTAT=ACCEPTED;partstat=DECLINED'),
    ],
    ['multiple calendar roots', gmail + gmail],
    ['unbalanced components', gmail.replace('END:VEVENT\n', '')],
    ['orphan fold after a blank line', gmail.replace('METHOD:REPLY', '\n METHOD:REPLY')],
    ['inline UID encoding', gmail.replace('UID:', 'UID;ENCODING=BASE64:')],
    ['bare CR', gmail.replace('\n', '\r')],
    ['unclosed parameter quote', gmail.replace('CN="Ada Example"', 'CN="Ada Example')],
    ['unpaired surrogate', gmail.replace(uid, 'UID:bad\ud800')],
  ])('ignores %s', (_label, input) => {
    expect(parseItipReply(input)).toMatchObject({ kind: 'ignored' })
  })

  it.each([
    'https://example.net/Ada',
    'mailto:Ada@example.net?subject=change',
    'mailto:Ada@example.net#fragment',
    'mailto:Ada@example.net,Other@example.net',
    'mailto:Ada%40example.net%2COther%40example.net',
    'mailto:Ada%0A@example.net',
    'mailto:Ada%FF@example.net',
    'mailto:Ada%ZZ@example.net',
  ])('rejects a non-mailbox attendee URI (%s)', (uri) => {
    expect(parseItipReply(gmail.replace('MailTo:Ada%2Btag@example.net', uri))).toMatchObject({
      kind: 'ignored',
    })
  })

  it('decodes the mailbox once, without replacing plus signs or changing local-part case', () => {
    const input = gmail.replace('MailTo:Ada%2Btag@example.net', 'mailto:Ada%252B+tag@example.net')
    expect(parseItipReply(input)).toMatchObject({
      method: 'REPLY',
      attendee: { address: 'Ada%2B+tag@example.net', partstat: 'ACCEPTED' },
    })
  })

  it('rejects oversized byte and string inputs by UTF-8 size', () => {
    const wide = gmail.replace(uid, `UID:${'界'.repeat(350_000)}`)
    const expected = { kind: 'ignored', reason: 'oversize' }
    expect(parseItipReply(wide)).toEqual(expected)
    expect(parseItipReply(Buffer.from(wide))).toEqual(expected)
  })

  it('rejects invalid UTF-8 in otherwise valid calendar bytes', () => {
    const input = Buffer.from(gmail)
    input[input.indexOf(uid) + 'UID:'.length] = 0xff
    expect(parseItipReply(input)).toEqual({ kind: 'ignored', reason: 'malformed' })
  })

  it('returns an ignored result for deterministic malformed byte and text inputs', () => {
    let seed = 0x49_54_49_50
    const next = () => {
      seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0
      return seed
    }
    for (let iteration = 0; iteration < 400; iteration++) {
      const bytes = Uint8Array.from({ length: next() % 256 }, () => next() >>> 24)
      expect(parseItipReply(bytes)).toMatchObject({ kind: 'ignored' })

      const offset = next() % gmail.length
      const corrupted = `${gmail.slice(0, offset)}\u0000${gmail.slice(offset)}`
      expect(parseItipReply(corrupted)).toMatchObject({ kind: 'ignored' })
    }
  })

  it('returns for a long malformed content line and a deeply nested component prefix', () => {
    const unterminatedParameter = gmail.replace('CN="Ada Example"', `CN="${';'.repeat(200_000)}`)
    const nested = gmail.replace('BEGIN:VEVENT', 'BEGIN:X-NESTED\n'.repeat(40_000))
    expect(parseItipReply(unterminatedParameter)).toMatchObject({ kind: 'ignored' })
    expect(parseItipReply(nested)).toMatchObject({ kind: 'ignored' })
  })

  it('bounds the number of content lines independently of the byte limit', () => {
    const input = gmail.replace('END:VEVENT', `${'X-A:\n'.repeat(50_000)}END:VEVENT`)
    expect(parseItipReply(input)).toEqual({ kind: 'ignored', reason: 'malformed' })
  })
})
