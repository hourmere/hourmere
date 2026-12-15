import '@hono/zod-openapi'
import { randomBytes, randomUUID } from 'node:crypto'
import { createDb, type Db } from '@hourmere/db'
import { createTestDatabase, type TestDatabase } from '@hourmere/db/testing'
import { BOOKING_NOTIFICATION_JOB } from '@hourmere/notifications'
import { MAX_RECURRING_OCCURRENCES } from '@hourmere/scheduling'
import { createWebhook } from '@hourmere/webhooks'
import { createWorkflow } from '@hourmere/workflows'
import { afterAll, beforeAll, describe, expect, expectTypeOf, it } from 'vitest'
import type { operations } from '../../../web/src/api/schema.d.ts'
import {
  createMemberFixture,
  expectError,
  memberEffects,
  post,
  seriesHeader,
} from '../../test/fixtures/booking-series-member.ts'
import { bookingRoutes } from './bookings.ts'
import { openApiDocument, productApp, resolve } from './test-app.ts'

const path = '/api/v1/bookings/manage/cancel'
const input = { ordinal: 2, expectedRevision: '1' }

it('documents optional ordinary cancel inputs and a required series ordinal and revision', async () => {
  type Body = NonNullable<
    operations['cancelManagedBooking']['requestBody']
  >['content']['application/json']
  expectTypeOf<{ reason: string; rescheduleRequestId: string }>().toExtend<Body>()
  expectTypeOf<typeof input>().toExtend<Body>()
  expectTypeOf<Omit<typeof input, 'expectedRevision'>>().not.toExtend<Body>()
  expectTypeOf<Omit<typeof input, 'ordinal'>>().not.toExtend<Body>()
  const db = {} as Db
  const doc = await openApiDocument(productApp(db, undefined, [bookingRoutes({ db })]))
  const managed = doc.paths[path]?.post
  expect(managed).toMatchObject({
    operationId: 'cancelManagedBooking',
    parameters: expect.arrayContaining([
      expect.objectContaining({ in: 'header', name: 'x-manage-token' }),
      expect.objectContaining({ in: 'header', name: 'x-series-manage-token' }),
    ]),
    responses: {
      200: {
        content: { 'application/json': { schema: { $ref: '#/components/schemas/Booking' } } },
      },
      404: { description: expect.stringContaining('booking_not_found') },
      409: { description: expect.stringContaining('series_changed') },
    },
  })
  const body = resolve(doc, managed?.requestBody?.content?.['application/json']?.schema ?? {})
  expect(body).toMatchObject({
    type: 'object',
    additionalProperties: false,
    properties: {
      ordinal: { type: 'integer', minimum: 1, maximum: MAX_RECURRING_OCCURRENCES },
      expectedRevision: { type: 'string' },
      rescheduleRequestId: { format: 'uuid' },
    },
  })
  expect(body.oneOf ?? body.anyOf).toContainEqual(
    expect.objectContaining({
      required: expect.arrayContaining(['ordinal', 'expectedRevision']),
    }),
  )
  const host = doc.paths['/api/v1/bookings/{id}/cancel']?.post
  expect(host).toMatchObject({ operationId: 'cancelHostBooking' })
  expect(host?.parameters).not.toContainEqual(
    expect.objectContaining({ name: 'x-series-manage-token' }),
  )
  const hostBody = resolve(doc, host?.requestBody?.content?.['application/json']?.schema ?? {})
  expect(hostBody.properties).not.toHaveProperty('ordinal')
  expect(hostBody.properties).not.toHaveProperty('expectedRevision')
})

it('shares the ordinary cancel address budget, including rejected mixed headers', async () => {
  const db = {} as Db
  const api = productApp(db, undefined, [
    bookingRoutes({ db, rateLimits: { manage: { limit: 1, windowSeconds: 60 } } }),
  ])
  const address = { incoming: { socket: { remoteAddress: '192.0.2.23' } } }
  const mixed = { ...seriesHeader('series'), 'x-manage-token': 'occurrence' }
  await expectError(await api.request(path, post(input, mixed), address), 400, 'invalid_request')
  const limited = await api.request(path, { method: 'POST' }, address)
  await expectError(limited, 429, 'rate_limited')
  expect(limited.headers.get('retry-after')).toMatch(/^\d+$/)
})

