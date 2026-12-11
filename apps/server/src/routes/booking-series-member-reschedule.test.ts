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

const path = '/api/v1/bookings/manage/reschedule'
const target = '2027-03-09T11:00:00.000Z'
const input = { start: target, ordinal: 2, expectedRevision: '1' }
it('documents the series selector and revision only on managed reschedule', async () => {
  type Body = operations['rescheduleManagedBooking']['requestBody']['content']['application/json']
  expectTypeOf<{ start: string }>().toExtend<Body>()
  expectTypeOf<typeof input>().toExtend<Body>()
  expectTypeOf<Omit<typeof input, 'expectedRevision'>>().not.toExtend<Body>()
  expectTypeOf<Omit<typeof input, 'ordinal'>>().not.toExtend<Body>()
  const db = {} as Db
  const doc = await openApiDocument(productApp(db, undefined, [bookingRoutes({ db })]))
  const managed = doc.paths[path]?.post
  expect(managed).toMatchObject({
    operationId: 'rescheduleManagedBooking',
    parameters: expect.arrayContaining([
      expect.objectContaining({ in: 'header', name: 'x-series-manage-token' }),
      expect.objectContaining({ in: 'header', name: 'x-manage-token' }),
    ]),
    responses: {
      200: {
        content: {
          'application/json': { schema: { $ref: '#/components/schemas/BookingWithToken' } },
        },
      },
      404: { description: expect.stringContaining('booking_not_found') },
      409: { description: expect.stringContaining('series_changed') },
    },
  })
  const body = resolve(doc, managed?.requestBody?.content?.['application/json']?.schema ?? {})
  expect(body).toMatchObject({
    type: 'object',
    additionalProperties: false,
    required: ['start'],
    properties: {
      ordinal: { type: 'integer', minimum: 1, maximum: MAX_RECURRING_OCCURRENCES },
      expectedRevision: { type: 'string' },
      rescheduleRequestId: { format: 'uuid' },
    },
  })
  expect(body.oneOf ?? body.anyOf).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        required: expect.arrayContaining(['ordinal', 'expectedRevision']),
      }),
    ]),
  )
  const host = doc.paths['/api/v1/bookings/{id}/reschedule']?.post
  expect(host).toMatchObject({ operationId: 'rescheduleHostBooking' })
  expect(host?.parameters).not.toContainEqual(
    expect.objectContaining({ name: 'x-series-manage-token' }),
  )
  const hostBody = resolve(doc, host?.requestBody?.content?.['application/json']?.schema ?? {})
  expect(hostBody.properties).not.toHaveProperty('ordinal')
  expect(hostBody.properties).not.toHaveProperty('expectedRevision')
})

it('shares the ordinary reschedule address budget, including rejected mixed headers', async () => {
  const db = {} as Db
  const api = productApp(db, undefined, [
    bookingRoutes({ db, rateLimits: { manage: { limit: 1, windowSeconds: 60 } } }),
  ])
  const address = { incoming: { socket: { remoteAddress: '192.0.2.22' } } }
  const mixed = { ...seriesHeader('series'), 'x-manage-token': 'occurrence' }
  await expectError(await api.request(path, post(input, mixed), address), 400, 'invalid_request')
  const limited = await api.request(path, post({ start: target }), address)
  await expectError(limited, 429, 'rate_limited')
  expect(limited.headers.get('retry-after')).toMatch(/^\d+$/)
})

