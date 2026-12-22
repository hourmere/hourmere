import { copyFile } from 'node:fs/promises'
import { join } from 'node:path'
import type pg from 'pg'
import { describe, expect, it } from 'vitest'
import {
  createDb,
  findMailSuppression,
  listMailSuppressions,
  type MailFeedbackEvent,
  mailFeedbackRecipientHash,
  recordMailFeedback,
  removeMailSuppression,
} from './index.ts'
import { migrationsDir, runMigrations } from './migrate.ts'
import { createSeries, createTenant } from './recurring-series-protections.ts'
import { checkConstraintCoverage } from './testing/constraint-coverage.ts'
import {
  MIGRATION_COVERAGE_TIMEOUT,
  MIGRATION_REPLAY_TIMEOUT,
  useMigrationReplay,
} from './testing/migration-replay.ts'
import { createTestDatabase, type TestDatabase } from './testing.ts'
import { snapshotSchema } from './upgrade-schema-snapshot.ts'

const serverUrl = process.env.DATABASE_URL
const migration = '0211_mail_feedback.sql'
const stamp = '2030-05-12T09:00:00.123456Z'
const mailbox = 'guest@example.test'
const secret = 'synthetic-mail-feedback-hash-secret'

async function seedDeliveryHistory(pool: pg.Pool) {
  const tenant = await createTenant(pool)
  const { series, first } = await createSeries(pool, tenant)
  await expect(
    pool.query(
      `WITH owner AS (
        INSERT INTO auth."user" (name, email, "emailVerified")
        VALUES ('Owner', 'owner@example.test', true) RETURNING id
      ), booking_receipt AS (
        INSERT INTO booking_notifications (booking_id, kind, recipient, outcome, suppression_reason)
        SELECT $1, 'confirmed', 'host:' || owner.id, 'suppressed', 'recipient_hourly_limit'
        FROM owner RETURNING booking_id
      ), series_receipt AS (
        INSERT INTO booking_series_notifications (organization_id, series_id, row_type, kind,
          sequence, recipient_role, recipient_id, outcome, suppression_reason)
        SELECT $2, $3, 'receipt', 'confirmation', 1, 'host', owner.id,
          'suppressed', 'instance_hourly_limit' FROM owner RETURNING id
      ), invitation AS (
        INSERT INTO auth.invitation ("organizationId", "inviterId", email, role, status, "expiresAt")
        SELECT $2, owner.id, 'guest@example.test', 'member', 'pending', now() + interval '2 days'
        FROM owner RETURNING id
      )
      INSERT INTO invitation_deliveries (invitation_id, state, last_error_code)
      SELECT id, 'skipped', 'mail_rate_limited' FROM invitation`,
      [first.root, tenant.organization, series],
    ),
  ).resolves.toMatchObject({ rowCount: 1 })
}

const historyTables = {
  'auth.invitation': 1,
  bookings: 2,
  booking_notifications: 1,
  booking_series: 1,
  booking_series_occurrences: 2,
  booking_series_notifications: 1,
  invitation_deliveries: 1,
}

async function deliveryHistory(pool: pg.Pool) {
  return Promise.all(
    Object.entries(historyTables).map(async ([table, count]) => {
      const { rows } = await pool.query(
        `SELECT to_jsonb(t)::text AS row, xmin::text, ctid::text FROM ${table} t ORDER BY 1`,
      )
      expect(rows).toHaveLength(count)
      return rows
    }),
  )
}

function insert(pool: pg.Pool, table: string, values: Record<string, unknown>) {
  const columns = Object.keys(values)
  const placeholders = columns.map((_, index) => `$${index + 1}`)
  return pool.query(
    `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${placeholders.join(', ')}) RETURNING *`,
    Object.values(values),
  )
}

