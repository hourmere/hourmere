import { createHash, randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import {
  type CaptureCalendarReplyTransition,
  calendarReplyEligibilityAtCreation,
  createDb,
  type Db,
  readCalendarReplyState,
} from '@hourmere/db'
import { createTestDatabase, type TestDatabase } from '@hourmere/db/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  groupFixture,
  insertRecord,
  insertSeat,
  insertSlot,
  transaction,
} from '../../db/src/group-seats-fixtures.ts'
import {
  appleReplyPart,
  entity,
  gmailReplyPart,
  multipart,
  outlookReplyPart,
  replyType,
  wire,
} from '../../mail/src/fixtures/calendar-reply-mime.ts'
import { processCalendarReply } from './calendar-replies.ts'
import {
  openCalendarReplyOrganizer,
  stageCalendarReplyOrganizer,
} from './calendar-reply-organizer.ts'

const serverUrl = process.env.DATABASE_URL
const domain = 'replies.example.test'
const trustedAuthservId = 'mx.receiver.example'
const booker = 'Ada+tag@example.net'
const guest = 'Robin@example.net'
const appleGuest = 'camille@example.net'
const issuedAt = new Date('2026-12-11T17:30:00Z')
const receivedAt = new Date('2026-12-11T17:33:00Z')
const startAt = new Date('2026-12-15T17:30:00Z')
const endAt = new Date('2026-12-15T18:00:00Z')
const digest = (value: string) => createHash('sha256').update(value).digest('hex')
const auth = `Authentication-Results: ${trustedAuthservId}`
const pass = `${auth}; dmarc=pass header.from=EXAMPLE.NET`

type Client = 'gmail' | 'outlook' | 'apple'
type Recipient = { bookingRootId: string; organizationId: string; alias: string }

const clients = {
  gmail: ['gmail-accepted', booker],
  outlook: ['outlook-declined', guest],
  apple: ['apple-tentative', appleGuest],
} as const
const calendars = Object.fromEntries(
  Object.entries(clients).map(([client, [fixture]]) => [
    client,
    readFileSync(
      new URL(`../../mail/src/fixtures/itip-reply/${fixture}.ics`, import.meta.url),
      'utf8',
    ),
  ]),
) as Record<Client, string>

function invitationRoute(organizationId: string, bookingRootId = randomUUID()): Recipient {
  const scope = { bookingRootId, organizationId }
  const secret = 'synthetic-reply-test-secret'
  const { protectedOrganizer } = stageCalendarReplyOrganizer(
    { secret, domain, localPart: 'rsvp' },
    scope,
  )
  const { address: alias } = openCalendarReplyOrganizer(secret, scope, protectedOrganizer)
  return { bookingRootId, organizationId, alias }
}

function rootFields({ bookingRootId, alias }: Recipient) {
  const token = alias.slice('rsvp+'.length, alias.indexOf('@'))
  return {
    id: bookingRootId,
    ical_organizer_name: 'Reply organizer',
    ical_organizer_email: alias,
    ...calendarReplyEligibilityAtCreation(digest(token)),
  }
}

function calendar(root: Recipient, client: Client = 'gmail', sequence = 0) {
  let ics = calendars[client]
    .replace(/^UID:.*$/m, `UID:${root.bookingRootId}@hourmere`)
    .replace('rsvp%2Bfixture%40example.com', encodeURIComponent(root.alias))
    .replace('rsvp+fixture@example.com', root.alias)
    .replace(/^SEQUENCE:\d+\n/m, '')
  if (sequence > 0) ics = ics.replace('END:VEVENT', `SEQUENCE:${sequence}\nEND:VEVENT`)
  return ics.replaceAll('\n', '\r\n')
}

function quotedPrintable(ics: string) {
  return Buffer.from(ics).reduce((encoded, byte) => {
    if (byte === 61 || byte > 126) return `${encoded}=${byte.toString(16).toUpperCase()}`
    return encoded + String.fromCharCode(byte)
  }, '')
}

function message(part: string, from = booker, extraHeaders: string[] = [pass]) {
  return Buffer.from(wire(...extraHeaders, `From: <${from}>`, 'MIME-Version: 1.0', part))
}