const serverUrl = process.env.DATABASE_URL
describe.skipIf(!serverUrl)('series-mode member reschedule on PostgreSQL', () => {
  let owned: TestDatabase
  let db: Db

  beforeAll(async () => {
    owned = await createTestDatabase(serverUrl as string, undefined, { tag: 'member_move_rest' })
    db = createDb(owned.pool)
  })
  afterAll(async () => owned?.drop())

  it('requires one header, a member of that series, and a decimal expected revision', async () => {
    const f = await createMemberFixture(db)
    await expectError(await f.move(input, {}), 404, 'booking_not_found')
    for (const token of ['malformed', randomBytes(32).toString('base64url')]) {
      await expectError(await f.move(input, seriesHeader(token)), 404, 'booking_not_found')
    }
    // The API only accepts a capability in its header, and an ordinal in the POST body.
    await expectError(
      await f.api.request(`${path}?seriesManageToken=query-only`, post(input)),
      404,
      'booking_not_found',
    )
    await expectError(
      await f.move({ ...input, seriesManageToken: 'body-only' }),
      400,
      'invalid_request',
    )
    await expectError(
      await f.move(input, { 'x-manage-token': 'occurrence-only' }),
      400,
      'invalid_request',
    )
    for (const ordinal of [undefined, '2', 3, 100]) {
      await expectError(await f.move({ ...input, ordinal }), 404, 'booking_not_found')
    }
    for (const expectedRevision of [undefined, 1, 'wrong']) {
      await expectError(await f.move({ ...input, expectedRevision }), 400, 'invalid_request')
    }
    await expectError(await f.move({ ...input, expectedRevision: '2' }), 409, 'series_changed')
    expect(await f.revision()).toBe('1')
  })

  it('picks the requested member once and replays before checking the old revision', async () => {
    const effects = memberEffects()
    const { queued, webhookSettings, workflowSettings } = effects
    const f = await createMemberFixture(db, effects)
    const timers = await f.timerRuns()
    expect(timers.map(({ booking_id, state }) => ({ booking_id, state }))).toEqual([
      { booking_id: f.first.bookingId, state: 'pending' },
      { booking_id: f.second.bookingId, state: 'pending' },
    ])
    const { webhook: destination } = await createWebhook(f.ctx, webhookSettings, {
      url: 'https://hooks.example.com/reschedule',
      events: ['booking.rescheduled'],
    })
    const workflow = await createWorkflow(
      { ...f.ctx, ...workflowSettings },
      {
        owner: { kind: 'personal', id: f.ctx.principal.user.id },
        scope: { type: 'all_event_types' },
        trigger: { type: 'booking.rescheduled', delayMinutes: 20 },
        actions: [{ type: 'email', recipients: ['booker'] }],
        enabled: true,
        name: 'Member rescheduled',
        idempotencyKey: randomUUID(),
      },
    )
    const requestId = await f.ask()
    const pick = { ...input, expectedRevision: '2', rescheduleRequestId: requestId }
    const moved = await f.move(pick)
    expect(moved.status).toBe(200)
    expect(moved.headers.get('cache-control')).toBe('no-store')
    expect(moved.headers.get('referrer-policy')).toBe('no-referrer')
    const text = await moved.text()
    expect(text.includes(f.series.manageToken as string)).toBe(false)
    const result = JSON.parse(text)
    expect(result).toMatchObject({
      booking: { start: target, status: 'confirmed', rescheduledFromId: f.second.bookingId },
      manageToken: null,
    })
    const successor = result.booking.id as string
    expect(successor).not.toBe(f.second.bookingId)
    expect(await f.timerRuns()).toEqual([
      timers[0],
      { ...timers[1], state: 'retired' },
      {
        ...timers[1],
        booking_id: successor,
        state: 'pending',
        due_at: new Date('2027-03-09T10:15:00Z'),
      },
    ])
    const replay = await f.move(pick)
    expect(replay.status).toBe(200)
    expect(await replay.json()).toEqual(result)
    await expectError(
      await f.move({ ...pick, durationMinutes: 45 }),
      409,
      'reschedule_request_changed',
    )
    expect(await f.revision()).toBe('3')
    expect(
      await db
        .selectFrom('booking_reschedule_requests')
        .select(['state', 'picked_booking_id'])
        .where('id', '=', requestId)
        .executeTakeFirstOrThrow(),
    ).toEqual({
      state: 'picked',
      picked_booking_id: successor,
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
      { id: successor, status: 'confirmed' },
    ])
    expect(
      queued.filter(
        ({ name, payload }) =>
          name === BOOKING_NOTIFICATION_JOB && (payload as { kind: string }).kind === 'rescheduled',
      ),
    ).toEqual([
      { name: BOOKING_NOTIFICATION_JOB, payload: { kind: 'rescheduled', bookingId: successor } },
    ])
    expect(queued.filter(({ name }) => name === 'booking-calendar')).toEqual([
      { name: 'booking-calendar', payload: { bookingId: f.second.bookingId } },
    ])
    expect(
      await db
        .selectFrom('webhook_deliveries')
        .select(['booking_id', 'event_type'])
        .where('webhook_id', '=', destination.id)
        .execute(),
    ).toEqual([{ booking_id: successor, event_type: 'booking.rescheduled' }])
    expect(
      await db
        .selectFrom('workflow_enrollments')
        .select(['booking_id', 'trigger'])
        .where('workflow_id', '=', workflow.id)
        .execute(),
    ).toEqual([{ booking_id: successor, trigger: 'booking.rescheduled' }])
  })

  it('counts invitee moves for each occurrence across its own successor chain', async () => {
    const f = await createMemberFixture(db)
    const moved = await f.move(input)
    expect(moved.status).toBe(200)
    await expectError(
      await f.move({ ...input, start: '2027-03-09T12:00:00Z', expectedRevision: '2' }),
      409,
      'booking_reschedule_limit',
    )
    expect(await f.revision()).toBe('2')
    const sibling = await f.move({
      ordinal: 1,
      expectedRevision: '2',
      start: '2027-03-02T11:00:00Z',
    })
    expect(sibling.status).toBe(200)
    expect(await sibling.json()).toMatchObject({
      booking: { rescheduledFromId: f.first.bookingId },
      manageToken: null,
    })
    expect(await f.revision()).toBe('3')
  })

  it('fences a sibling, replaced or expired request and enforces the member cutoff', async () => {
    const f = await createMemberFixture(db)
    const firstRequest = await f.ask()
    const replacement = await f.ask()
    const pick = { ...input, expectedRevision: '2', rescheduleRequestId: firstRequest }
    await expectError(await f.move(pick), 409, 'reschedule_request_changed')
    await expectError(
      await f.move({
        ...pick,
        ordinal: 1,
        expectedRevision: '3',
        rescheduleRequestId: replacement,
      }),
      409,
      'reschedule_request_changed',
    )
    f.advance('2027-03-03T00:00:00Z')
    await expectError(
      await f.move({ ...pick, rescheduleRequestId: replacement }),
      409,
      'reschedule_request_changed',
    )
    f.advance('2027-03-09T08:00:00Z')
    await expectError(
      await f.move({ ...input, expectedRevision: '3' }),
      409,
      'booking_reschedule_deadline_passed',
    )
    expect(await f.revision()).toBe('3')
  })
})