async function assertProtections(pool: pg.Pool) {
  const request = () => insert(pool, 'mail_feedback_requests', { provider_request_id: 'request' })
  const event = (providerEventId: string, fields: Record<string, unknown> = {}) =>
    insert(pool, 'mail_feedback_events', {
      provider_event_id: providerEventId,
      event_type: 'soft_bounce',
      recipient_hash: mailFeedbackRecipientHash(mailbox, secret),
      occurred_at: stamp,
      reason: 'relaying-issues',
      ...fields,
    })
  const suppression = (fields: Record<string, unknown> = {}) =>
    insert(pool, 'mail_suppressions', {
      recipient: mailbox,
      reason: 'mail_soft_bounce',
      suppressed_at: stamp,
      ...fields,
    })

  await expect(request()).resolves.toMatchObject({ rowCount: 1 })
  await expect(request()).rejects.toMatchObject({
    code: '23505',
    constraint: 'mail_feedback_requests_pkey',
  })
  await expect(event('first')).resolves.toMatchObject({ rows: [{ cleared: false }] })
  await expect(event('first')).rejects.toMatchObject({
    code: '23505',
    constraint: 'mail_feedback_events_pkey',
  })

  const invalidEvents = {
    event_type: 'delivered',
    occurred_at: 'infinity',
    reason: 'The address appeared in the SMTP response.',
    recipient_hash: Buffer.from(mailbox),
  }
  for (const [column, value] of Object.entries(invalidEvents)) {
    await expect(event(`invalid-${column}`, { [column]: value })).rejects.toMatchObject({
      code: '23514',
      constraint: `mail_feedback_events_${column}_check`,
    })
  }
  for (const column of ['event_type', 'occurred_at', 'recipient_hash', 'cleared']) {
    await expect(event(`null-${column}`, { [column]: null })).rejects.toMatchObject({
      code: '23502',
      column,
    })
  }
  await expect(
    pool.query(
      `SELECT to_regclass('public.mail_feedback_events_soft_bounce_window')::text AS name`,
    ),
  ).resolves.toMatchObject({ rows: [{ name: 'mail_feedback_events_soft_bounce_window' }] })

  const { rows } = await suppression()
  expect(rows).toEqual([expect.objectContaining({ id: expect.any(String) })])
  await expect(
    suppression({ id: rows[0].id, recipient: 'another@example.test' }),
  ).rejects.toMatchObject({
    code: '23505',
    constraint: 'mail_suppressions_pkey',
  })
  await expect(suppression()).rejects.toMatchObject({
    code: '23505',
    constraint: 'mail_suppressions_recipient_key',
  })
  const invalidSuppressions = {
    reason: 'recipient_hourly_limit',
    suppressed_at: 'infinity',
    recipient: ' Another@Example.Test ',
  }
  for (const [column, value] of Object.entries(invalidSuppressions)) {
    await expect(
      suppression({ recipient: 'another@example.test', [column]: value }),
    ).rejects.toMatchObject({ code: '23514', constraint: `mail_suppressions_${column}_check` })
  }
  for (const column of Object.keys(invalidSuppressions)) {
    await expect(
      suppression({ recipient: 'another@example.test', [column]: null }),
    ).rejects.toMatchObject({ code: '23502', column })
  }

  await seedDeliveryHistory(pool)
  const constraints = [
    [
      'booking_notifications',
      'suppression_reason',
      'booking_notifications_suppression_check',
      'mail_hard_bounce',
    ],
    [
      'booking_series_notifications',
      'suppression_reason',
      'booking_series_notifications_suppression_reason_check',
      'mail_complaint',
    ],
    [
      'invitation_deliveries',
      'last_error_code',
      'invitation_deliveries_error_code',
      'mail_suppressed',
    ],
  ] as const
  for (const [table, column, constraint, allowed] of constraints) {
    const update = (reason: string) => pool.query(`UPDATE ${table} SET ${column} = $1`, [reason])
    await expect(update(allowed)).resolves.toMatchObject({ rowCount: 1 })
    await expect(update('unexpected_delivery_reason')).rejects.toMatchObject({
      code: '23514',
      constraint,
    })
  }
}

