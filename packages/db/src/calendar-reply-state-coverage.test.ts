import { randomUUID } from 'node:crypto'
import { copyFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type pg from 'pg'
import { describe, expect, it } from 'vitest'
import { migrationsDir, runMigrations } from './migrate.ts'
import { insertRow } from './routing-storage-fixtures.ts'
import { checkConstraintCoverage } from './testing/constraint-coverage.ts'
import {
  MIGRATION_COVERAGE_TIMEOUT,
  MIGRATION_REPLAY_TIMEOUT,
  useMigrationReplay,
} from './testing/migration-replay.ts'
import { createTestDatabase, type TestDatabase } from './testing.ts'
import { snapshotSchema } from './upgrade-schema-snapshot.ts'

const serverUrl = process.env.DATABASE_URL
const migration = '0213_calendar_reply_state.sql'
const issuedAt = '2030-01-01T10:00:00Z'
const receivedAt = '2030-01-01T10:05:00Z'
const expiresAt = '2030-01-02T10:05:00Z'
const digest = 'a'.repeat(64)
const otherDigest = 'b'.repeat(64)
const address = 'Guest@example.test'

async function fixture(pool: pg.Pool) {
  async function organization(name: string) {
    const { rows } = await pool.query<{ id: string }>(
      'INSERT INTO auth.organization (name, slug, "createdAt") VALUES ($1, $2, now()) RETURNING id',
      [name, randomUUID()],
    )
    return rows[0]?.id as string
  }
  const team = await organization('Reply fixture team')
  const otherTeam = await organization('Other fixture team')
  const booking = {
    start_at: '2030-01-12T09:00:00Z',
    end_at: '2030-01-12T09:30:00Z',
    title: 'Reply migration fixture',
    source: 'web',
  }
  const root = await insertRow(pool, 'bookings', {
    ...booking,
    organization_id: team,
    status: 'cancelled',
    cancelled_at: issuedAt,
    ical_organizer_name: 'Calendar Organizer',
    ical_organizer_email: 'calendar@example.test',
  })
  const leaf = await insertRow(pool, 'bookings', {
    ...booking,
    organization_id: team,
    rescheduled_from_id: root,
  })
  const otherRoot = await insertRow(pool, 'bookings', {
    ...booking,
    organization_id: otherTeam,
  })
  const guest = { name: 'Synthetic guest', email: address, time_zone: 'UTC' }
  const attendee = await insertRow(pool, 'booking_attendees', {
    ...guest,
    booking_id: leaf,
    is_booker: true,
    no_show_marked_by: randomUUID(),
    no_show_marked_at: '2030-01-12T09:45:00Z',
  })
  const otherAttendee = await insertRow(pool, 'booking_attendees', {
    ...guest,
    booking_id: otherRoot,
  })
  return { team, otherTeam, root, leaf, otherRoot, attendee, otherAttendee }
}

function invalid(constraint: string) {
  return { code: '23514', constraint }
}

function wrongScope(constraint: string) {
  return { code: '23503', constraint }
}

async function assertProtections(pool: pg.Pool) {
  const f = await fixture(pool)
  const updateRoot = (id: string, eligible: boolean | null, tokenDigest: string | null) =>
    pool.query(
      'UPDATE bookings SET calendar_reply_eligible = $2, calendar_reply_token_digest = $3 WHERE id = $1',
      [id, eligible, tokenDigest],
    )
  const rootTokenCheck = invalid('bookings_calendar_reply_token_check')
  await expect(updateRoot(f.root, null, digest)).rejects.toMatchObject({
    code: '23502',
    column: 'calendar_reply_eligible',
  })
  await expect(updateRoot(f.root, true, null)).rejects.toMatchObject(rootTokenCheck)
  await expect(updateRoot(f.root, true, 'raw-alias')).rejects.toMatchObject(rootTokenCheck)
  await expect(updateRoot(f.leaf, true, digest)).rejects.toMatchObject(rootTokenCheck)
  await expect(updateRoot(f.root, true, digest)).resolves.toMatchObject({ rowCount: 1 })
  await expect(updateRoot(f.root, false, digest)).resolves.toMatchObject({ rowCount: 1 })
  await expect(updateRoot(f.otherRoot, true, digest)).rejects.toMatchObject({
    code: '23505',
    constraint: 'bookings_calendar_reply_token_digest',
  })

  const reply = {
    organization_id: f.team,
    booking_root_id: f.root,
    booking_id: f.leaf,
    attendee_id: f.attendee,
    partstat: 'DECLINED',
    sequence: 1,
    dtstamp: issuedAt,
    received_at: receivedAt,
  }
  const insertReply = (changes: Record<string, unknown> = {}) =>
    insertRow(pool, 'booking_attendee_replies', { ...reply, ...changes })
  for (const column of ['booking_root_id', 'partstat', 'sequence', 'dtstamp', 'received_at']) {
    await expect(insertReply({ [column]: null })).rejects.toMatchObject({ code: '23502', column })
  }
  await expect(insertReply({ partstat: 'NEEDS-ACTION' })).rejects.toMatchObject(
    invalid('booking_attendee_replies_partstat_check'),
  )
  await expect(insertReply({ sequence: -1 })).rejects.toMatchObject(
    invalid('booking_attendee_replies_sequence_check'),
  )
  await expect(insertReply({ dtstamp: 'infinity' })).rejects.toMatchObject(
    invalid('booking_attendee_replies_dtstamp_check'),
  )
  await expect(insertReply({ received_at: 'infinity' })).rejects.toMatchObject(
    invalid('booking_attendee_replies_received_at_check'),
  )
  await expect(insertReply({ comment: 'Discard raw iCalendar text' })).rejects.toMatchObject(
    invalid('booking_attendee_replies_comment_check'),
  )
  await expect(insertReply({ booking_root_id: f.otherRoot })).rejects.toMatchObject(
    wrongScope('booking_attendee_replies_root_fkey'),
  )
  await expect(
    insertReply({ booking_id: f.otherRoot, attendee_id: f.otherAttendee }),
  ).rejects.toMatchObject(wrongScope('booking_attendee_replies_booking_fkey'))
  await expect(insertReply({ attendee_id: f.otherAttendee })).rejects.toMatchObject(
    wrongScope('booking_attendee_replies_attendee_fkey'),
  )
  await expect(insertReply()).resolves.toBeUndefined()
  await expect(insertReply({ partstat: 'ACCEPTED' })).rejects.toMatchObject({
    code: '23505',
    constraint: 'booking_attendee_replies_pkey',
  })

  const insertDedupe = (body: string, recipient: string, expires: string | null = expiresAt) =>
    pool.query('INSERT INTO calendar_reply_dedupe VALUES ($1, $2, $3)', [body, recipient, expires])
  await expect(insertDedupe('raw message', digest)).rejects.toMatchObject(
    invalid('calendar_reply_dedupe_body_digest_check'),
  )
  await expect(insertDedupe(digest, address)).rejects.toMatchObject(
    invalid('calendar_reply_dedupe_envelope_recipient_digest_check'),
  )
  await expect(insertDedupe(digest, digest, 'infinity')).rejects.toMatchObject(
    invalid('calendar_reply_dedupe_expires_at_check'),
  )
  await expect(insertDedupe(digest, digest, null)).rejects.toMatchObject({
    code: '23502',
    column: 'expires_at',
  })
  await expect(insertDedupe(digest, digest)).resolves.toMatchObject({ rowCount: 1 })
  await expect(insertDedupe(digest, otherDigest)).resolves.toMatchObject({ rowCount: 1 })
  await expect(insertDedupe(otherDigest, digest)).resolves.toMatchObject({ rowCount: 1 })
  await expect(insertDedupe(digest, digest, receivedAt)).rejects.toMatchObject({
    code: '23505',
    constraint: 'calendar_reply_dedupe_pkey',
  })

  const issuance = {
    calendar_reply_organization_id: f.team,
    calendar_reply_booking_root_id: f.root,
    calendar_reply_attendee_id: f.attendee,
    calendar_reply_organizer_digest: otherDigest,
    calendar_reply_sequence: 1,
    calendar_reply_address: address,
    calendar_reply_issued_at: issuedAt,
    calendar_reply_smtp_accepted_at: receivedAt,
  }
  const insertIssuance = (changes: Record<string, unknown> = {}) =>
    insertRow(pool, 'booking_notifications', {
      ...issuance,
      booking_id: f.leaf,
      kind: 'rescheduled',
      recipient: `attendee:${f.attendee}`,
      ...changes,
    })
  const snapshotCheck = invalid('booking_notifications_calendar_reply_snapshot_check')
  for (const changes of [
    { calendar_reply_organization_id: null },
    { calendar_reply_booking_root_id: null },
    { calendar_reply_attendee_id: f.otherAttendee },
    { calendar_reply_organizer_digest: 'raw-alias' },
    { calendar_reply_address: 'a'.repeat(255) },
    { calendar_reply_sequence: -1 },
    { calendar_reply_issued_at: 'infinity' },
    { calendar_reply_smtp_accepted_at: '2029-12-31T09:00:00Z' },
    { outcome: 'rejected' },
    { kind: 'cancelled' },
    { recipient: `host:${f.attendee}` },
  ]) {
    await expect(insertIssuance(changes)).rejects.toMatchObject(snapshotCheck)
  }
  await expect(
    insertIssuance({
      calendar_reply_organization_id: f.otherTeam,
      calendar_reply_booking_root_id: f.otherRoot,
    }),
  ).rejects.toMatchObject(wrongScope('booking_notifications_calendar_reply_booking_fkey'))
  await expect(
    insertIssuance({ calendar_reply_booking_root_id: f.otherRoot }),
  ).rejects.toMatchObject(wrongScope('booking_notifications_calendar_reply_root_fkey'))
  await expect(
    insertIssuance({
      calendar_reply_attendee_id: f.otherAttendee,
      recipient: `attendee:${f.otherAttendee}`,
    }),
  ).rejects.toMatchObject(wrongScope('booking_notifications_calendar_reply_attendee_fkey'))
  const manageTokenHash = Buffer.alloc(32, 8)
  await expect(
    insertIssuance({
      calendar_reply_smtp_accepted_at: null,
      manage_token_hash: manageTokenHash,
    }),
  ).resolves.toBeUndefined()
  await expect(
    pool.query(
      'UPDATE booking_notifications SET calendar_reply_smtp_accepted_at = $2 WHERE booking_id = $1',
      [f.leaf, receivedAt],
    ),
  ).resolves.toMatchObject({ rowCount: 1 })

  const indexes = [
    'booking_attendee_replies_root',
    'booking_attendee_replies_attendee',
    'booking_notifications_calendar_reply_root',
    'calendar_reply_dedupe_expires_at',
  ]
  await expect(
    pool.query('SELECT indexname FROM pg_indexes WHERE schemaname = $1 AND indexname = ANY($2)', [
      'public',
      indexes,
    ]),
  ).resolves.toMatchObject({ rowCount: indexes.length })

  await expect(
    pool.query('DELETE FROM booking_attendees WHERE id = $1', [f.attendee]),
  ).resolves.toMatchObject({ rowCount: 1 })
  await expect(pool.query('SELECT * FROM booking_attendee_replies')).resolves.toMatchObject({
    rowCount: 0,
  })
  const receiptWithoutSnapshot = (attendee: string) =>
    pool.query(
      `SELECT outcome, manage_token_hash, num_nonnulls(
        calendar_reply_organization_id, calendar_reply_booking_root_id, calendar_reply_attendee_id,
        calendar_reply_organizer_digest, calendar_reply_sequence, calendar_reply_address,
        calendar_reply_issued_at, calendar_reply_smtp_accepted_at
      ) AS snapshot_fields FROM booking_notifications WHERE booking_id = $1 AND recipient = $2`,
      [f.leaf, `attendee:${attendee}`],
    )
  await expect(receiptWithoutSnapshot(f.attendee)).resolves.toMatchObject({
    rows: [{ outcome: 'sent', manage_token_hash: manageTokenHash, snapshot_fields: 0 }],
  })
  const newAttendee = await insertRow(pool, 'booking_attendees', {
    booking_id: f.leaf,
    name: 'Synthetic replacement guest',
    email: 'replacement@example.test',
    time_zone: 'UTC',
  })
  await expect(insertReply({ attendee_id: newAttendee })).resolves.toBeUndefined()
  const newManageTokenHash = Buffer.alloc(32, 9)
  await expect(
    insertIssuance({
      calendar_reply_attendee_id: newAttendee,
      recipient: `attendee:${newAttendee}`,
      manage_token_hash: newManageTokenHash,
    }),
  ).resolves.toBeUndefined()
  await expect(pool.query('DELETE FROM bookings WHERE id = $1', [f.root])).resolves.toMatchObject({
    rowCount: 1,
  })
  await expect(pool.query('SELECT * FROM booking_attendee_replies')).resolves.toMatchObject({
    rowCount: 0,
  })
  await expect(receiptWithoutSnapshot(newAttendee)).resolves.toMatchObject({
    rows: [{ outcome: 'sent', manage_token_hash: newManageTokenHash, snapshot_fields: 0 }],
  })
  await expect(pool.query('DELETE FROM bookings WHERE id = $1', [f.leaf])).resolves.toMatchObject({
    rowCount: 1,
  })
  await expect(pool.query('SELECT * FROM booking_notifications')).resolves.toMatchObject({
    rowCount: 0,
  })
}

async function bookingData(pool: pg.Pool) {
  const { rows } = await pool.query(`
    SELECT
      (SELECT jsonb_agg(to_jsonb(b) - ARRAY['calendar_reply_eligible', 'calendar_reply_token_digest'] ORDER BY id)
        FROM bookings b) AS bookings,
      (SELECT jsonb_agg(to_jsonb(a) ORDER BY id) FROM booking_attendees a) AS attendees,
      (SELECT jsonb_agg(to_jsonb(n) - ARRAY[
        'calendar_reply_organization_id', 'calendar_reply_booking_root_id', 'calendar_reply_attendee_id',
        'calendar_reply_organizer_digest', 'calendar_reply_sequence', 'calendar_reply_address',
        'calendar_reply_issued_at', 'calendar_reply_smtp_accepted_at'
      ] ORDER BY booking_id, kind, message_key, recipient) FROM booking_notifications n) AS notifications
  `)
  return rows
}

it('adds existing-table checks and foreign keys before validating them', async () => {
  const sql = await readFile(join(migrationsDir, migration), 'utf8')
  const constraints = [
    ['bookings', 'bookings_calendar_reply_token_check'],
    ['booking_notifications', 'booking_notifications_calendar_reply_snapshot_check'],
    ['booking_notifications', 'booking_notifications_calendar_reply_booking_fkey'],
    ['booking_notifications', 'booking_notifications_calendar_reply_root_fkey'],
    ['booking_notifications', 'booking_notifications_calendar_reply_attendee_fkey'],
  ]
  for (const [table, name] of constraints) {
    const add = new RegExp(`ADD CONSTRAINT ${name}\\s+[^;]*?(?=,\\s*ADD CONSTRAINT|;)`).exec(sql)
    expect(add?.[0] ?? '', name).toMatch(/\bNOT VALID\s*$/)
    expect(sql.indexOf(`ALTER TABLE ${table} VALIDATE CONSTRAINT ${name};`), name).toBeGreaterThan(
      add?.index ?? -1,
    )
  }
})

describe.skipIf(!serverUrl)('calendar reply state migration', () => {
  const replay = useMigrationReplay(serverUrl as string, migration)

  it(
    'fails a protection assertion when any independently droppable object is removed',
    async () => {
      const report = await checkConstraintCoverage({
        serverUrl: serverUrl as string,
        migration,
        predecessorTemplate: replay.predecessor,
        assertions: assertProtections,
        concurrency: 2,
        allowList: {
          'constraint public.booking_attendees.booking_attendees_booking_id_id_key':
            'The attendee foreign keys reference this target key. The attendee primary key already enforces uniqueness.',
        },
      })
      expect(report.problems).toEqual([])
    },
    MIGRATION_COVERAGE_TIMEOUT,
  )

  it(
    'preserves bookings, no-show markers and legacy notification receipts across upgrade and rerun',
    async () => {
      const upgraded = await replay.predecessor.clone(undefined, { migrate: false })
      let fresh: TestDatabase | undefined
      try {
        const { pool } = upgraded
        const f = await fixture(pool)
        await insertRow(pool, 'booking_notifications', {
          booking_id: f.leaf,
          kind: 'rescheduled',
          recipient: `attendee:${f.attendee}`,
          created_at: issuedAt,
        })
        const before = await bookingData(pool)
        await copyFile(join(migrationsDir, migration), join(replay.directory, migration))
        expect(await runMigrations(pool, replay.directory)).toEqual([migration])
        expect(await bookingData(pool)).toEqual(before)
        await expect(
          pool.query(
            'SELECT id FROM bookings WHERE calendar_reply_eligible OR calendar_reply_token_digest IS NOT NULL',
          ),
        ).resolves.toMatchObject({ rowCount: 0 })
        await expect(
          pool.query(
            'SELECT calendar_reply_issued_at, calendar_reply_smtp_accepted_at FROM booking_notifications',
          ),
        ).resolves.toMatchObject({
          rows: [{ calendar_reply_issued_at: null, calendar_reply_smtp_accepted_at: null }],
        })
        await expect(pool.query('SELECT * FROM booking_attendee_replies')).resolves.toMatchObject({
          rowCount: 0,
        })
        await expect(pool.query('SELECT * FROM calendar_reply_dedupe')).resolves.toMatchObject({
          rowCount: 0,
        })
        fresh = await createTestDatabase(serverUrl as string, undefined, { migrate: false })
        expect((await runMigrations(fresh.pool, replay.directory)).at(-1)).toBe(migration)
        expect(await snapshotSchema(pool)).toEqual(await snapshotSchema(fresh.pool))
        const ledger = (await pool.query('SELECT * FROM schema_migrations ORDER BY name')).rows
        expect(await runMigrations(pool, replay.directory)).toEqual([])
        expect(await runMigrations(fresh.pool, replay.directory)).toEqual([])
        expect((await pool.query('SELECT * FROM schema_migrations ORDER BY name')).rows).toEqual(
          ledger,
        )
        expect(await bookingData(pool)).toEqual(before)
      } finally {
        await fresh?.drop()
        await upgraded.drop()
      }
    },
    MIGRATION_REPLAY_TIMEOUT,
  )
})