const serverUrl = process.env.DATABASE_URL
describe.skipIf(!serverUrl)('series-mode member cancel on PostgreSQL', () => {
  let owned: TestDatabase
  let db: Db

  beforeAll(async () => {
    owned = await createTestDatabase(serverUrl as string, undefined, { tag: 'member_cancel' })
    db = createDb(owned.pool)
  })
  afterAll(async () => owned?.drop())

  it('accepts the token only in its header and requires a valid member and revision', async () => {
    const f = await createMemberFixture(db)
    await expectError(await f.cancel(input, {}), 404, 'booking_not_found')
    for (const token of ['malformed', randomBytes(32).toString('base64url')]) {
      await expectError(await f.cancel(input, seriesHeader(token)), 404, 'booking_not_found')
    }
    const token = f.series.manageToken as string
    await expectError(
      await f.api.request(`${path}?seriesManageToken=${token}`, post(input)),
      404,
      'booking_not_found',
    )
    const bodyToken = await f.cancel({ ...input, seriesManageToken: token }, {})
    expect(bodyToken.status).toBe(400)
    const diagnostic = await bodyToken.text()
    expect(diagnostic.includes(token)).toBe(false)
    expect(JSON.parse(diagnostic)).toMatchObject({ error: 'invalid_request' })
    await expectError(await f.cancel(input, { 'x-manage-token': token }), 400, 'invalid_request')
    for (const ordinal of [undefined, '2', 3, 100]) {
      await expectError(await f.cancel({ ...input, ordinal }), 404, 'booking_not_found')
    }
    for (const expectedRevision of [undefined, 1, 'wrong']) {
      await expectError(await f.cancel({ ...input, expectedRevision }), 400, 'invalid_request')
    }
    await expectError(await f.cancel({ ...input, expectedRevision: '0' }), 409, 'series_changed')
    expect(await f.revision()).toBe('1')
  })

  it('resolves the request as cancelled and replays before the revision check without repeating member effects', async () => {
    const effects = memberEffects()
    const f = await createMemberFixture(db, effects)
    const { webhook } = await createWebhook(f.ctx, effects.webhookSettings, {
      url: 'https://hooks.example.com/cancel',
      events: ['booking.cancelled'],
    })
    const workflow = await createWorkflow(
      { ...f.ctx, ...effects.workflowSettings },
      {
        owner: { kind: 'personal', id: f.ctx.principal.user.id },
        scope: { type: 'all_event_types' },
        trigger: { type: 'booking.cancelled', delayMinutes: 20 },
        actions: [{ type: 'email', recipients: ['booker'] }],
        enabled: true,
        name: 'Member cancelled',
        idempotencyKey: randomUUID(),
      },
    )
    const timers = await f.timerRuns()
    expect(timers.map(({ booking_id, state }) => ({ booking_id, state }))).toEqual([
      { booking_id: f.first.bookingId, state: 'pending' },
      { booking_id: f.second.bookingId, state: 'pending' },
    ])
    const rescheduleRequestId = await f.ask()
    const answer = {
      ...input,
      expectedRevision: '2',
      reason: 'Away this week',
      rescheduleRequestId,
    }
    const cancelled = await f.cancel(answer)
    expect(cancelled.status).toBe(200)
    expect(cancelled.headers.get('cache-control')).toBe('no-store')
    expect(cancelled.headers.get('referrer-policy')).toBe('no-referrer')
    const body = await cancelled.text()
    expect(body.includes(f.series.manageToken as string)).toBe(false)
    const result = JSON.parse(body)
    expect(result).toMatchObject({
      id: f.second.bookingId,
      status: 'cancelled',
      cancelReason: answer.reason,
    })
    const replay = await f.cancel(answer)
    expect(replay.status).toBe(200)
    expect(await replay.json()).toEqual(result)
    expect(await f.revision()).toBe('3')
    expect(
      await db
        .selectFrom('booking_reschedule_requests')
        .select(['state', 'booking_id'])
        .where('id', '=', rescheduleRequestId)
        .executeTakeFirstOrThrow(),
    ).toEqual({
      state: 'cancelled',
      booking_id: f.second.bookingId,
    })
    expect(
      await db
        .selectFrom('bookings')
        .select(['id', 'status'])
        .where('organization_id', '=', f.ctx.principal.organization.id)
        .orderBy('start_at')
        .execute(),
    ).toEqual([
      { id: f.first.bookingId, status: 'confirmed' },
      { id: f.second.bookingId, status: 'cancelled' },
    ])
    expect(effects.queued.filter(({ name }) => name === BOOKING_NOTIFICATION_JOB)).toEqual([
      {
        name: BOOKING_NOTIFICATION_JOB,
        payload: { kind: 'cancelled', bookingId: f.second.bookingId },
      },
    ])
    expect(effects.queued.filter(({ name }) => name === 'booking-calendar')).toEqual([
      { name: 'booking-calendar', payload: { bookingId: f.second.bookingId } },
    ])
    expect(
      await db
        .selectFrom('webhook_deliveries')
        .select(['event_type', 'booking_id'])
        .where('webhook_id', '=', webhook.id)
        .execute(),
    ).toEqual([{ event_type: 'booking.cancelled', booking_id: f.second.bookingId }])
    expect(
      await db
        .selectFrom('workflow_enrollments as e')
        .innerJoin('workflow_runs as r', 'r.enrollment_id', 'e.id')
        .select(['e.trigger', 'r.booking_id', 'r.state'])
        .where('e.workflow_id', '=', workflow.id)
        .execute(),
    ).toEqual([{ trigger: 'booking.cancelled', booking_id: f.second.bookingId, state: 'pending' }])
    expect(await f.timerRuns()).toEqual([timers[0], { ...timers[1], state: 'retired' }])
    expect(
      await db
        .selectFrom('booking_series_notifications')
        .select('id')
        .where('series_id', '=', f.series.seriesId)
        .where('kind', '=', 'cancellation')
        .execute(),
    ).toEqual([])
  })

  it('checks the revision before returning booking_cancelled for a bulk-cancelled member', async () => {
    const f = await createMemberFixture(db)
    const bulk = await f.api.request(
      '/api/v1/booking-series/manage/cancel',
      post(
        {
          scope: 'following',
          fromOrdinal: input.ordinal,
          expectedRevision: input.expectedRevision,
        },
        { ...seriesHeader(f.series.manageToken as string), 'idempotency-key': randomUUID() },
      ),
    )
    expect(bulk.status).toBe(200)
    expect(await bulk.json()).toMatchObject({
      revision: '2',
      affected: [{ ordinal: 2, bookingId: f.second.bookingId, status: 'cancelled' }],
    })
    await expectError(await f.cancel(input), 409, 'series_changed')
    await expectError(await f.cancel({ ...input, expectedRevision: '2' }), 409, 'booking_cancelled')
    expect(await f.revision()).toBe('2')
  })

  it('rejects a picked request even with a stale revision and follows the current member for a fresh cancel', async () => {
    const f = await createMemberFixture(db)
    const rescheduleRequestId = await f.ask()
    const answer = { ...input, expectedRevision: '2', rescheduleRequestId }
    const moved = await f.move({ ...answer, start: '2027-03-09T11:00:00Z' })
    expect(moved.status).toBe(200)
    const { booking } = (await moved.json()) as { booking: { id: string } }
    await expectError(await f.cancel(answer), 409, 'reschedule_request_changed')
    const fresh = await f.cancel({ ...input, expectedRevision: '3' })
    expect(fresh.status).toBe(200)
    expect(await fresh.json()).toMatchObject({
      id: booking.id,
      rescheduledFromId: f.second.bookingId,
      status: 'cancelled',
    })
    expect(await f.revision()).toBe('4')
  })

  it('refuses a replaced, sibling or expired request before checking the stale revision', async () => {
    const f = await createMemberFixture(db)
    const original = await f.ask()
    const replacement = await f.ask()
    const answer = { ...input, expectedRevision: '2', rescheduleRequestId: original }
    await expectError(await f.cancel(answer), 409, 'reschedule_request_changed')
    await expectError(
      await f.cancel({ ...answer, ordinal: 1, rescheduleRequestId: replacement }),
      409,
      'reschedule_request_changed',
    )
    f.advance('2027-03-03T00:00:00Z')
    await expectError(
      await f.cancel({ ...answer, rescheduleRequestId: replacement }),
      409,
      'reschedule_request_changed',
    )
    expect(await f.revision()).toBe('3')
  })

  it('enforces the selected member’s cancel deadline and refuses a started member', async () => {
    const f = await createMemberFixture(db)
    f.advance('2027-03-09T08:00:00Z')
    await expectError(await f.cancel(input), 409, 'booking_cancel_deadline_passed')
    f.advance(f.second.start)
    await expectError(await f.cancel(input), 409, 'booking_in_past')
    expect(await f.revision()).toBe('1')
    expect(
      await db
        .selectFrom('bookings')
        .select('status')
        .where('id', '=', f.second.bookingId)
        .executeTakeFirstOrThrow(),
    ).toEqual({ status: 'confirmed' })
  })
})