function sentReply(root: Recipient, client: Client = 'gmail', sequence = 0) {
  const body = calendar(root, client, sequence)
  const part = {
    gmail: () => gmailReplyPart(body),
    outlook: () => outlookReplyPart(body),
    apple: () => appleReplyPart(quotedPrintable(body)),
  }[client]()
  const [, sender] = clients[client]
  return message(part, sender.replace('example.net', 'EXAMPLE.NET'))
}

describe.skipIf(!serverUrl)('calendar reply matching', () => {
  let database: TestDatabase
  let db: Db
  let organizationId: string

  beforeAll(async () => {
    database = await createTestDatabase(serverUrl as string, undefined, {
      tag: 'rsvp_match',
    })
    db = createDb(database.pool)
    organizationId = await organization()
  })

  afterAll(async () => {
    await database?.drop()
  })

  async function organization() {
    return insertRecord(database.pool, 'auth.organization', {
      name: 'Calendar reply fixtures',
      slug: randomUUID(),
      createdAt: issuedAt,
    })
  }

  async function join(bookingId: string, email: string, isBooker = false) {
    const { id } = await db
      .insertInto('booking_attendees')
      .values({
        booking_id: bookingId,
        name: 'Calendar reply fixture',
        email,
        time_zone: 'UTC',
        is_booker: isBooker,
      })
      .returning('id')
      .executeTakeFirstOrThrow()
    return id
  }

  async function issue(
    root: Recipient,
    bookingId: string,
    attendeeId: string,
    address: string,
    options: { sequence?: number; accepted?: boolean; organizer?: string } = {},
  ) {
    const { sequence = 0, accepted = true, organizer = root.alias } = options
    await db
      .insertInto('booking_notifications')
      .values({
        booking_id: bookingId,
        kind: sequence === 0 ? 'confirmed' : 'rescheduled',
        recipient: `attendee:${attendeeId}`,
        calendar_reply_organization_id: root.organizationId,
        calendar_reply_booking_root_id: root.bookingRootId,
        calendar_reply_attendee_id: attendeeId,
        calendar_reply_organizer_digest: digest(organizer),
        calendar_reply_sequence: sequence,
        calendar_reply_address: address,
        calendar_reply_issued_at: issuedAt,
        calendar_reply_smtp_accepted_at: accepted ? issuedAt : null,
      })
      .execute()
  }

  async function fixture(
    options: { organization?: string; imported?: boolean; withoutOrganizer?: boolean } = {},
  ) {
    const root = invitationRoute(options.organization ?? organizationId)
    const bookingId = root.bookingRootId
    await db
      .insertInto('bookings')
      .values({
        ...rootFields(root),
        ...(options.withoutOrganizer && {
          ical_organizer_name: null,
          ical_organizer_email: null,
        }),
        organization_id: root.organizationId,
        title: 'Calendar reply fixture',
        source: options.imported ? 'import' : 'web',
        import_questions: options.imported ? '[]' : null,
        start_at: startAt,
        end_at: endAt,
      })
      .execute()
    const attendeeId = await join(bookingId, booker, true)
    return { ...root, bookingId, attendeeId }
  }

  function deliver(
    root: Recipient,
    raw = sentReply(root),
    overrides: { envelopeRecipient?: string; receivedAt?: Date } = {},
    captureTransition?: CaptureCalendarReplyTransition,
  ) {
    return processCalendarReply(
      db,
      { raw, envelopeRecipient: root.alias, trustedAuthservId, receivedAt, ...overrides },
      { domain },
      captureTransition,
    )
  }

  it('captures the matched guest decline in the RSVP write transaction', async () => {
    const root = await fixture()
    const attendeeId = await join(root.bookingId, guest)
    const raw = sentReply(root, 'outlook')
    const capture = vi.fn<CaptureCalendarReplyTransition>(async (trx, transition) => {
      expect(trx.isTransaction).toBe(true)
      expect(transition).toMatchObject({
        attendeeId,
        bookingId: root.bookingId,
        bookingRootId: root.bookingRootId,
        organizationId: root.organizationId,
        partstat: 'DECLINED',
        previousPartstat: null,
        sequence: 0,
      })
      expect(await readCalendarReplyState(trx, root)).toMatchObject([
        { attendee_id: attendeeId, partstat: 'DECLINED' },
      ])
    })

    expect(await deliver(root, raw, {}, capture)).toBe('unissued')
    expect(capture).not.toHaveBeenCalled()
    await issue(root, root.bookingId, attendeeId, guest)
    expect(await deliver(root, raw, {}, capture)).toBe('changed')
    expect(await deliver(root, raw, {}, capture)).toBe('duplicate')
    expect(capture).toHaveBeenCalledTimes(1)
  })

  it('records Gmail acceptance, Outlook guest decline and Apple guest tentative on their own rows', async () => {
    const root = await fixture()
    const robin = await join(root.bookingId, guest)
    const camille = await join(root.bookingId, appleGuest)
    await issue(root, root.bookingId, root.attendeeId, 'Ada+tag@EXAMPLE.NET')
    await issue(root, root.bookingId, robin, guest)
    await issue(root, root.bookingId, camille, appleGuest)

    expect(
      await deliver(root, sentReply({ ...root, alias: root.alias.toUpperCase() }), {
        envelopeRecipient: root.alias.replace(domain, domain.toUpperCase()),
      }),
    ).toBe('changed')
    expect(await deliver(root, sentReply(root, 'outlook'))).toBe('changed')
    expect(await deliver(root, sentReply(root, 'apple'))).toBe('changed')

    const rows = await readCalendarReplyState(db, root)
    expect(rows).toHaveLength(3)
    expect(rows).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ attendee_id: root.attendeeId, partstat: 'ACCEPTED' }),
        expect.objectContaining({ attendee_id: robin, partstat: 'DECLINED' }),
        expect.objectContaining({ attendee_id: camille, partstat: 'TENTATIVE' }),
      ]),
    )
    expect(rows.every((row) => row.sequence === 0 && +row.received_at === +receivedAt)).toBe(true)
    const booking = await db
      .selectFrom('bookings')
      .select('status')
      .where('id', '=', root.bookingId)
      .executeTakeFirstOrThrow()
    expect(booking.status).toBe('confirmed')
  })

  it('validates the signed token before parsing and rejects an eligible alias after revocation', async () => {
    const root = await fixture()
    await issue(root, root.bookingId, root.attendeeId, booker)
    const missingRoute = invitationRoute(root.organizationId)
    for (const envelopeRecipient of [
      `rsvp@${domain}`,
      `wrong+${root.alias.split('+')[1]}`,
      root.alias.replace(domain, 'another.example.test'),
      missingRoute.alias,
    ]) {
      expect(await deliver(root, Buffer.alloc(0), { envelopeRecipient })).toBe('ineligible')
    }
    await db
      .updateTable('bookings')
      .set({ calendar_reply_eligible: false })
      .where('id', '=', root.bookingId)
      .execute()
    expect(await deliver(root)).toBe('ineligible')
    expect(await readCalendarReplyState(db, root)).toEqual([])
  })

  it('rejects tokens outside the base32 wire format before looking up a booking', async () => {
    const root = await fixture()
    for (const token of ['a'.repeat(25), `${'a'.repeat(25)}9`, 'a'.repeat(27)]) {
      await db
        .updateTable('bookings')
        .set({ calendar_reply_token_digest: digest(token) })
        .where('id', '=', root.bookingId)
        .execute()
      expect(
        await deliver(root, Buffer.alloc(0), { envelopeRecipient: `rsvp+${token}@${domain}` }),
      ).toBe('ineligible')
    }
  })

  it.each([
    [
      'failed DMARC over a second claimed pass',
      [`${auth}; dmarc=fail header.from=example.net`, pass],
    ],
    ['an absent DMARC verdict', [`${auth}; none`]],
    ['a trusted pass without header.from', [`${auth}; dmarc=pass`]],
    ['a trusted pass for another domain', [`${auth}; dmarc=pass header.from=other.example`]],
    [
      'a forged topmost authserv-id over a second claimed pass',
      ['Authentication-Results: other.receiver.example; dmarc=pass header.from=example.net', pass],
    ],
  ])('ignores %s', async (_label, headers) => {
    const root = await fixture()
    await issue(root, root.bookingId, root.attendeeId, booker)
    expect(await deliver(root, message(gmailReplyPart(calendar(root)), booker, headers))).toBe(
      'unauthenticated',
    )
    expect(await readCalendarReplyState(db, root)).toEqual([])
  })

  it('ignores multiple From mailboxes, ordinary mail and conflicting calendar parts', async () => {
    const root = await fixture()
    await issue(root, root.bookingId, root.attendeeId, booker)
    const ics = calendar(root)
    const reply = entity([replyType], ics)
    for (const raw of [
      message(reply, booker, [pass, `From: <${guest}>`]),
      message(entity(['Content-Type: text/plain'], 'Accepted')),
      message(
        multipart('mixed', 'conflicts', [
          reply,
          entity([replyType], ics.replace('PARTSTAT=ACCEPTED', 'PARTSTAT=DECLINED')),
        ]),
      ),
    ]) {
      expect(await deliver(root, raw)).toBe('invalid_mime')
    }
    expect(await readCalendarReplyState(db, root)).toEqual([])
  })

  it('uses the authenticated From mailbox even when the display name claims the invited address', async () => {
    const root = await fixture()
    await issue(root, root.bookingId, root.attendeeId, booker)
    const raw = Buffer.from(
      wire(
        pass,
        `From: "${booker}" <uninvited@example.net>`,
        'MIME-Version: 1.0',
        gmailReplyPart(calendar(root)),
      ),
    )
    const capture = vi.fn<CaptureCalendarReplyTransition>()
    expect(await deliver(root, raw, {}, capture)).toBe('unknown_attendee')
    expect(await readCalendarReplyState(db, root)).toEqual([])
    expect(capture).not.toHaveBeenCalled()
    expect(await deliver(root)).toBe('changed')
  })

  it('requires REPLY in both MIME and iTIP and rejects a recurring event', async () => {
    const root = await fixture()
    await issue(root, root.bookingId, root.attendeeId, booker)
    const ics = calendar(root)
    for (const mimeType of ['Content-Type: text/calendar', replyType.replace('REPLY', 'CANCEL')]) {
      expect(await deliver(root, message(entity([mimeType], ics)))).toBe('method_mismatch')
    }
    for (const invalid of [
      ics.replace('METHOD:REPLY', 'METHOD:COUNTER'),
      ics.replace('END:VEVENT', 'RECURRENCE-ID:20261215T173000Z\r\nEND:VEVENT'),
    ]) {
      expect(await deliver(root, message(entity([replyType], invalid)))).toBe('invalid_itip')
    }
    expect(await readCalendarReplyState(db, root)).toEqual([])
  })

  it('compares the UID exactly and binds the organizer to the pinned alias and issuance', async () => {
    const root = await fixture()
    const another = invitationRoute(root.organizationId)
    const ics = calendar(root)
    await issue(root, root.bookingId, root.attendeeId, booker, { organizer: another.alias })
    expect(
      await deliver(root, message(gmailReplyPart(ics.replace('@hourmere', '@HOURMERE')))),
    ).toBe('uid_mismatch')
    expect(
      await deliver(root, message(gmailReplyPart(calendar({ ...root, alias: another.alias })))),
    ).toBe('organizer_mismatch')
    expect(await deliver(root)).toBe('organizer_mismatch')
    expect(await readCalendarReplyState(db, root)).toEqual([])

    const unpinned = await fixture({ withoutOrganizer: true })
    await issue(unpinned, unpinned.bookingId, unpinned.attendeeId, booker)
    expect(await deliver(unpinned)).toBe('organizer_mismatch')
    expect(await readCalendarReplyState(db, unpinned)).toEqual([])
  })

  it.each([
    ['an aligned From with different local-part case', 'ada+tag@example.net', 'Ada%2Btag'],
    ['an ATTENDEE case variant with the exact issued From', 'Ada+tag@example.net', 'ada%2Btag'],
    ['an aligned From without the plus tag', 'Ada@example.net', 'Ada%2Btag'],
    ['a forwarded From', 'forwardee@example.net', 'Ada%2Btag'],
    [
      'an ATTENDEE and From case variant absent from the roster',
      'ada+tag@example.net',
      'ada%2Btag',
    ],
  ])('ignores %s', async (_label, from, attendeeLocal) => {
    const root = await fixture()
    await issue(root, root.bookingId, root.attendeeId, booker)
    const ics = calendar(root).replace('MailTo:Ada%2Btag', `MailTo:${attendeeLocal}`)
    expect(await deliver(root, message(gmailReplyPart(ics), from))).toBe('unknown_attendee')
    expect(await readCalendarReplyState(db, root)).toEqual([])
  })

  it('ignores an ambiguous attendee mailbox even when one row has matching issuance', async () => {
    const root = await fixture()
    await join(root.bookingId, 'ada+tag@EXAMPLE.NET')
    await issue(root, root.bookingId, root.attendeeId, booker)
    expect(await deliver(root)).toBe('unknown_attendee')
    expect(await readCalendarReplyState(db, root)).toEqual([])
  })

  it('requires a durable send for the exact issued guest and address', async () => {
    const root = await fixture()
    const robin = await join(root.bookingId, guest)
    const camille = await join(root.bookingId, appleGuest)
    await issue(root, root.bookingId, root.attendeeId, booker)
    await issue(root, root.bookingId, robin, guest, { accepted: false })
    await issue(root, root.bookingId, camille, 'camille+other@example.net')
    expect(await deliver(root, sentReply(root, 'outlook'))).toBe('issuance_pending')
    expect(await deliver(root, sentReply(root, 'apple'))).toBe('unissued')
    const ics = calendar(root).replace('MailTo:Ada%2Btag', 'MailTo:unissued')
    await join(root.bookingId, 'unissued@example.net')
    expect(await deliver(root, message(gmailReplyPart(ics), 'unissued@example.net'))).toBe(
      'unissued',
    )
    const future = ics.replace('END:VEVENT', 'SEQUENCE:1\r\nEND:VEVENT')
    expect(await deliver(root, message(gmailReplyPart(future), 'unissued@example.net'))).toBe(
      'unissued',
    )
    expect(await readCalendarReplyState(db, root)).toEqual([])
  })

  it('keeps per-RCPT copies isolated even when visible recipients point to the other tenant', async () => {
    const target = await fixture()
    const other = await fixture({ organization: await organization() })
    await issue(target, target.bookingId, target.attendeeId, booker)
    await issue(other, other.bookingId, other.attendeeId, booker)
    const raw = message(gmailReplyPart(calendar(target)), booker, [
      pass,
      `To: <${other.alias}>`,
      `Cc: <${target.alias}>`,
    ])

    const forgedUid = calendar(other).replace(other.bookingRootId, target.bookingRootId)
    expect(await deliver(other, message(gmailReplyPart(forgedUid)))).toBe('uid_mismatch')
    expect(await deliver(other, raw)).toBe('uid_mismatch')
    expect(await deliver(target, raw)).toBe('changed')
    expect(await deliver(other, raw)).toBe('uid_mismatch')
    expect(await readCalendarReplyState(db, other)).toEqual([])
    expect(await readCalendarReplyState(db, target)).toMatchObject([
      { attendee_id: target.attendeeId, partstat: 'ACCEPTED' },
    ])
  })

  it('excludes imported roots, group seats and cancelled leaves with otherwise valid issuance', async () => {
    const imported = await fixture({ imported: true })
    await issue(imported, imported.bookingId, imported.attendeeId, booker)
    expect(await deliver(imported)).toBe('ineligible')
    expect(await readCalendarReplyState(db, imported)).toEqual([])

    const group = await groupFixture(database.pool)
    const root = invitationRoute(group.organization)
    await transaction(database.pool, async (client) => {
      const slot = await insertSlot(client, group)
      await client.query('INSERT INTO booking_hosts(group_slot_id,user_id) VALUES ($1,$2)', [
        slot,
        group.host,
      ])
      await insertSeat(client, group, slot, booker, rootFields(root))
    })
    const { id: groupAttendee } = await db
      .selectFrom('booking_attendees')
      .select('id')
      .where('booking_id', '=', root.bookingRootId)
      .executeTakeFirstOrThrow()
    await issue(root, root.bookingRootId, groupAttendee, booker)
    expect(await deliver(root)).toBe('ineligible')
    expect(await readCalendarReplyState(db, { ...root, bookingId: root.bookingRootId })).toEqual([])

    const cancelled = await fixture()
    await issue(cancelled, cancelled.bookingId, cancelled.attendeeId, booker)
    await db
      .updateTable('bookings')
      .set({ status: 'cancelled', cancelled_at: receivedAt })
      .where('id', '=', cancelled.bookingId)
      .execute()
    expect(await deliver(cancelled)).toBe('inactive_revision')
    expect(await readCalendarReplyState(db, cancelled)).toEqual([])
  })

  it('only matches an individually moved series member to the current issued successor', async () => {
    const root = invitationRoute(organizationId)
    const occurrenceId = randomUUID()
    await transaction(database.pool, async (client) => {
      const seriesId = await insertRecord(client, 'booking_series', {
        organization_id: organizationId,
        original_event_type_id: randomUUID(),
        rule_pattern: 'weekly',
        time_zone: 'UTC',
        first_local_start: '2026-12-15 17:30:00',
        requested_count: 2,
        duration_minutes: 30,
        notification_snapshot: {},
        host_policy_snapshot: {},
      })
      const siblings = [root, invitationRoute(organizationId)]
      for (const [index, member] of siblings.entries()) {
        const ordinal = index + 1
        const start = new Date(startAt.getTime() + index * 7 * 24 * 60 * 60 * 1000)
        const end = new Date(start.getTime() + 30 * 60 * 1000)
        const memberOccurrence = await insertRecord(client, 'booking_series_occurrences', {
          id: index === 0 ? occurrenceId : randomUUID(),
          organization_id: organizationId,
          series_id: seriesId,
          ordinal,
          original_local_start: start.toISOString().slice(0, 19),
          start_at: start,
          end_at: end,
          root_booking_id: member.bookingRootId,
        })
        await insertRecord(client, 'bookings', {
          ...rootFields(member),
          organization_id: organizationId,
          title: 'Series occurrence',
          source: 'web',
          start_at: start,
          end_at: end,
          series_occurrence_id: memberOccurrence,
        })
      }
    })

    const original = { ...root, bookingId: root.bookingRootId }
    await issue(root, original.bookingId, await join(original.bookingId, booker, true), booker)
    expect(await deliver(root)).toBe('ineligible')

    const bookingId = await db.transaction().execute(async (trx) => {
      await trx
        .updateTable('bookings')
        .set({ status: 'cancelled', cancelled_at: receivedAt })
        .where('id', '=', original.bookingId)
        .execute()
      const { id } = await trx
        .insertInto('bookings')
        .values({
          organization_id: organizationId,
          title: 'Moved series member',
          source: 'web',
          start_at: startAt,
          end_at: endAt,
          rescheduled_from_id: original.bookingId,
          series_occurrence_id: occurrenceId,
        })
        .returning('id')
        .executeTakeFirstOrThrow()
      return id
    })

    const attendeeId = await join(bookingId, appleGuest, true)
    const current = { ...root, bookingId }
    expect(await deliver(root, sentReply(root, 'apple', 1))).toBe('unissued')
    await issue(root, bookingId, attendeeId, appleGuest, { sequence: 1 })
    expect(await deliver(root, sentReply(root, 'apple'))).toBe('stale')
    expect(await deliver(root, sentReply(root, 'apple', 2))).toBe('future_sequence')
    expect(await deliver(root, sentReply(root, 'apple', 1))).toBe('changed')
    expect(await readCalendarReplyState(db, original)).toEqual([])
    expect(await readCalendarReplyState(db, current)).toMatchObject([
      { attendee_id: attendeeId, booking_root_id: root.bookingRootId, sequence: 1 },
    ])
  })

  it('uses the trusted receipt time and the stored ordering watermark', async () => {
    const root = await fixture()
    await issue(root, root.bookingId, root.attendeeId, booker)
    const ics = calendar(root)
    const stamped = (stamp: string, status = 'ACCEPTED') =>
      message(
        gmailReplyPart(
          ics.replace('20261211T173234Z', stamp).replace('PARTSTAT=ACCEPTED', `PARTSTAT=${status}`),
        ),
      )

    expect(await deliver(root, stamped('20261211T172459Z'))).toBe('outside_window')
    expect(await deliver(root, stamped('20261211T173801Z'))).toBe('outside_window')
    expect(
      await deliver(root, sentReply(root), { receivedAt: new Date('2026-12-16T18:00:01Z') }),
    ).toBe('outside_window')
    expect(await deliver(root)).toBe('changed')
    expect(await deliver(root)).toBe('duplicate')
    expect(await deliver(root, stamped('20261211T173234Z', 'DECLINED'))).toBe('conflict')
    expect(await deliver(root, stamped('20261211T173235Z'))).toBe('advanced')
    expect(await deliver(root, stamped('20261211T173234Z', 'DECLINED'))).toBe('stale')
    expect(await readCalendarReplyState(db, root)).toMatchObject([
      { partstat: 'ACCEPTED', dtstamp: new Date('2026-12-11T17:32:35Z'), received_at: receivedAt },
    ])
  })
})
