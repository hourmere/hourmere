import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { createDb, type Database, type Db } from '@hourmere/db'
import { createTestDatabase, type TestDatabase } from '@hourmere/db/testing'
import { createJobs } from '@hourmere/jobs'
import {
  cancelManagedBooking,
  createPublicBooking,
  rescheduleManagedBooking,
} from '@hourmere/scheduling'
import {
  createFixtures,
  createTestTeam,
  createTestUser,
  testContext,
} from '@hourmere/scheduling/testing'
import { Kysely, PostgresDialect } from 'kysely'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { decryptWebhookSecret, encryptWebhookSecret, webhookSignature } from './crypto.ts'
import {
  deliverWebhook,
  WEBHOOK_DELIVERY_JOB,
  type WebhookDeps,
  webhookBookingNotifier,
  webhookCleanupJob,
  webhookDeliveryJob,
} from './delivery.ts'
import { webhookSecretGraceCleanupJob } from './secret-grace.ts'
import {
  createWebhook,
  deleteWebhook,
  endWebhookSecretGrace,
  listWebhookDeliveries,
  listWebhooks,
  rotateWebhookSecret,
  updateWebhook,
  WEBHOOK_EVENTS,
} from './service.ts'
import type { WebhookRequest } from './transport.ts'

const serverUrl = process.env.DATABASE_URL
const NOW = Temporal.Instant.from('2026-11-01T12:00:00Z')
const key = Buffer.alloc(32, 9).toString('base64')
const settings = { enabled: true, encryptionKey: key }
const signal = () => new AbortController().signal
const bookingEvents = WEBHOOK_EVENTS.filter((event) => event !== 'workflow.executed')

function expectSigningKeys(request: WebhookRequest | undefined, ...secrets: string[]) {
  if (!request) throw new Error('Expected a signed webhook request')
  const timestamp = request.headers['webhook-timestamp'] ?? ''
  const signatures = secrets.map((secret) => webhookSignature(secret, timestamp, request.body))
  expect(request.headers['webhook-signature'] === signatures.join(',')).toBe(true)
}

