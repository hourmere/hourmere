import '@hono/zod-openapi'
import { randomBytes, randomUUID } from 'node:crypto'
import { calendarBookingNotifier } from '@hourmere/calendars'
import { createDb, type Db } from '@hourmere/db'
import { createTestDatabase, type TestDatabase } from '@hourmere/db/testing'
import { BOOKING_NOTIFICATION_JOB, bookingNotifier } from '@hourmere/notifications'
import {
  type BookingNotifier,
  createPublicBookingSeries,
  MAX_RECURRING_OCCURRENCES,
  previewPublicBookingSeries,
  requestReschedule,
} from '@hourmere/scheduling'
import { createFixtures, createTestUser } from '@hourmere/scheduling/testing'
import { createWebhook, webhookBookingNotifier } from '@hourmere/webhooks'
import { captureWorkflowBooking, createWorkflow } from '@hourmere/workflows'
import { afterAll, beforeAll, describe, expect, expectTypeOf, it } from 'vitest'
import type { operations } from '../../../web/src/api/schema.d.ts'
import { bookingRoutes } from './bookings.ts'
import { openApiDocument, productApp, resolve } from './test-app.ts'

const path = '/api/v1/bookings/manage/reschedule'
const target = '2027-03-09T11:00:00.000Z'
const input = { start: target, ordinal: 2, expectedRevision: '1' }
const seriesHeader = (token: string) => ({ 'x-series-manage-token': token })

function post(body: unknown, headers: Record<string, string> = {}): RequestInit {
  return {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  }
}

async function expectError(response: Response, status: number, error: string) {
  expect(response.status).toBe(status)
  expect(await response.json()).toEqual(
    error === 'booking_not_found' ? { error, message: 'No such booking' } : { error },
  )
}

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

  async function fixture(notify?: BookingNotifier) {
    let clock = Temporal.Instant.from('2027-03-01T00:00Z')
    const now = () => clock
    const host = await createTestUser(db)
    const handle = `member-move-${randomUUID().slice(0, 8)}`
    await db.insertInto('profiles').values({ user_id: host.id, handle, time_zone: 'UTC' }).execute()
    const fixtures = createFixtures(db)
    await fixtures.schedule(host.id, { timeZone: 'UTC' })
    const slug = 'series-move'
    const eventId = await fixtures.eventType(host.principal.organization.id, host.id, {
      slug,
      rescheduleCutoffMinutes: 60,
    })
    await db
      .updateTable('event_types')
      .set({
        recurrence: JSON.stringify({
          timeZone: 'UTC',
          allowedPatterns: ['weekly'],
          maxOccurrences: 2,
        }),
      })
      .where('id', '=', eventId)
      .execute()
    const admission = { db, now, recurringBookingsEnabled: true }
    const selector = {
      handle,
      slug,
      firstLocalStart: '2027-03-02T09:00+00:00',
      rule: { pattern: 'weekly', count: 2 },
    }
    const series = await createPublicBookingSeries(
      admission,
      {
        ...selector,
        expectedPreview: await previewPublicBookingSeries(admission, selector),
        invitee: { email: 'booker@example.test', name: 'Booker', timeZone: 'UTC' },
        idempotencyKey: randomUUID(),
      },
      { recurringBookingsEnabled: true, actorDigest: randomBytes(32) },
    )
    const [first, second] = series.occurrences
    if (!first || !second || !series.manageToken) throw new Error('Missing series fixture')
    const headers = seriesHeader(series.manageToken)
    const ctx = { db, now, principal: host.principal }
    const api = productApp(db, undefined, [
      bookingRoutes({ db, now, notify, bookingMaxInviteeReschedules: 1 }),
    ])
    const move = (body: unknown, auth = headers as Record<string, string>) =>
      api.request(path, post(body, auth))
    const ask = async (bookingId = second.bookingId) => {
      const { pendingReschedule } = await requestReschedule(ctx, bookingId, {
        idempotencyKey: randomUUID(),
      })
      if (!pendingReschedule) throw new Error('Missing reschedule request')
      return pendingReschedule.id
    }
    const revision = async () =>
      (
        await db
          .selectFrom('booking_series')
          .select('revision')
          .where('id', '=', series.seriesId)
          .executeTakeFirstOrThrow()
      ).revision
    return {
      api,
      series,
      ctx,
      first,
      second,
      move,
      ask,
      revision,
      advance: (at: string) => {
        clock = Temporal.Instant.from(at)
      },
    }
  }

  it('requires one header, a member of that series, and a decimal expected revision', async () => {
    const f = await fixture()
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
    const queued: { name: string; payload: unknown }[] = []
    const queue = {
      enqueue: async (name: string, payload: unknown) => {
        queued.push({ name, payload })
        return null
      },
    }
    const webhookSettings = { enabled: true, encryptionKey: randomBytes(32).toString('base64') }
    const mail = bookingNotifier(queue)
    const calendar = calendarBookingNotifier(queue)
    const webhook = webhookBookingNotifier(queue, webhookSettings)
    const workflowSettings = { workflowsEnabled: true }
    const f = await fixture(async (trx, event, now) => {
      await mail(trx, event, now)
      if (!('requestId' in event)) await calendar(trx, event)
      await webhook(trx, event, now)
      await captureWorkflowBooking(trx, event, now, 'synthetic-workflow-secret', workflowSettings)
    })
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
    const replay = await f.move(pick)
    expect(replay.status).toBe(200)
    expect(await replay.json()).toEqual(result)
    await expectError(
      await f.move({ ...pick, durationMinutes: 45 }),
      409,
      'reschedule_request_changed',
    )
    await expectError(
      await f.move({ ...input, start: '2027-03-09T12:00:00Z', expectedRevision: '3' }),
      409,
      'booking_reschedule_limit',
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

  it('fences a sibling, replaced or expired request and enforces the member cutoff', async () => {
    const f = await fixture()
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
