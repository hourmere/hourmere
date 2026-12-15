import { createDb } from '@hourmere/db'
import { createTestDatabase, type TestDatabase } from '@hourmere/db/testing'
import { createJobs } from '@hourmere/jobs'
import { createFixtures, createTestUser, testContext } from '@hourmere/scheduling/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { webhookSignature } from './crypto.ts'
import { WEBHOOK_DELIVERY_JOB, webhookBookingNotifier, webhookDeliveryJob } from './delivery.ts'
import { createWebhook, rotateWebhookSecret } from './service.ts'
import type { WebhookRequest, WebhookTransport } from './transport.ts'

const serverUrl = process.env.DATABASE_URL
const settings = { enabled: true, encryptionKey: Buffer.alloc(32, 9).toString('base64') }

describe.skipIf(!serverUrl)('webhook delivery on a restarted worker', () => {
  let owned: TestDatabase
  beforeAll(async () => {
    owned = await createTestDatabase(serverUrl as string)
  })
  afterAll(async () => {
    await owned?.drop()
  })

  it('re-signs a backed-off job after grace expires and keeps receiver errors private', async () => {
    const db = createDb(owned.pool)
    const [clock] = (await owned.pool.query<{ at: Date }>('SELECT clock_timestamp() AS at')).rows
    if (!clock) throw new Error('Missing database clock')
    const firstAttemptAt = Temporal.Instant.fromEpochMilliseconds(clock.at.getTime())
    const rotatedAt = firstAttemptAt.subtract({ minutes: 59, seconds: 30 })
    const user = await createTestUser(db)
    const ctx = testContext(db, user.principal, () => rotatedAt)
    const { webhook, secret } = await createWebhook(ctx, settings, {
      url: 'https://hooks.example.com/bookings',
      events: ['booking.created'],
    })
    const rotation = await rotateWebhookSecret(ctx, settings, webhook.id, { gracePeriodHours: 1 })
    const bookingId = await createFixtures(db).booking(
      user.principal.organization.id,
      [user.id],
      firstAttemptAt.add({ hours: 24 }).toString(),
      firstAttemptAt.add({ hours: 24, minutes: 30 }).toString(),
    )

    const requests: WebhookRequest[] = []
    const logs: string[] = []
    const worker = (now: Temporal.Instant, transport: WebhookTransport, migrate: boolean) =>
      createJobs({
        connectionString: owned.url,
        definitions: [webhookDeliveryJob({ db, ...settings, now: () => now, transport })],
        work: true,
        migrate,
        pollingIntervalSeconds: 0.5,
        maxConnections: 2,
        log: (_level, line) => logs.push(line),
      })
    const first = worker(
      firstAttemptAt,
      async (request) => {
        requests.push(request)
        throw new Error([secret, rotation.secret, request.headers['webhook-signature']].join(' '))
      },
      true,
    )
    const readJob = async () =>
      (
        await owned.pool.query<{
          id: string
          data: unknown
          state: string
          retry_count: number
          retry_backoff: boolean
          start_after: Date
          output: unknown
        }>(
          'SELECT id, data, state, retry_count, retry_backoff, start_after, output FROM pgboss.job WHERE name = $1',
          [WEBHOOK_DELIVERY_JOB],
        )
      ).rows[0]
    const readDelivery = () =>
      db.selectFrom('webhook_deliveries').selectAll().where('webhook_id', '=', webhook.id)
    try {
      await first.start()
      await db
        .transaction()
        .execute((trx) =>
          webhookBookingNotifier(first, settings)(
            trx,
            { type: 'created', bookingId, start: firstAttemptAt.add({ hours: 24 }) },
            firstAttemptAt,
          ),
        )
      await expect.poll(async () => (await readJob())?.state).toBe('retry')
    } finally {
      await first.stop()
    }

    const retry = await readJob()
    if (!retry) throw new Error('Missing persisted webhook retry')
    const pending = await readDelivery().executeTakeFirstOrThrow()
    expect(pending).toMatchObject({ status: 'pending', attempts: 1, last_error: 'transport_error' })
    expect(retry.retry_backoff).toBe(true)
    expect(retry.start_after.getTime()).toBeGreaterThan(Date.parse(rotation.graceEndsAt))
    expect(JSON.stringify(retry.data) === JSON.stringify({ deliveryId: pending.id })).toBe(true)
    expect(requests).toHaveLength(1)
    const firstTimestamp = String(Math.floor(firstAttemptAt.epochMilliseconds / 1000))
    const dual = [rotation.secret, secret]
      .map((key) => webhookSignature(key, firstTimestamp, pending.payload))
      .join(',')
    expect(requests[0]?.headers['webhook-signature'] === dual).toBe(true)
    expect(logs.join('\n').includes('Webhook delivery failed')).toBe(true)
    expect(JSON.stringify(retry.output).includes('Webhook delivery failed')).toBe(true)
    const diagnostics = JSON.stringify({ logs, output: retry.output })
    expect([secret, rotation.secret, dual].some((value) => diagnostics.includes(value))).toBe(false)

    // Make the persisted retry due without waiting a minute of wall-clock time.
    const retryAt = Temporal.Instant.fromEpochMilliseconds(retry.start_after.getTime())
    await owned.pool.query(
      "UPDATE pgboss.job SET start_after = clock_timestamp() - INTERVAL '1 second' WHERE id = $1",
      [retry.id],
    )
    const restarted = worker(
      retryAt,
      async (request) => {
        requests.push(request)
        return 204
      },
      false,
    )
    try {
      await restarted.start()
      await expect.poll(async () => (await readJob())?.state).toBe('completed')
    } finally {
      await restarted.stop()
    }

    expect(await readJob()).toMatchObject({ id: retry.id, state: 'completed', retry_count: 1 })
    expect(await readDelivery().executeTakeFirstOrThrow()).toMatchObject({
      status: 'delivered',
      attempts: 2,
      last_error: null,
      http_status: 204,
    })
    expect(requests).toHaveLength(2)
    const retryTimestamp = String(Math.floor(retryAt.epochMilliseconds / 1000))
    expect(retryTimestamp).not.toBe(firstTimestamp)
    for (const [index, timestamp] of [firstTimestamp, retryTimestamp].entries()) {
      expect(requests[index]?.body).toBe(pending.payload)
      expect(requests[index]?.headers).toMatchObject({
        'webhook-id': pending.id,
        'webhook-event-id': pending.event_id,
        'webhook-timestamp': timestamp,
      })
    }
    expect(
      requests[1]?.headers['webhook-signature'] ===
        webhookSignature(rotation.secret, retryTimestamp, pending.payload),
    ).toBe(true)
    expect(
      await db
        .selectFrom('webhook_secret_graces')
        .select('webhook_id')
        .where('webhook_id', '=', webhook.id)
        .executeTakeFirst(),
    ).toBeUndefined()
  })
})