describe.skipIf(!serverUrl)('durable organization booking webhooks', () => {
  let testDb: TestDatabase
  let db: Db
  let jobs: ReturnType<typeof createJobs<ReturnType<typeof webhookDeliveryJob>[]>>
  beforeAll(async () => {
    testDb = await createTestDatabase(serverUrl as string)
    db = createDb(testDb.pool)
    jobs = createJobs({
      connectionString: testDb.url,
      definitions: [webhookDeliveryJob({ db, ...settings })],
      work: false,
      migrate: true,
    })
    await jobs.start()
  })
  afterAll(async () => {
    await jobs?.stop()
    await testDb?.drop()
  })
  async function fixture() {
    const user = await createTestUser(db)
    const ctx = testContext(db, user.principal, () => NOW)
    const { webhook, secret } = await createWebhook(ctx, settings, {
      url: 'https://hooks.example.com/bookings?credential=synthetic',
      events: bookingEvents,
    })
    const f = createFixtures(db)
    const bookingId = await f.booking(
      user.principal.organization.id,
      [user.id],
      '2026-11-03T09:00Z',
      '2026-11-03T09:30Z',
    )
    return { user, ctx, webhook, secret, bookingId }
  }
  it('captures each request generation once and keeps notes out of webhook payloads', async () => {
    const { bookingId, webhook } = await fixture()
    const ids = [randomUUID(), randomUUID()]
    for (const requestId of ids) {
      for (const type of ['reschedule_requested', 'reschedule_request_expired'] as const) {
        for (let replay = 0; replay < 2; replay++) {
          await db
            .transaction()
            .execute((trx) =>
              webhookBookingNotifier(jobs, settings)(trx, { type, bookingId, requestId }, NOW),
            )
        }
      }
    }
    const rows = await db
      .selectFrom('webhook_deliveries')
      .selectAll()
      .where('webhook_id', '=', webhook.id)
      .execute()
    expect(rows).toHaveLength(4)
    expect(rows.filter((row) => row.event_type === 'booking.reschedule_requested')).toHaveLength(2)
    expect(
      rows.filter((row) => row.event_type === 'booking.reschedule_request_expired'),
    ).toHaveLength(2)
    for (const row of rows) {
      const payload = JSON.parse(row.payload)
      expect(ids).toContain(payload.data.requestId)
      expect(row.request_id).toBe(payload.data.requestId)
      expect(row.workflow_run_id).toBeNull()
      expect(payload.data.status).toBe('confirmed')
      expect(payload.data).toMatchObject({ seriesId: null, seriesOrdinal: null })
      expect(payload.data).not.toHaveProperty('note')
      expect(payload.data).not.toHaveProperty('manageToken')
    }
  })

  it.each([
    ['request event type', "? 'booking.reschedule_requested'", "? 'booking.cancelled'"],
    ['request generation identity', 'request_id: receiptId', 'request_id: null'],
  ])('detects removing webhook %s with a source-copy assertion', async (_, from, to) => {
    const notify = await webhookSourceCopy(from, to)
    const { bookingId, webhook } = await fixture()
    for (let index = 0; index < 2; index++) {
      await db
        .transaction()
        .execute((trx) =>
          notify(jobs, settings)(
            trx,
            { type: 'reschedule_requested', bookingId, requestId: randomUUID() },
            NOW,
          ),
        )
    }
    const rows = await db
      .selectFrom('webhook_deliveries')
      .selectAll()
      .where('webhook_id', '=', webhook.id)
      .execute()
    expect(() => {
      expect(rows).toHaveLength(2)
      expect(rows.every((row) => row.event_type === 'booking.reschedule_requested')).toBe(true)
    }).toThrowError(expect.objectContaining({ name: 'AssertionError' }))
  })

  async function captured() {
    const data = await fixture()
    await db.transaction().execute((trx) =>
      webhookBookingNotifier(jobs, settings)(
        trx,
        {
          type: 'created',
          bookingId: data.bookingId,
          start: Temporal.Instant.from('2026-11-03T09:00Z'),
        },
        NOW,
      ),
    )
    const delivery = await db
      .selectFrom('webhook_deliveries')
      .selectAll()
      .where('webhook_id', '=', data.webhook.id)
      .executeTakeFirstOrThrow()
    return { ...data, delivery }
  }
  const deps = (transport: WebhookDeps['transport'], now = () => NOW): WebhookDeps => ({
    db,
    ...settings,
    transport,
    now,
  })
  async function waitForBlocked(query: string) {
    await expect
      .poll(
        async () =>
          (
            await testDb.pool.query<{ blocked: boolean }>(
              `SELECT EXISTS(SELECT 1 FROM pg_stat_activity
                WHERE datname=current_database() AND wait_event_type='Lock'
                  AND query ILIKE $1) AS blocked`,
              [query],
            )
          ).rows[0]?.blocked,
        { timeout: 3000 },
      )
      .toBe(true)
  }

  it('requires a fresh owner/admin membership for configuration and delivery reads', async () => {
    const { user, webhook } = await fixture()
    const member = await createTestUser(db)
    const admin = await createTestUser(db)
    const team = await createTestTeam(db, [
      { user, role: 'owner' },
      { user: member, role: 'member' },
      { user: admin, role: 'member,admin' },
    ])
    const memberCtx = testContext(db, team.as(member), () => NOW)
    for (const operation of [
      () => listWebhooks(memberCtx),
      () =>
        createWebhook(memberCtx, settings, {
          url: 'https://hooks.example.com/',
          events: ['booking.created'],
        }),
      () => updateWebhook(memberCtx, webhook.id, { isActive: false }),
      () => deleteWebhook(memberCtx, webhook.id),
      () => rotateWebhookSecret(memberCtx, settings, webhook.id),
      () => endWebhookSecretGrace(memberCtx, webhook.id),
      () => listWebhookDeliveries(memberCtx, webhook.id),
    ])
      await expect(operation()).rejects.toMatchObject({ code: 'insufficient_role' })
    expect(await listWebhooks(testContext(db, team.as(admin)))).toEqual([])
    // Personal organizations protect their owner; revoked team membership remains testable.
    await db
      .deleteFrom('auth.member')
      .where('organizationId', '=', team.id)
      .where('userId', '=', admin.id)
      .execute()
    await expect(listWebhooks(testContext(db, team.as(admin)))).rejects.toMatchObject({
      code: 'insufficient_role',
    })
  })

  it('isolates organizations, never returns stored secrets, and validates the service directly', async () => {
    const { ctx, webhook, secret } = await fixture()
    const other = testContext(db, (await createTestUser(db)).principal)
    await expect(updateWebhook(other, webhook.id, { isActive: false })).rejects.toMatchObject({
      code: 'webhook_not_found',
    })
    await expect(listWebhookDeliveries(other, webhook.id)).rejects.toMatchObject({
      code: 'webhook_not_found',
    })
    const stored = await db
      .selectFrom('webhooks')
      .select('secret_ciphertext')
      .where('id', '=', webhook.id)
      .executeTakeFirstOrThrow()
    expect(stored.secret_ciphertext.includes(Buffer.from(secret))).toBe(false)
    const list = JSON.stringify(await listWebhooks(ctx))
    expect(list.includes(secret) || list.includes('secret_ciphertext')).toBe(false)
    for (const input of [
      { url: 'https://127.0.0.1/', events: ['booking.created'] },
      { url: 'https://hooks.example.com/', events: [] },
      { url: 'https://hooks.example.com/', events: ['booking.created', 'booking.created'] },
      {
        url: 'https://hooks.example.com/',
        events: ['booking.created'],
        secret: 'chosen-by-attacker',
      },
    ])
      await expect(createWebhook(ctx, settings, input)).rejects.toMatchObject({
        code: 'invalid_webhook',
      })
    await expect(updateWebhook(ctx, webhook.id, {})).rejects.toMatchObject({
      code: 'invalid_webhook',
    })
    await expect(
      updateWebhook(ctx, webhook.id, { url: 'https://other.example.com/' }),
    ).rejects.toMatchObject({ code: 'invalid_webhook' })
    await expect(
      createWebhook(
        ctx,
        { enabled: false },
        { url: 'https://hooks.example.com/', events: ['booking.created'] },
      ),
    ).rejects.toMatchObject({ code: 'webhooks_disabled' })
  })

  it('enforces the ten-endpoint cap under concurrent creates', async () => {
    const ctx = testContext(db, (await createTestUser(db)).principal)
    const results = await Promise.allSettled(
      Array.from({ length: 12 }, () =>
        createWebhook(ctx, settings, {
          url: 'https://hooks.example.com/',
          events: ['booking.created'],
        }),
      ),
    )
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(10)
    expect(
      results
        .filter((result) => result.status === 'rejected')
        .every(
          (result) =>
            result.status === 'rejected' && result.reason.code === 'webhook_limit_reached',
        ),
    ).toBe(true)
  })

  it('commits an immutable snapshot with the published field list and an ID-only job', async () => {
    const { delivery, ctx, webhook } = await captured()
    const payload = JSON.parse(delivery.payload)
    expect(payload).toMatchObject({
      id: delivery.event_id,
      type: 'booking.created',
      data: { status: 'confirmed', source: 'api', seriesId: null, seriesOrdinal: null },
    })
    expect(Object.keys(payload).sort()).toEqual(['data', 'id', 'occurredAt', 'type'])
    const fieldList = [
      'bookingId',
      'end',
      'eventTypeId',
      'organizationId',
      'rescheduledFromId',
      'seriesId',
      'seriesOrdinal',
      'source',
      'start',
      'status',
    ]
    expect(Object.keys(payload.data).sort()).toEqual(fieldList)
    const publishedDocs = readFileSync(
      new URL('../../../apps/site/src/content/docs/docs/webhooks.md', import.meta.url),
      'utf8',
    )
    const payloadExample = publishedDocs
      .split('## Payload and signatures')[1]
      ?.match(/```json\s+([\s\S]*?)```/)?.[1]
    expect(Object.keys(JSON.parse(payloadExample ?? '{}').data ?? {}).sort()).toEqual(fieldList)
    const queued = await testDb.pool.query(
      "SELECT data FROM pgboss.job WHERE name=$1 AND data->>'deliveryId'=$2",
      [WEBHOOK_DELIVERY_JOB, delivery.id],
    )
    expect(queued.rows.map((row) => row.data)).toEqual([{ deliveryId: delivery.id }])
    const listing = await listWebhookDeliveries(ctx, webhook.id)
    expect(
      JSON.stringify(listing).includes('payload') || JSON.stringify(listing).includes('signature'),
    ).toBe(false)
    await db
      .updateTable('bookings')
      .set({ status: 'cancelled', cancelled_at: new Date() })
      .where('id', '=', delivery.booking_id)
      .execute()
    expect(
      (
        await db
          .selectFrom('webhook_deliveries')
          .select('payload')
          .where('id', '=', delivery.id)
          .executeTakeFirstOrThrow()
      ).payload,
    ).toBe(delivery.payload)
  })

  it('keeps capture and delivery bounded to the ordinary SQL and transaction paths', async () => {
    const { bookingId, ctx, webhook, secret } = await fixture()
    await db
      .updateTable('webhooks')
      .set({ events: ['booking.created', 'workflow.executed'] })
      .where('id', '=', webhook.id)
      .execute()

    const queries: string[] = []
    const compact = (statement: string) => statement.trim().replace(/\s+/g, ' ')
    const traced = new Kysely<Database>({
      dialect: new PostgresDialect({ pool: testDb.pool }),
      log(event) {
        if (event.level === 'query') queries.push(compact(event.query.sql))
      },
    })
    const capture = () =>
      traced.transaction().execute((trx) =>
        webhookBookingNotifier(jobs, settings)(
          trx,
          {
            type: 'created',
            bookingId,
            start: Temporal.Instant.from('2026-11-03T09:00Z'),
          },
          NOW,
        ),
      )
    const importProbe = compact(`
      WITH RECURSIVE connected(seed_id,booking_id) AS (
        SELECT id,id FROM bookings WHERE id = ANY($1::uuid[])
          AND EXISTS (SELECT 1 FROM bookings WHERE source = 'import')
        UNION
        SELECT c.seed_id,n.id FROM connected c
          JOIN bookings b ON b.id = c.booking_id
          JOIN LATERAL (
            SELECT id FROM bookings WHERE id = b.rescheduled_from_id
            UNION
            SELECT id FROM bookings WHERE rescheduled_from_id = b.id
          ) n ON true
      )
      SELECT DISTINCT c.seed_id AS id FROM connected c
        JOIN bookings b ON b.id = c.booking_id WHERE b.source = 'import'
    `)
    const captureQueries = [
      'begin',
      importProbe,
      compact(`
        select "b"."id", "b"."organization_id", "b"."event_type_id", "b"."start_at", "b"."end_at", "b"."status",
          "b"."source", "b"."rescheduled_from_id", "o"."series_id" as "seriesId", "o"."ordinal" as "seriesOrdinal"
          from "bookings" as "b" left join "booking_series_occurrences" as "o"
          on "o"."organization_id" = "b"."organization_id" and "o"."id" = "b"."series_occurrence_id"
          where "b"."id" = $1
      `),
      compact(`
        select "id", "destination_kind" from "webhooks"
          where ("destination_kind" = $1 or "destination_kind" = $2)
          and ("event_type_id" is null or "event_type_id" = $3)
          and "organization_id" = $4 and "is_active" = $5 and $6 = ANY(events)
          order by "id" limit $7 for share
      `),
      compact(`
        insert into "webhook_deliveries" ("webhook_id", "organization_id", "booking_id", "event_id", "event_type", "request_id", "payload", "created_at")
          values ($1, $2, $3, $4, $5, $6, $7, $8)
          on conflict ("webhook_id", "booking_id", "event_type", "request_id", "workflow_run_id") do nothing returning "id"
      `),
    ]
    await capture()
    expect(queries.splice(0)).toEqual([
      ...captureQueries,
      expect.stringMatching(/\bINSERT INTO pgboss\.job(?:_common)? \(/),
      'commit',
    ])
    await capture()
    expect(queries.splice(0)).toEqual([...captureQueries, 'commit'])

    const delivery = await db
      .selectFrom('webhook_deliveries')
      .selectAll()
      .where('booking_id', '=', bookingId)
      .executeTakeFirstOrThrow()
    expect(delivery).toMatchObject({ status: 'pending', workflow_run_id: null, request_id: null })
    const requests: WebhookRequest[] = []
    const send = () =>
      deliverWebhook(
        {
          ...deps(async (request) => {
            requests.push(request)
            return 204
          }),
          db: traced,
        },
        delivery.id,
        signal(),
      )
    const deliveryQueries = [
      'select "webhook_id", "destination_kind" from "webhook_deliveries" inner join "webhooks" on "webhooks"."id" = "webhook_deliveries"."webhook_id" where "webhook_deliveries"."id" = $1',
      'begin',
      'select * from "webhooks" where "id" = $1 for share',
      'select * from "webhook_deliveries" where "id" = $1 for update',
    ]
    await send()
    expect(queries.splice(0)).toEqual([
      ...deliveryQueries,
      importProbe,
      'select "expires_at" from "webhook_secret_graces" where "webhook_id" = $1',
      compact(`
        SELECT FROM bookings b WHERE b.id=$1 AND (
          EXISTS (SELECT FROM deletion_barriers d WHERE
            (d.scope='organization' AND d.subject_id=b.organization_id::text)
            OR (d.scope='account' AND d.subject_id=ANY(b.required_host_user_ids::text[])))
          OR EXISTS (SELECT FROM deletion_work w
            WHERE w.kind='discarded_booking' AND w.target_id=b.id::text)
        )
      `),
      'update "webhook_deliveries" set "attempts" = $1, "last_attempt_at" = $2, "http_status" = $3, "last_error" = $4, "status" = $5, "delivered_at" = $6 where "id" = $7',
      'commit',
    ])
    await send()
    expect(queries.splice(0)).toEqual([...deliveryQueries, 'commit'])

    const timestamp = String(Math.floor(NOW.epochMilliseconds / 1000))
    expect(requests).toEqual([
      expect.objectContaining({
        url: webhook.url,
        body: delivery.payload,
        headers: {
          'webhook-id': delivery.id,
          'webhook-event-id': delivery.event_id,
          'webhook-timestamp': timestamp,
          'webhook-signature': webhookSignature(secret, timestamp, delivery.payload),
        },
      }),
    ])
    const persisted = await db
      .selectFrom('webhook_deliveries')
      .selectAll()
      .where('id', '=', delivery.id)
      .executeTakeFirstOrThrow()
    const attemptAt = new Date(NOW.epochMilliseconds)
    expect(persisted).toEqual({
      ...delivery,
      status: 'delivered',
      attempts: 1,
      http_status: 204,
      last_attempt_at: attemptAt,
      delivered_at: attemptAt,
    })
    const journal = await db
      .selectFrom('audit_events')
      .select('action')
      .where('organization_id', '=', ctx.principal.organization.id)
      .execute()
    expect(journal).toEqual([{ action: 'webhook.created' }])
  })

  it('rolls capture and jobs back together and captures nothing while disabled', async () => {
    const { bookingId, webhook } = await fixture()
    const notify = webhookBookingNotifier(jobs, settings)
    let rolledBackId = ''
    await expect(
      db.transaction().execute(async (trx) => {
        await notify(trx, { type: 'cancelled', bookingId }, NOW)
        const pending = await trx
          .selectFrom('webhook_deliveries')
          .select('id')
          .where('webhook_id', '=', webhook.id)
          .executeTakeFirstOrThrow()
        rolledBackId = pending.id
        const outside = await testDb.pool.query(
          "SELECT count(*)::int AS n FROM pgboss.job WHERE name=$1 AND data->>'deliveryId'=$2",
          [WEBHOOK_DELIVERY_JOB, pending.id],
        )
        expect(outside.rows[0]?.n).toBe(0)
        throw new Error('rollback fixture')
      }),
    ).rejects.toThrow('rollback fixture')
    const orphan = await testDb.pool.query(
      "SELECT count(*)::int AS n FROM pgboss.job WHERE name=$1 AND data->>'deliveryId'=$2",
      [WEBHOOK_DELIVERY_JOB, rolledBackId],
    )
    expect(orphan.rows[0]?.n).toBe(0)
    expect(
      await db
        .selectFrom('webhook_deliveries')
        .select('id')
        .where('webhook_id', '=', webhook.id)
        .execute(),
    ).toHaveLength(0)
    await db
      .transaction()
      .execute((trx) =>
        webhookBookingNotifier(jobs, { enabled: false })(
          trx,
          { type: 'cancelled', bookingId },
          NOW,
        ),
      )
    expect(
      await db
        .selectFrom('webhook_deliveries')
        .select('id')
        .where('webhook_id', '=', webhook.id)
        .execute(),
    ).toHaveLength(0)
    await expect(notify(db, { type: 'cancelled', bookingId }, NOW)).rejects.toThrow('transaction')
  })

  it('captures real create/reschedule/cancel services once, including safe create replays', async () => {
    const { ctx, user, webhook } = await fixture()
    const f = createFixtures(db)
    const handle = `webhooks-${user.id.slice(0, 8)}`
    await db
      .insertInto('profiles')
      .values({ user_id: user.id, handle, time_zone: 'Europe/Berlin' })
      .execute()
    await f.schedule(user.id)
    await f.eventType(ctx.principal.organization.id, user.id, { slug: 'intro' })
    const pub = { db, now: () => NOW, notify: webhookBookingNotifier(jobs, settings) }
    const input = {
      handle,
      slug: 'intro',
      start: Temporal.Instant.from('2026-11-04T09:00Z'),
      invitee: { name: 'Synthetic Invitee', email: 'webhook-invitee@example.com', timeZone: 'UTC' },
      idempotencyKey: randomUUID(),
    }
    const result = await createPublicBooking(pub, input)
    expect((await createPublicBooking(pub, input)).replayed).toBe(true)
    const moved = await rescheduleManagedBooking(pub, result.manageToken as string, {
      start: Temporal.Instant.from('2026-11-05T10:00Z'),
    })
    await cancelManagedBooking(pub, moved.manageToken as string, {})
    const rows = await db
      .selectFrom('webhook_deliveries')
      .select(['event_type', 'payload'])
      .where('webhook_id', '=', webhook.id)
      .orderBy('id')
      .execute()
    expect(rows.map((row) => row.event_type)).toEqual([
      'booking.created',
      'booking.rescheduled',
      'booking.cancelled',
    ])
    expect(JSON.stringify(rows).includes(result.manageToken as string)).toBe(false)
    expect(JSON.parse(rows[1]?.payload ?? '{}').data.rescheduledFromId).toBe(result.booking.id)
    for (const row of rows)
      expect(JSON.parse(row.payload).data).toMatchObject({ seriesId: null, seriesOrdinal: null })
  })

  it('rolls an actual booking back if enqueue fails', async () => {
    const { ctx, user } = await fixture()
    const f = createFixtures(db)
    const handle = `rollback-${user.id.slice(0, 8)}`
    await db
      .insertInto('profiles')
      .values({ user_id: user.id, handle, time_zone: 'Europe/Berlin' })
      .execute()
    await f.schedule(user.id)
    await f.eventType(ctx.principal.organization.id, user.id, { slug: 'intro' })
    const notify = webhookBookingNotifier(
      {
        enqueue: async () => {
          throw new Error('queue fixture failed')
        },
      },
      settings,
    )
    await expect(
      createPublicBooking(
        { db, now: () => NOW, notify },
        {
          handle,
          slug: 'intro',
          start: Temporal.Instant.from('2026-11-04T09:00Z'),
          invitee: { name: 'Synthetic', email: 'rollback@example.com', timeZone: 'UTC' },
        },
      ),
    ).rejects.toThrow('queue fixture failed')
    expect(
      await db
        .selectFrom('bookings')
        .select('id')
        .where('organization_id', '=', ctx.principal.organization.id)
        .execute(),
    ).toHaveLength(1)
  })

  it('signs exact bytes with stable IDs, fresh timestamps, and suppresses successful duplicates', async () => {
    const { delivery, secret } = await captured()
    const requests: WebhookRequest[] = []
    const transport = async (request: WebhookRequest) => {
      requests.push(request)
      return requests.length === 1 ? 503 : 204
    }
    let now = NOW
    const d = deps(transport, () => now)
    await expect(deliverWebhook(d, delivery.id, signal())).rejects.toThrow(
      /^Webhook delivery failed$/,
    )
    now = now.add({ minutes: 1 })
    await deliverWebhook(d, delivery.id, signal())
    await deliverWebhook(d, delivery.id, signal())
    expect(requests).toHaveLength(2)
    expect(requests[0]?.body).toBe(requests[1]?.body)
    expect(requests[0]?.headers['webhook-id']).toBe(requests[1]?.headers['webhook-id'])
    expect(requests[0]?.headers['webhook-event-id']).toBe(delivery.event_id)
    expect(
      requests[0]?.headers['webhook-timestamp'] === requests[1]?.headers['webhook-timestamp'],
    ).toBe(false)
    expect(
      requests.every(
        (r) =>
          r.headers['webhook-signature'] ===
          webhookSignature(secret, r.headers['webhook-timestamp'] ?? '', r.body),
      ),
    ).toBe(true)
    const row = await db
      .selectFrom('webhook_deliveries')
      .selectAll()
      .where('id', '=', delivery.id)
      .executeTakeFirstOrThrow()
    expect(row).toMatchObject({
      status: 'delivered',
      attempts: 2,
      http_status: 204,
      last_error: null,
    })
  })

  it('serializes duplicate jobs and never sends the same successful delivery concurrently', async () => {
    const { delivery } = await captured()
    const started = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    let count = 0
    const d = deps(async () => {
      count++
      started.resolve()
      await release.promise
      return 204
    })
    const first = deliverWebhook(d, delivery.id, signal())
    await started.promise
    const second = deliverWebhook(d, delivery.id, signal())
    try {
      await waitForBlocked('%from "webhook_deliveries"%for update%')
      expect(count).toBe(1)
    } finally {
      release.resolve()
      await Promise.all([first, second])
    }
    expect(count).toBe(1)
  })

  it.each(['disable', 'rotate', 'delete', 'end grace'] as const)(
    'makes %s wait for an already-started send, then honors the new state',
    async (operation) => {
      const { delivery, ctx, webhook, secret } = await captured()
      const openGrace =
        operation === 'end grace'
          ? await rotateWebhookSecret(ctx, settings, webhook.id, { gracePeriodHours: 24 })
          : null
      const started = Promise.withResolvers<void>()
      const release = Promise.withResolvers<void>()
      let capturedRequest: WebhookRequest | undefined
      const running = deliverWebhook(
        deps(async (request) => {
          capturedRequest = request
          started.resolve()
          await release.promise
          return 503
        }),
        delivery.id,
        signal(),
      )
      const runningResult = expect(running).rejects.toThrow('Webhook delivery failed')
      await started.promise
      let finished = false
      const change = (
        operation === 'disable'
          ? updateWebhook(ctx, webhook.id, { isActive: false })
          : operation === 'delete'
            ? deleteWebhook(ctx, webhook.id)
            : operation === 'end grace'
              ? endWebhookSecretGrace(ctx, webhook.id)
              : rotateWebhookSecret(ctx, settings, webhook.id, { gracePeriodHours: 24 })
      ).then((result) => {
        finished = true
        return result
      })
      try {
        await waitForBlocked('%from "webhooks"%for update%')
        expect(finished).toBe(false)
      } finally {
        release.resolve()
        await runningResult
        await change
      }
      const changed = await change
      expectSigningKeys(capturedRequest, ...(openGrace ? [openGrace.secret, secret] : [secret]))
      let sends = 0
      await deliverWebhook(
        deps(async (request) => {
          sends++
          if (operation === 'rotate' && changed && 'secret' in changed)
            expectSigningKeys(request, changed.secret, secret)
          if (openGrace) expectSigningKeys(request, openGrace.secret)
          return 204
        }),
        delivery.id,
        signal(),
      )
      expect(sends).toBe(operation === 'rotate' || operation === 'end grace' ? 1 : 0)
    },
  )

  it('serializes concurrent rotations and keeps only the immediately previous key', async () => {
    const { delivery, ctx, webhook, secret } = await captured()
    const locked = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const first = rotateWebhookSecret(
      {
        ...ctx,
        authorizeOrganizationWrite: async () => {
          locked.resolve()
          await release.promise
        },
      },
      settings,
      webhook.id,
      { gracePeriodHours: 24 },
    )
    await Promise.race([locked.promise, first])
    const second = rotateWebhookSecret(ctx, settings, webhook.id, { gracePeriodHours: 24 })
    try {
      await waitForBlocked('%from "webhooks"%for update%')
    } finally {
      release.resolve()
      await Promise.all([first, second])
    }
    const [earlier, latest] = await Promise.all([first, second])
    expect(new Set([secret, earlier.secret, latest.secret]).size).toBe(3)

    await deliverWebhook(
      deps(async (request) => {
        expectSigningKeys(request, latest.secret, earlier.secret)
        return 204
      }),
      delivery.id,
      signal(),
    )
    const grace = await db
      .selectFrom('webhook_secret_graces')
      .select('previous_secret_ciphertext')
      .where('webhook_id', '=', webhook.id)
      .executeTakeFirstOrThrow()
    expect(
      decryptWebhookSecret(
        grace.previous_secret_ciphertext,
        key,
        webhook.id,
        webhook.organizationId,
      ) === earlier.secret,
    ).toBe(true)
  })

  it('signs only once when the current and grace secrets match', async () => {
    const { delivery, webhook, secret } = await captured()
    await db
      .insertInto('webhook_secret_graces')
      .values({
        webhook_id: webhook.id,
        previous_secret_ciphertext: encryptWebhookSecret(
          secret,
          key,
          webhook.id,
          webhook.organizationId,
        ),
        expires_at: new Date(NOW.add({ hours: 1 }).epochMilliseconds),
      })
      .execute()

    let sent: WebhookRequest | undefined
    await deliverWebhook(
      deps(async (request) => {
        sent = request
        return 204
      }),
      delivery.id,
      signal(),
    )
    expectSigningKeys(sent, secret)
  })

  it.each([
    { boundary: 'at', offsetMs: 0 },
    { boundary: '1 ms after', offsetMs: 1 },
  ])('stops dual signing and deletes the previous key $boundary expiry', async ({ offsetMs }) => {
    const { delivery, ctx, webhook, secret } = await captured()
    const rotation = await rotateWebhookSecret(ctx, settings, webhook.id, { gracePeriodHours: 1 })
    const end = NOW.add({ hours: 1 })
    expect(rotation.graceEndsAt).toBe(new Date(end.epochMilliseconds).toISOString())
    expect(Object.keys(rotation).sort()).toEqual(['graceEndsAt', 'secret'])
    const graceRows = () =>
      db
        .selectFrom('webhook_secret_graces')
        .selectAll()
        .where('webhook_id', '=', webhook.id)
        .execute()
    const [grace] = await graceRows()
    if (!grace) throw new Error('Missing webhook secret grace')
    expect(grace.previous_secret_ciphertext.includes(Buffer.from(secret))).toBe(false)
    expect(grace.expires_at.getTime()).toBe(end.epochMilliseconds)

    let now = end.subtract({ milliseconds: 1 })
    const requests: WebhookRequest[] = []
    const send = deps(
      async (request) => {
        requests.push(request)
        return requests.length === 1 ? 503 : 204
      },
      () => now,
    )
    await expect(deliverWebhook(send, delivery.id, signal())).rejects.toThrow(
      /^Webhook delivery failed$/,
    )
    expectSigningKeys(requests[0], rotation.secret, secret)
    expect(await graceRows()).toHaveLength(1)

    now = end.add({ milliseconds: offsetMs })
    await deliverWebhook(send, delivery.id, signal(), 2)
    expectSigningKeys(requests[1], rotation.secret)
    expect(requests[0]?.headers['webhook-id']).toBe(requests[1]?.headers['webhook-id'])
    expect(await graceRows()).toHaveLength(0)
    const audit = await db
      .selectFrom('audit_events')
      .select(['action', 'actor_type', 'details'])
      .where('target_id', '=', webhook.id)
      .where('action', '=', 'webhook.secret_grace_ended')
      .execute()
    expect(audit).toEqual([
      { action: 'webhook.secret_grace_ended', actor_type: 'system', details: {} },
    ])
  })

  it.each(['rotate', 'end grace'] as const)(
    'uses the committed keys when %s wins the endpoint lock while the delivery row is locked',
    async (operation) => {
      const { delivery, ctx, webhook, secret } = await captured()
      const firstRotation = await rotateWebhookSecret(ctx, settings, webhook.id, {
        gracePeriodHours: 24,
      })
      const endpointLocked = Promise.withResolvers<void>()
      const releaseEndpoint = Promise.withResolvers<void>()
      const lockedContext = {
        ...ctx,
        authorizeOrganizationWrite: async () => {
          endpointLocked.resolve()
          await releaseEndpoint.promise
        },
      }
      const client = await testDb.pool.connect()
      const requests: WebhookRequest[] = []
      let change: Promise<{ secret: string } | null> | undefined
      let send: Promise<void> | undefined
      try {
        await client.query('BEGIN')
        await client.query('SELECT id FROM webhook_deliveries WHERE id = $1 FOR UPDATE', [
          delivery.id,
        ])
        change =
          operation === 'rotate'
            ? rotateWebhookSecret(lockedContext, settings, webhook.id, { gracePeriodHours: 24 })
            : endWebhookSecretGrace(lockedContext, webhook.id).then(() => null)
        await Promise.race([endpointLocked.promise, change])
        send = deliverWebhook(
          deps(async (request) => {
            requests.push(request)
            return 204
          }),
          delivery.id,
          signal(),
        )
        await waitForBlocked('%from "webhooks"%for share%')
        releaseEndpoint.resolve()
        await change
        await waitForBlocked('%from "webhook_deliveries"%for update%')
        expect(requests).toHaveLength(0)
      } finally {
        releaseEndpoint.resolve()
        try {
          await client.query('ROLLBACK')
        } finally {
          client.release()
          await Promise.all([change, send])
        }
      }

      expect(requests).toHaveLength(1)
      const rotation = await change
      if (rotation) expectSigningKeys(requests[0], rotation.secret, firstRotation.secret)
      else expectSigningKeys(requests[0], firstRotation.secret)
      const grace = await db
        .selectFrom('webhook_secret_graces')
        .select('previous_secret_ciphertext')
        .where('webhook_id', '=', webhook.id)
        .executeTakeFirst()
      if (rotation) {
        if (!grace) throw new Error('Missing webhook secret grace')
        const previous = decryptWebhookSecret(
          grace.previous_secret_ciphertext,
          key,
          webhook.id,
          webhook.organizationId,
        )
        expect(previous === firstRotation.secret && previous !== secret).toBe(true)
      } else expect(grace).toBeUndefined()
    },
  )

  it('cleans up expired grace without a delivery and audits the deletion once', async () => {
    const { ctx, webhook } = await fixture()
    const future = await fixture()
    await rotateWebhookSecret(ctx, settings, webhook.id, { gracePeriodHours: 1 })
    await rotateWebhookSecret(future.ctx, settings, future.webhook.id, { gracePeriodHours: 24 })
    const job = webhookSecretGraceCleanupJob(db, () => NOW.add({ hours: 1 }))
    for (let attempt = 1; attempt <= 2; attempt++)
      await job.handler({}, { id: randomUUID(), attempt, signal: signal() })
    const rows = await db
      .selectFrom('webhook_secret_graces')
      .select('webhook_id')
      .where('webhook_id', 'in', [webhook.id, future.webhook.id])
      .execute()
    expect(rows).toEqual([{ webhook_id: future.webhook.id }])
    const audit = await db
      .selectFrom('audit_events')
      .select(['actor_type', 'details'])
      .where('target_id', '=', webhook.id)
      .where('action', '=', 'webhook.secret_grace_ended')
      .execute()
    expect(audit).toEqual([{ actor_type: 'system', details: {} }])
  })

  it('fences expiry cleanup and a later attempt behind a still-running dual-signed request', async () => {
    const { bookingId, ctx, delivery, webhook, secret } = await captured()
    const rotation = await rotateWebhookSecret(ctx, settings, webhook.id, { gracePeriodHours: 1 })
    await db
      .transaction()
      .execute((trx) =>
        webhookBookingNotifier(jobs, settings)(
          trx,
          { type: 'reschedule_requested', bookingId, requestId: randomUUID() },
          NOW,
        ),
      )
    const later = await db
      .selectFrom('webhook_deliveries')
      .select('id')
      .where('webhook_id', '=', webhook.id)
      .where('event_type', '=', 'booking.reschedule_requested')
      .executeTakeFirstOrThrow()
    const expiry = Temporal.Instant.from(rotation.graceEndsAt)
    const started = Promise.withResolvers<WebhookRequest>()
    const release = Promise.withResolvers<void>()
    const first = deliverWebhook(
      deps(async (request) => {
        started.resolve(request)
        await release.promise
        return 204
      }),
      delivery.id,
      signal(),
    )
    let second: Promise<void> | undefined
    let sentAfterExpiry: WebhookRequest | undefined
    try {
      const firstRequest = await Promise.race([
        started.promise,
        first.then(() => {
          throw new Error('The first request did not start')
        }),
      ])
      expectSigningKeys(firstRequest, rotation.secret, secret)
      const job = webhookSecretGraceCleanupJob(db, () => expiry)
      await job.handler({}, { id: randomUUID(), attempt: 1, signal: signal() })
      second = deliverWebhook(
        deps(
          async (request) => {
            sentAfterExpiry = request
            return 204
          },
          () => expiry,
        ),
        later.id,
        signal(),
      )
      await waitForBlocked('delete from "webhook_secret_graces"%')
      expect(sentAfterExpiry).toBeUndefined()
    } finally {
      release.resolve()
      await Promise.all([first, second])
    }
    expectSigningKeys(sentAfterExpiry, rotation.secret)
    const rows = await db
      .selectFrom('webhook_secret_graces')
      .select('webhook_id')
      .where('webhook_id', '=', webhook.id)
      .execute()
    expect(rows).toHaveLength(0)
  })

  it('returns not-found to a concurrent update when deletion locks the endpoint first', async () => {
    const { ctx, webhook, delivery } = await captured()
    const deleting = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const deletion = deleteWebhook(
      {
        ...ctx,
        authorizeOrganizationWrite: async () => {
          deleting.resolve()
          await release.promise
        },
      },
      webhook.id,
    )
    await Promise.race([deleting.promise, deletion])
    const update = expect(
      updateWebhook(ctx, webhook.id, { isActive: false }),
    ).rejects.toMatchObject({ code: 'webhook_not_found' })
    try {
      await waitForBlocked('%from "webhooks"%for update%')
    } finally {
      release.resolve()
      await Promise.all([deletion, update])
    }
    expect(await listWebhooks(ctx)).toEqual([])
    expect(
      await db
        .selectFrom('webhook_deliveries')
        .select('id')
        .where('id', '=', delivery.id)
        .executeTakeFirst(),
    ).toBeUndefined()
  })

  it('does not revive skipped deliveries when re-enabled or their subscription returns', async () => {
    const { delivery, webhook, ctx } = await captured()
    await updateWebhook(ctx, webhook.id, { events: ['booking.cancelled'] })
    let sends = 0
    const d = deps(async () => {
      sends++
      return 204
    })
    await deliverWebhook(d, delivery.id, signal())
    await updateWebhook(ctx, webhook.id, { events: bookingEvents })
    await deliverWebhook(d, delivery.id, signal())
    expect(sends).toBe(0)
  })

  it('gives up after thirteen total attempts and stores only safe error codes', async () => {
    const { delivery } = await captured()
    let sends = 0
    const d = deps(async () => {
      sends++
      throw new Error('external body credential=synthetic-secret')
    })
    for (let attempt = 0; attempt < 13; attempt++)
      await expect(deliverWebhook(d, delivery.id, signal())).rejects.toThrow(
        /^Webhook delivery failed$/,
      )
    await deliverWebhook(d, delivery.id, signal())
    expect(sends).toBe(13)
    const row = await db
      .selectFrom('webhook_deliveries')
      .selectAll()
      .where('id', '=', delivery.id)
      .executeTakeFirstOrThrow()
    expect(row).toMatchObject({
      attempts: 13,
      status: 'failed',
      last_error: 'transport_error',
      http_status: null,
    })
    expect(JSON.stringify(row).includes('synthetic-secret')).toBe(false)
  })

  it('skips globally disabled and expired deliveries, and periodically removes old snapshots', async () => {
    const { delivery } = await captured()
    let sends = 0
    const d = deps(async () => {
      sends++
      return 204
    })
    await deliverWebhook({ ...d, enabled: false }, delivery.id, signal())
    expect(sends).toBe(0)
    const old = await captured()
    const later = NOW.add({ hours: 24 * 31 })
    await deliverWebhook({ ...d, now: () => later }, old.delivery.id, signal())
    expect(sends).toBe(0)
    expect(
      (await listWebhookDeliveries({ ...old.ctx, now: () => later }, old.webhook.id)).data,
    ).toEqual([])
    await webhookCleanupJob(db, () => later).handler(
      {},
      { id: randomUUID(), attempt: 1, signal: signal() },
    )
    expect(
      await db
        .selectFrom('webhook_deliveries')
        .select('id')
        .where('id', '=', old.delivery.id)
        .execute(),
    ).toEqual([])
    await deliverWebhook(d, old.delivery.id, signal())
  })

  it.each([
    { status: 404, shutdown: false },
    { status: 410, shutdown: false },
    { status: 404, shutdown: true },
    { status: 410, shutdown: true },
  ])(
    'retries a signed webhook after HTTP $status (shutdown=$shutdown)',
    async ({ status, shutdown }) => {
      const { delivery, webhook, user } = await captured()
      const abort = new AbortController()
      const readDelivery = () =>
        db
          .selectFrom('webhook_deliveries')
          .select(['attempts', 'status', 'http_status', 'last_error', 'delivered_at'])
          .where('id', '=', delivery.id)
          .executeTakeFirstOrThrow()

      await expect(
        deliverWebhook(
          deps(async () => {
            if (shutdown) abort.abort()
            return status
          }),
          delivery.id,
          abort.signal,
        ),
      ).rejects.toThrow(shutdown ? /^Webhook delivery interrupted$/ : /^Webhook delivery failed$/)
      expect(await readDelivery()).toEqual({
        attempts: 1,
        status: 'pending',
        http_status: shutdown ? null : status,
        last_error: shutdown ? 'interrupted' : 'http_error',
        delivered_at: null,
      })
      expect(
        await db
          .selectFrom('webhooks')
          .select(['is_active', 'pause_reason'])
          .where('id', '=', webhook.id)
          .executeTakeFirstOrThrow(),
      ).toEqual({ is_active: true, pause_reason: null })
      expect(
        await db
          .selectFrom('audit_events')
          .select('id')
          .where('organization_id', '=', user.principal.organization.id)
          .where('action', '=', 'slack_destination.paused')
          .execute(),
      ).toEqual([])

      await deliverWebhook(
        deps(async () => 204),
        delivery.id,
        signal(),
        2,
      )
      expect(await readDelivery()).toEqual({
        attempts: 2,
        status: 'delivered',
        http_status: 204,
        last_error: null,
        delivered_at: new Date(NOW.epochMilliseconds),
      })
    },
  )

  it.each([200, 204, 299])(
    'records a late %i acknowledgement after shutdown as delivered',
    async (status) => {
      const { delivery } = await captured()
      const abort = new AbortController()
      const started = Promise.withResolvers<void>()
      const response = Promise.withResolvers<number>()
      let sends = 0
      const d = deps(async () => {
        sends++
        started.resolve()
        return response.promise
      })
      const running = deliverWebhook(d, delivery.id, abort.signal, 13)
      await started.promise
      abort.abort()
      response.resolve(status)
      await expect(running).resolves.toBeUndefined()
      expect(
        await db
          .selectFrom('webhook_deliveries')
          .selectAll()
          .where('id', '=', delivery.id)
          .executeTakeFirstOrThrow(),
      ).toMatchObject({
        attempts: 13,
        status: 'delivered',
        http_status: status,
        last_error: null,
        delivered_at: new Date(NOW.epochMilliseconds),
      })
      await deliverWebhook(d, delivery.id, signal())
      expect(sends).toBe(1)
    },
  )

  it.each([199, 300, 503, null])(
    'counts shutdown without a successful acknowledgement (%s)',
    async (status) => {
      const { delivery } = await captured()
      const abort = new AbortController()
      await expect(
        deliverWebhook(
          deps(async () => {
            abort.abort()
            if (status === null) throw new Error('synthetic aborted transport')
            return status
          }),
          delivery.id,
          abort.signal,
        ),
      ).rejects.toThrow(/^Webhook delivery interrupted$/)
      expect(
        await db
          .selectFrom('webhook_deliveries')
          .selectAll()
          .where('id', '=', delivery.id)
          .executeTakeFirstOrThrow(),
      ).toMatchObject({
        attempts: 1,
        status: 'pending',
        http_status: null,
        last_error: 'interrupted',
        delivered_at: null,
      })
    },
  )

  it('retries after decryption failure without leaking keys', async () => {
    const { delivery } = await captured()
    await expect(
      deliverWebhook(
        { ...deps(async () => 204), encryptionKey: Buffer.alloc(32, 8).toString('base64') },
        delivery.id,
        signal(),
      ),
    ).rejects.toThrow(/^Webhook delivery failed$/)
    const row = await db
      .selectFrom('webhook_deliveries')
      .selectAll()
      .where('id', '=', delivery.id)
      .executeTakeFirstOrThrow()
    expect(row).toMatchObject({ attempts: 1, status: 'pending', last_error: 'secret_unavailable' })
  })

  it('counts shutdown during decryption failure and preserves the retry history through recovery', async () => {
    const { delivery } = await captured()
    const abort = new AbortController()
    let sends = 0
    const d = deps(async () => {
      sends++
      return 204
    })
    const wrongKey = { ...d, encryptionKey: Buffer.alloc(32, 8).toString('base64') }
    const interrupted = {
      ...wrongKey,
      now: () => {
        // Request shutdown after the delivery is locked, immediately before decryption.
        abort.abort()
        return NOW
      },
    }
    const read = () =>
      db
        .selectFrom('webhook_deliveries')
        .selectAll()
        .where('id', '=', delivery.id)
        .executeTakeFirstOrThrow()

    // Shutdown takes precedence over secret_unavailable, consumes one attempt and commits
    // before throwing the safe interruption error. Neither failure permits a send.
    await expect(deliverWebhook(interrupted, delivery.id, abort.signal)).rejects.toThrow(
      /^Webhook delivery interrupted$/,
    )
    expect(sends).toBe(0)
    expect(await read()).toMatchObject({
      attempts: 1,
      status: 'pending',
      last_error: 'interrupted',
      http_status: null,
      delivered_at: null,
      last_attempt_at: new Date(NOW.epochMilliseconds),
    })

    await expect(deliverWebhook(wrongKey, delivery.id, signal())).rejects.toThrow(
      /^Webhook delivery failed$/,
    )
    expect(sends).toBe(0)
    expect(await read()).toMatchObject({
      attempts: 2,
      status: 'pending',
      last_error: 'secret_unavailable',
      http_status: null,
      delivered_at: null,
    })

    await deliverWebhook(d, delivery.id, signal())
    expect(await read()).toMatchObject({
      attempts: 3,
      status: 'delivered',
      last_error: null,
      http_status: 204,
      delivered_at: new Date(NOW.epochMilliseconds),
    })
    await deliverWebhook(d, delivery.id, signal())
    expect(sends).toBe(1)
  })

  it('includes killed runs in the pg-boss attempt budget and fails the last retry', async () => {
    const { delivery } = await captured()
    let sends = 0
    const job = webhookDeliveryJob(
      deps(async () => {
        sends++
        return 503
      }),
    )
    // A killed first run left no committed delivery metadata. pg-boss starts retry #1.
    for (let attempt = 2; attempt <= 13; attempt++)
      await expect(
        job.handler({ deliveryId: delivery.id }, { id: randomUUID(), attempt, signal: signal() }),
      ).rejects.toThrow(/^Webhook delivery failed$/)
    await job.handler(
      { deliveryId: delivery.id },
      { id: randomUUID(), attempt: 14, signal: signal() },
    )
    expect(sends).toBe(12)
    expect(
      await db
        .selectFrom('webhook_deliveries')
        .selectAll()
        .where('id', '=', delivery.id)
        .executeTakeFirstOrThrow(),
    ).toMatchObject({
      attempts: 13,
      status: 'failed',
      last_error: 'http_error',
    })
  })

  it('commits an interrupted final attempt as failed and does not send when already aborted', async () => {
    const { delivery } = await captured()
    const abort = new AbortController()
    abort.abort()
    let sends = 0
    const job = webhookDeliveryJob(
      deps(async () => {
        sends++
        return 204
      }),
    )
    await expect(
      job.handler(
        { deliveryId: delivery.id },
        { id: randomUUID(), attempt: 13, signal: abort.signal },
      ),
    ).rejects.toThrow(/^Webhook delivery interrupted$/)
    expect(sends).toBe(0)
    expect(
      await db
        .selectFrom('webhook_deliveries')
        .selectAll()
        .where('id', '=', delivery.id)
        .executeTakeFirstOrThrow(),
    ).toMatchObject({
      attempts: 13,
      status: 'failed',
      last_error: 'interrupted',
      http_status: null,
    })
  })

  it('reconciles missing and terminal jobs while preserving created, delayed retries and active jobs', async () => {
    const cleanup = webhookCleanupJob(db, () => NOW)
    expect(cleanup.schedule?.cron).toBe('*/15 * * * *')
    const cases = []
    for (const state of [
      'missing',
      'failed',
      'cancelled',
      'completed',
      'created',
      'retry',
      'active',
    ]) {
      const { delivery, ctx, webhook } = await captured()
      if (state === 'missing')
        await testDb.pool.query('DELETE FROM pgboss.job WHERE name=$1 AND singleton_key=$2', [
          WEBHOOK_DELIVERY_JOB,
          delivery.id,
        ])
      else
        await testDb.pool.query(
          `UPDATE pgboss.job SET state=$3::pgboss.job_state,
             retry_count=CASE WHEN $3='failed' THEN 12 ELSE 0 END,
             started_on=CASE WHEN $3 IN ('failed','completed','active','retry') THEN now() ELSE NULL END,
             start_after=now()+interval '1 hour'
           WHERE name=$1 AND singleton_key=$2`,
          [WEBHOOK_DELIVERY_JOB, delivery.id, state],
        )
      cases.push({ state, delivery, ctx, webhook })
    }
    await cleanup.handler({}, { id: randomUUID(), attempt: 1, signal: signal() })
    await cleanup.handler({}, { id: randomUUID(), attempt: 1, signal: signal() })
    for (const { state, delivery, ctx, webhook } of cases) {
      const row = await db
        .selectFrom('webhook_deliveries')
        .selectAll()
        .where('id', '=', delivery.id)
        .executeTakeFirstOrThrow()
      if (['created', 'retry', 'active'].includes(state))
        expect(row).toMatchObject({ status: 'pending', attempts: 0, last_error: null })
      else {
        expect(row).toMatchObject({ status: 'failed', last_error: 'job_missing' })
        expect(row.attempts).toBe(
          ['missing', 'cancelled'].includes(state) ? 0 : state === 'failed' ? 13 : 1,
        )
        expect((await listWebhookDeliveries(ctx, webhook.id)).data[0]).toMatchObject({
          status: 'failed',
          lastError: 'job_missing',
          attempts: row.attempts,
        })
      }
    }
  })

  it('does not overwrite an in-flight acknowledgement during reconciliation', async () => {
    const { delivery } = await captured()
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const running = deliverWebhook(
      deps(async () => {
        entered.resolve()
        await release.promise
        return 204
      }),
      delivery.id,
      signal(),
    )
    await entered.promise
    try {
      await testDb.pool.query(
        "UPDATE pgboss.job SET state='failed', retry_count=12 WHERE name=$1 AND singleton_key=$2",
        [WEBHOOK_DELIVERY_JOB, delivery.id],
      )
      await webhookCleanupJob(db, () => NOW).handler(
        {},
        { id: randomUUID(), attempt: 1, signal: signal() },
      )
    } finally {
      release.resolve()
      await running
    }
    await webhookCleanupJob(db, () => NOW).handler(
      {},
      { id: randomUUID(), attempt: 1, signal: signal() },
    )
    expect(
      await db
        .selectFrom('webhook_deliveries')
        .selectAll()
        .where('id', '=', delivery.id)
        .executeTakeFirstOrThrow(),
    ).toMatchObject({
      status: 'delivered',
      attempts: 1,
      last_error: null,
    })
  })
})

async function webhookSourceCopy(
  before: string,
  after: string,
): Promise<typeof webhookBookingNotifier> {
  const url = new URL('./delivery.ts', import.meta.url)
  let source = readFileSync(url, 'utf8')
  expect(source).toContain(before)
  source = stripTypeScriptTypes(source.replace(before, after))
  const dependencies: Record<string, unknown> = {}
  for (const item of [...source.matchAll(/^import\s*\{([\s\S]*?)\}\s*from '([^']+)'\n/gm)]) {
    const specifier = item[2] as string
    const imported = await import(
      specifier.startsWith('.') ? new URL(specifier, url).href : specifier
    )
    for (const binding of (item[1] as string)
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean)) {
      const [name, local] = binding.split(/\s+as\s+/)
      dependencies[local ?? (name as string)] = imported[name as string]
    }
    source = source.replace(item[0], '')
  }
  source = source.replace(/\bexport /g, '')
  return new Function(...Object.keys(dependencies), `${source}; return webhookBookingNotifier`)(
    ...Object.values(dependencies),
  )
}
