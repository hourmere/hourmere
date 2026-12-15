import '@hono/zod-openapi'
import { randomBytes, randomUUID } from 'node:crypto'
import { calendarBookingNotifier } from '@hourmere/calendars'
import type { Db } from '@hourmere/db'
import { bookingNotifier } from '@hourmere/notifications'
import {
  type BookingNotifier,
  createPublicBookingSeries,
  previewPublicBookingSeries,
  requestReschedule,
} from '@hourmere/scheduling'
import { createFixtures, createTestUser } from '@hourmere/scheduling/testing'
import { webhookBookingNotifier } from '@hourmere/webhooks'
import { captureWorkflowBooking, createWorkflow } from '@hourmere/workflows'
import { expect } from 'vitest'
import { bookingRoutes } from '../../src/routes/bookings.ts'
import { productApp } from '../../src/routes/test-app.ts'

export const seriesHeader = (token: string) => ({ 'x-series-manage-token': token })

export function post(body: unknown, headers: Record<string, string> = {}): RequestInit {
  return {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  }
}

export async function expectError(response: Response, status: number, error: string) {
  expect(response.status).toBe(status)
  expect(await response.json()).toEqual(
    error === 'booking_not_found' ? { error, message: 'No such booking' } : { error },
  )
}

export function memberEffects() {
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
  const captureWorkflow: BookingNotifier = (trx, event, now) =>
    captureWorkflowBooking(trx, event, now, 'synthetic-workflow-secret', workflowSettings)
  const notify: BookingNotifier = async (trx, event, now) => {
    await mail(trx, event, now)
    if (!('requestId' in event)) await calendar(trx, event)
    await webhook(trx, event, now)
    await captureWorkflow(trx, event, now)
  }
  return { queued, webhookSettings, workflowSettings, notify, captureWorkflow }
}

export async function createMemberFixture(db: Db, effects?: ReturnType<typeof memberEffects>) {
  let clock = Temporal.Instant.from('2027-03-01T00:00Z')
  const now = () => clock
  const host = await createTestUser(db)
  const handle = `member-${randomUUID().slice(0, 8)}`
  await db.insertInto('profiles').values({ user_id: host.id, handle, time_zone: 'UTC' }).execute()
  const fixtures = createFixtures(db)
  await fixtures.schedule(host.id, { timeZone: 'UTC' })
  const slug = 'series'
  const eventId = await fixtures.eventType(host.principal.organization.id, host.id, {
    slug,
    rescheduleCutoffMinutes: 60,
    cancelCutoffMinutes: 60,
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
  const ctx = { db, now, principal: host.principal }
  if (effects) {
    await createWorkflow(
      { ...ctx, ...effects.workflowSettings },
      {
        owner: { kind: 'personal', id: host.id },
        scope: { type: 'event_type', eventTypeId: eventId },
        trigger: { type: 'before_start', offsetMinutes: 45 },
        actions: [{ type: 'email', recipients: ['booker'] }],
        enabled: true,
        name: 'Before this occurrence',
        idempotencyKey: randomUUID(),
      },
    )
  }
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
    {
      recurringBookingsEnabled: true,
      actorDigest: randomBytes(32),
      notifyMember: effects?.captureWorkflow,
    },
  )
  const [first, second] = series.occurrences
  if (!first || !second || !series.manageToken) throw new Error('Missing series fixture')
  const headers = seriesHeader(series.manageToken)
  const api = productApp(db, undefined, [
    bookingRoutes({ db, now, notify: effects?.notify, bookingMaxInviteeReschedules: 1 }),
  ])
  const move = (body: unknown, auth = headers as Record<string, string>) =>
    api.request('/api/v1/bookings/manage/reschedule', post(body, auth))
  const cancel = (body: unknown, auth = headers as Record<string, string>) =>
    api.request('/api/v1/bookings/manage/cancel', post(body, auth))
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
    cancel,
    timerRuns: () =>
      db
        .selectFrom('workflow_enrollments as e')
        .innerJoin('workflow_runs as r', 'r.enrollment_id', 'e.id')
        .select(['r.booking_id', 'r.due_at', 'r.state', 'e.workflow_id', 'e.revision'])
        .where('e.organization_id', '=', host.principal.organization.id)
        .where('e.trigger', '=', 'before_start')
        .orderBy('r.due_at')
        .execute(),
    ask,
    revision,
    advance: (at: string) => {
      clock = Temporal.Instant.from(at)
    },
  }
}