describe.skipIf(!serverUrl)('transactional mail feedback persistence', () => {
  const replay = useMigrationReplay(serverUrl as string, migration)

  it(
    'preserves prior delivery outcomes and matches a fresh install and no-op rerun',
    async () => {
      const upgraded = await replay.predecessor.clone(undefined, { migrate: false })
      let fresh: TestDatabase | undefined
      try {
        await seedDeliveryHistory(upgraded.pool)
        const before = await deliveryHistory(upgraded.pool)
        await copyFile(join(migrationsDir, migration), join(replay.directory, migration))
        expect(await runMigrations(upgraded.pool, replay.directory)).toEqual([migration])
        expect(await deliveryHistory(upgraded.pool)).toEqual(before)

        fresh = await createTestDatabase(serverUrl as string, undefined, { migrate: false })
        expect((await runMigrations(fresh.pool, replay.directory)).at(-1)).toBe(migration)
        expect(await snapshotSchema(fresh.pool)).toEqual(await snapshotSchema(upgraded.pool))
        expect(await runMigrations(fresh.pool, replay.directory)).toEqual([])
        expect(await runMigrations(upgraded.pool, replay.directory)).toEqual([])
        expect(await deliveryHistory(upgraded.pool)).toEqual(before)
      } finally {
        await Promise.all([upgraded.drop(), fresh?.drop()])
      }
    },
    MIGRATION_REPLAY_TIMEOUT,
  )

  it(
    'fails an assertion when any new or changed catalog object is dropped',
    async () => {
      // The Cloud evidence link added later references the event primary key.
      // Drop each feedback object at its own migration, with that FK tested separately.
      await copyFile(join(migrationsDir, migration), join(replay.directory, migration))
      const report = await checkConstraintCoverage({
        migrationsDirectory: replay.directory,
        serverUrl: serverUrl as string,
        migration,
        predecessorTemplate: replay.predecessor,
        assertions: assertProtections,
      })
      expect(report.problems).toEqual([])
    },
    MIGRATION_COVERAGE_TIMEOUT,
  )

  it(
    'counts distinct recent soft bounces across concurrent deliveries and resets on removal',
    async () => {
      const database = await createTestDatabase(serverUrl as string)
      try {
        const db = createDb(database.pool)
        const receivedAt = new Date(stamp)
        const soft = (providerEventId: string, occurredAt = receivedAt): MailFeedbackEvent => ({
          providerEventId,
          type: 'soft_bounce',
          recipient: mailbox,
          occurredAt,
          reason: 'relaying-issues',
        })
        const deliver = (requestId: string, ...events: MailFeedbackEvent[]) =>
          recordMailFeedback(db, { requestId, events, receivedAt, secret })

        await expect(deliver('old', soft('old', new Date('2030-05-04T00:00Z')))).resolves.toBe(true)
        await expect(deliver('first', soft('first'))).resolves.toBe(true)
        await expect(deliver('first', soft('would-be-new'))).resolves.toBe(false)
        await expect(deliver('new-request-id', soft('first'))).resolves.toBe(false)
        await expect(findMailSuppression(db, mailbox)).resolves.toBeUndefined()
        await expect(
          Promise.all([
            deliver('second', { ...soft('second'), recipient: ' Guest@Example.Test ' }),
            deliver('third', soft('third')),
          ]),
        ).resolves.toEqual([true, true])
        await expect(findMailSuppression(db, ' Guest@Example.Test ')).resolves.toBe(
          'mail_soft_bounce',
        )
        expect(
          (
            await database.pool.query(
              'SELECT provider_event_id, recipient_hash FROM mail_feedback_events ORDER BY 1',
            )
          ).rows,
        ).toEqual(
          ['first', 'old', 'second', 'third'].map((provider_event_id) => ({
            provider_event_id,
            recipient_hash: mailFeedbackRecipientHash(mailbox, secret),
          })),
        )

        const [suppressed] = await listMailSuppressions(db, { limit: 1 })
        expect(suppressed).toMatchObject({ recipient: mailbox, suppressedAt: receivedAt })
        if (!suppressed) throw new Error('Expected a suppression row')
        await expect(removeMailSuppression(db, suppressed.id, secret)).resolves.toBe(true)
        await expect(removeMailSuppression(db, suppressed.id, secret)).resolves.toBe(false)
        await expect(deliver('fourth', soft('fourth'), soft('second'))).resolves.toBe(true)
        await expect(findMailSuppression(db, mailbox)).resolves.toBeUndefined()

        await expect(deliver('hard', { ...soft('hard'), type: 'hard_bounce' })).resolves.toBe(true)
        await expect(findMailSuppression(db, mailbox)).resolves.toBe('mail_hard_bounce')
        await expect(
          deliver('complaint', { ...soft('complaint'), type: 'complaint' }),
        ).resolves.toBe(true)
        await expect(
          deliver('other-hard', { ...soft('other-hard'), type: 'hard_bounce' }),
        ).resolves.toBe(true)
        await expect(findMailSuppression(db, mailbox)).resolves.toBe('mail_complaint')
        await expect(removeMailSuppression(db, suppressed.id, secret)).resolves.toBe(false)
      } finally {
        await database.drop()
      }
    },
    MIGRATION_REPLAY_TIMEOUT,
  )
  it(
    'counts newer callbacks that acquire the recipient lock before an earlier arrival',
    async () => {
      const database = await createTestDatabase(serverUrl as string)
      try {
        const db = createDb(database.pool)
        const earlyReceipt = new Date('2030-05-12T09:00:00Z')
        const lateReceipt = new Date('2030-05-12T09:00:05Z')
        const event = (providerEventId: string, occurredAt: Date): MailFeedbackEvent => ({
          providerEventId,
          recipient: mailbox,
          type: 'soft_bounce',
          occurredAt,
          reason: 'relaying-issues',
        })
        await recordMailFeedback(db, {
          requestId: 'processed-first',
          receivedAt: lateReceipt,
          secret,
          events: [event('second', lateReceipt), event('third', lateReceipt)],
        })
        await expect(findMailSuppression(db, mailbox)).resolves.toBeUndefined()
        await recordMailFeedback(db, {
          requestId: 'arrived-first',
          receivedAt: earlyReceipt,
          secret,
          events: [event('first', earlyReceipt)],
          now: () => lateReceipt.getTime(),
        })
        await expect(findMailSuppression(db, mailbox)).resolves.toBe('mail_soft_bounce')
      } finally {
        await database.drop()
      }
    },
    MIGRATION_REPLAY_TIMEOUT,
  )
})
