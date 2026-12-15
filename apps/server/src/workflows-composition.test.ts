import '@hono/zod-openapi'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { createAuth, createAuthPool } from '@hourmere/auth'
import { createDb, type Db } from '@hourmere/db'
import { createTestDatabase, type TestDatabase } from '@hourmere/db/testing'
import { createEventType } from '@hourmere/scheduling'
import { createFixtures, createTestUser, testContext } from '@hourmere/scheduling/testing'
import { captureWorkflowWebhook, webhookSignature } from '@hourmere/webhooks'
import { describe, expect, it, vi } from 'vitest'
import { fakeSmtpServer } from '../../../packages/mail/src/smtp-testing.ts'
import { BookingSeriesCreation, BookingSeriesPreview } from './routes/public.ts'
import { type RunningServer, startServer } from './server.ts'

const serverUrl = process.env.DATABASE_URL
const publicUrl = 'http://localhost'
const subject = 'Workflow composition test'

async function hostKey(owned: TestDatabase, db: Db, secret: string, userId: string) {
  const signup = { mode: 'closed', allowedDomains: [] } as const
  const pool = createAuthPool(owned.url, signup)
  try {
    const auth = createAuth({
      pool,
      db,
      baseURL: publicUrl,
      secret,
      signup,
      mailer: { send: async () => {} },
    })
    return (await auth.api.createApiKey({ body: { userId } })).key
  } finally {
    await pool.end()
  }
}

describe.skipIf(!serverUrl)('workflow defaults across real server roles', () => {
  it('captures and delivers by default and honors the explicit emergency stop', async () => {
    const owned = await createTestDatabase(serverUrl as string)
    const db = createDb(owned.pool)
    const smtp = fakeSmtpServer()
    const requests: { body: string; signatureValid: boolean }[] = []
    let signingSecret = ''
    const receiver = createServer((request, response) => {
      let body = ''
      request.setEncoding('utf8')
      request.on('data', (chunk: string) => {
        body += chunk
      })
      request.on('end', () => {
        requests.push({
          body,
          signatureValid:
            request.headers['webhook-signature'] ===
            webhookSignature(signingSecret, String(request.headers['webhook-timestamp']), body),
        })
        response.writeHead(204).end()
      })
    })
    let web: RunningServer | undefined
    let worker: RunningServer | undefined
    try {
      await Promise.all([
        once(smtp.server.listen(0, '127.0.0.1'), 'listening'),
        once(receiver.listen(0, '127.0.0.1'), 'listening'),
      ])
      const smtpPort = (smtp.server.address() as { port: number }).port
      const target = `127.0.0.1:${(receiver.address() as { port: number }).port}`
      const secret = randomBytes(32).toString('base64')
      const host = await createTestUser(db)
      const organizationId = host.principal.organization.id
      const apiKey = await hostKey(owned, db, secret, host.id)

      const env = {
        DATABASE_URL: owned.url,
        BETTER_AUTH_SECRET: secret,
        PORT: '0',
        PUBLIC_URL: publicUrl,
        SIGNUP: 'closed',
        SMTP_URL: `smtp://127.0.0.1:${smtpPort}`,
        MAIL_FROM: 'bookings@example.test',
        WEBHOOKS_ENABLED: 'true',
        WEBHOOK_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
        WEBHOOK_PRIVATE_TARGETS: target,
      }
      const handle = 'workflow-composition'
      await db
        .insertInto('profiles')
        .values({ user_id: host.id, handle, time_zone: 'UTC' })
        .execute()
      const fixtures = createFixtures(db)
      await fixtures.schedule(host.id, { timeZone: 'UTC' })
      const eventTypeId = await fixtures.eventType(organizationId, host.id, { slug: 'intro' })
      let day = Temporal.Now.plainDateISO('UTC').add({ days: 7 })
      while (day.dayOfWeek > 5) day = day.add({ days: 1 })

      const headers = { authorization: `Bearer ${apiKey}`, 'content-type': 'application/json' }
      const appUrl = (server: RunningServer) => `http://127.0.0.1:${server.port}/api/v1`
      const post = (url: string, body: unknown) =>
        fetch(url, { method: 'POST', headers, body: JSON.stringify(body) })
      const workflowEmails = () =>
        smtp.received.messages.filter((message) => message.includes(`Subject: ${subject}\r\n`))
      async function book(server: RunningServer, hour: number) {
        const start = day
          .toZonedDateTime({ timeZone: 'UTC', plainTime: { hour } })
          .toInstant()
          .toString()
        const response = await fetch(`${appUrl(server)}/public/${handle}/intro/bookings`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            start,
            invitee: { name: 'Synthetic', email: `booker-${hour}@example.test`, timeZone: 'UTC' },
          }),
        })
        expect(response.status, `Public booking at ${hour}:00`).toBe(201)
        const { booking } = (await response.json()) as { booking: { id: string } }
        return booking.id
      }

      web = await startServer({ ...env, HOURMERE_ROLE: 'web' })
      const endpointResponse = await post(`${appUrl(web)}/webhooks`, {
        url: `http://${target}/workflow`,
        events: ['workflow.executed'],
      })
      expect(endpointResponse.status).toBe(201)
      const endpoint = (await endpointResponse.json()) as {
        secret: string
        webhook: { id: string }
      }
      signingSecret = endpoint.secret
      const definition = {
        owner: { kind: 'personal', id: host.id },
        scope: { type: 'event_type', eventTypeId },
        trigger: { type: 'booking.created', delayMinutes: 0 },
        enabled: true,
      }
      const workflowIds: string[] = []
      for (const [name, action] of [
        [
          'Booking email',
          {
            type: 'email',
            recipients: ['booker'],
            content: { en: { subject, body: 'Workflow email for a new booking.' } },
          },
        ],
        ['Booking webhook', { type: 'webhook', webhookId: endpoint.webhook.id }],
      ] as const) {
        const response = await post(`${appUrl(web)}/workflows`, {
          ...definition,
          idempotencyKey: randomUUID(),
          name,
          actions: [action],
        })
        expect(response.status, name).toBe(201)
        workflowIds.push(((await response.json()) as { id: string }).id)
      }
      await web.close()
      web = undefined

      const stoppedEnv = { ...env, WORKFLOWS_ENABLED: 'false' }
      web = await startServer({ ...stoppedEnv, HOURMERE_ROLE: 'web' })
      const stoppedInstance = await fetch(`${appUrl(web)}/instance`)
      expect(await stoppedInstance.json()).toMatchObject({ workflowsEnabled: false })
      // The booking matches definitions that are already enabled in storage.
      await book(web, 10)
      expect(await db.selectFrom('workflow_enrollments').select('id').execute()).toEqual([])
      expect(await db.selectFrom('workflow_runs').select('id').execute()).toEqual([])
      await web.close()
      web = undefined

      worker = await startServer({ ...stoppedEnv, HOURMERE_ROLE: 'worker' })
      const health = await fetch(`http://127.0.0.1:${worker.port}/api/health`)
      expect(health.status).toBe(200)
      await health.body?.cancel()
      expect(
        (await owned.pool.query("SELECT name FROM pgboss.schedule WHERE name LIKE 'workflow-%'"))
          .rows,
      ).toEqual([])
      expect(
        (await owned.pool.query("SELECT name FROM pgboss.job WHERE name LIKE 'workflow-%'")).rows,
      ).toEqual([])
      expect(
        (
          await owned.pool.query(
            "SELECT name FROM pgboss.queue WHERE name = 'workflow-retention-v1'",
          )
        ).rows,
      ).toEqual([])
      expect(workflowEmails()).toEqual([])
      expect(requests).toEqual([])
      await worker.close()
      worker = undefined

      web = await startServer({ ...env, HOURMERE_ROLE: 'web', WORKFLOWS_ENABLED: '' })
      const instance = await fetch(`${appUrl(web)}/instance`)
      expect(await instance.json()).toMatchObject({ workflowsEnabled: true })
      const bookingId = await book(web, 12)
      expect(
        await db.selectFrom('workflow_runs').select(['booking_id', 'state']).execute(),
      ).toEqual([
        { booking_id: bookingId, state: 'pending' },
        { booking_id: bookingId, state: 'pending' },
      ])
      expect(workflowEmails()).toEqual([])
      expect(requests).toEqual([])

      worker = await startServer({ ...env, HOURMERE_ROLE: 'worker' })
      await vi.waitFor(
        async () => {
          expect(
            (
              await owned.pool.query(
                "SELECT 1 FROM pgboss.job WHERE name = 'workflow-retention-v1' AND state = 'completed' LIMIT 1",
              )
            ).rowCount,
          ).toBe(1)
          expect(
            await db
              .selectFrom('webhook_deliveries')
              .select(['event_type', 'booking_id', 'status', 'attempts'])
              .execute(),
          ).toEqual([
            {
              event_type: 'workflow.executed',
              booking_id: bookingId,
              status: 'delivered',
              attempts: 1,
            },
          ])
          expect(await db.selectFrom('workflow_run_history').select('outcome').execute()).toEqual([
            { outcome: 'completed' },
            { outcome: 'completed' },
          ])
        },
        { timeout: 15_000, interval: 100 },
      )
      const [emailWorkflowId, webhookWorkflowId] = workflowIds
      const emails = workflowEmails()
      expect(emails).toHaveLength(1)
      expect(emails[0]).toContain('To: booker-12@example.test')
      expect(requests).toHaveLength(1)
      expect(requests[0]?.signatureValid).toBe(true)
      expect(JSON.parse(requests[0]?.body ?? '')).toMatchObject({
        type: 'workflow.executed',
        data: {
          bookingId,
          eventTypeId,
          organizationId,
          workflowId: webhookWorkflowId,
          workflowRevision: 1,
        },
      })

      for (const [workflowId, sent] of [
        [emailWorkflowId, 1],
        [webhookWorkflowId, 0],
      ] as const) {
        const history = await fetch(`${appUrl(web)}/workflows/${workflowId}/runs`, { headers })
        expect(history.status).toBe(200)
        expect(await history.json()).toMatchObject({
          data: [
            { workflowId, revision: 1, trigger: 'booking.created', outcome: 'completed', sent },
          ],
          nextCursor: null,
        })
      }
      expect(
        await db
          .selectFrom('audit_events')
          .select(['action', 'target_id', 'details'])
          .where('organization_id', '=', organizationId)
          .where('action', 'like', 'workflow.%')
          .execute(),
      ).toEqual(
        expect.arrayContaining(
          [
            ['workflow.created', emailWorkflowId],
            ['workflow.created', webhookWorkflowId],
            ['workflow.run_scheduled', emailWorkflowId],
            ['workflow.run_scheduled', webhookWorkflowId],
            ['workflow.email_sent', emailWorkflowId],
            ['workflow.webhook_completed', webhookWorkflowId],
          ].map(([action, target_id]) => ({
            action,
            target_id,
            details: { revision: 1, trigger: 'booking.created' },
          })),
        ),
      )
    } finally {
      try {
        await worker?.close()
      } finally {
        try {
          await web?.close()
        } finally {
          for (const socket of smtp.sockets) socket.destroy()
          await Promise.all([
            new Promise<void>((resolve) => smtp.server.close(() => resolve())),
            new Promise<void>((resolve) => receiver.close(() => resolve())),
            owned.drop(),
          ])
        }
      }
    }
  }, 40_000)

  it('carries series workflow timers after new admission is turned off', async () => {
    const owned = await createTestDatabase(serverUrl as string)
    const db = createDb(owned.pool)
    let web: RunningServer | undefined
    try {
      const secret = randomBytes(32).toString('base64')
      const encryptionKey = randomBytes(32).toString('base64')
      const host = await createTestUser(db)
      const apiKey = await hostKey(owned, db, secret, host.id)
      const handle = 'series-workflows'
      const slug = 'intro'
      await db
        .insertInto('profiles')
        .values({ user_id: host.id, handle, time_zone: 'UTC' })
        .execute()
      await createFixtures(db).schedule(host.id, { timeZone: 'UTC' })
      const eventType = await createEventType(
        { ...testContext(db, host.principal), recurringBookingsEnabled: true },
        {
          slug,
          title: 'Series workflows',
          durationMinutes: 30,
          recurrence: { timeZone: 'UTC', allowedPatterns: ['weekly'], maxOccurrences: 3 },
        },
      )
      const env = {
        DATABASE_URL: owned.url,
        BETTER_AUTH_SECRET: secret,
        PORT: '0',
        PUBLIC_URL: publicUrl,
        SIGNUP: 'closed',
        HOURMERE_ROLE: 'web',
        WEBHOOKS_ENABLED: 'true',
        WEBHOOK_ENCRYPTION_KEY: encryptionKey,
      }
      web = await startServer({ ...env, RECURRING_BOOKINGS_ENABLED: 'true' })
      const post = (path: string, body: unknown, headers?: Record<string, string>) =>
        fetch(`http://127.0.0.1:${web?.port}/api/v1${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', ...headers },
          body: JSON.stringify(body),
        })
      const auth = { authorization: `Bearer ${apiKey}` }
      const endpoint = await post(
        '/webhooks',
        { url: 'https://hooks.example.com/workflow', events: ['workflow.executed'] },
        auth,
      )
      expect(endpoint.status).toBe(201)
      const { webhook } = (await endpoint.json()) as { webhook: { id: string } }
      const triggers = [
        { type: 'before_start', offsetMinutes: 45 },
        { type: 'after_end', offsetMinutes: 90 },
        { type: 'booking.created', delayMinutes: 0 },
      ] as const
      for (const trigger of triggers) {
        const definition = await post(
          '/workflows',
          {
            owner: { kind: 'personal', id: host.id },
            scope: { type: 'event_type', eventTypeId: eventType.id },
            idempotencyKey: randomUUID(),
            name: trigger.type,
            trigger,
            enabled: true,
            actions: [{ type: 'webhook', webhookId: webhook.id }],
          },
          auth,
        )
        expect(definition.status, trigger.type).toBe(201)
        await definition.body?.cancel()
      }

      let day = Temporal.Now.plainDateISO('UTC').add({ days: 7 })
      while (day.dayOfWeek > 5) day = day.add({ days: 1 })
      const request = {
        firstLocalStart: `${day}T10:00:00+00:00`,
        rule: { pattern: 'weekly', count: 3 },
        durationMinutes: 30,
      }
      const eventPath = `/public/${handle}/${slug}`
      const preview = await post(`${eventPath}/series-preview`, request)
      expect(preview.status).toBe(200)
      const expectedPreview = BookingSeriesPreview.parse(await preview.json())
      expect(expectedPreview.canBook).toBe(true)
      const created = await post(
        `${eventPath}/booking-series`,
        {
          ...request,
          expectedPreview,
          invitee: { name: 'Series invitee', email: 'series@example.test', timeZone: 'UTC' },
        },
        { 'idempotency-key': randomUUID() },
      )
      expect(created.status).toBe(201)
      const { seriesId, occurrences } = BookingSeriesCreation.parse(await created.json())
      await web.close()
      web = undefined
      web = await startServer({ ...env, RECURRING_BOOKINGS_ENABLED: 'false' })
      const [root, member] = occurrences
      if (!root || !member) throw new Error('Expected series occurrences')
      const workflowRuns = () =>
        db
          .selectFrom('workflow_enrollments as enrollment')
          .innerJoin('workflow_runs as run', 'run.enrollment_id', 'enrollment.id')
          .select([
            'run.id',
            'run.booking_id',
            'run.due_at',
            'run.state',
            'enrollment.trigger',
            'enrollment.workflow_id',
            'enrollment.revision',
          ])
          .execute()
      const runs = await workflowRuns()
      for (const trigger of ['before_start', 'after_end'] as const) {
        expect(runs.filter((run) => run.trigger === trigger)).toHaveLength(3)
        for (const occurrence of occurrences) {
          const due =
            trigger === 'before_start'
              ? Temporal.Instant.from(occurrence.start).subtract({ minutes: 45 })
              : Temporal.Instant.from(occurrence.end).add({ minutes: 90 })
          expect(
            runs.find((run) => run.booking_id === occurrence.bookingId && run.trigger === trigger),
          ).toMatchObject({ state: 'pending', due_at: new Date(due.epochMilliseconds) })
        }
      }
      const creation = runs.filter((run) => run.trigger === 'booking.created')
      expect(creation).toMatchObject([{ booking_id: root.bookingId, state: 'pending' }])
      const [run] = creation
      if (!run) throw new Error('Expected a series creation run')
      await db.transaction().execute((trx) =>
        captureWorkflowWebhook(
          { enqueue: async () => null },
          { enabled: true, encryptionKey },
          trx,
          {
            webhookId: webhook.id,
            organizationId: host.principal.organization.id,
            bookingId: root.bookingId,
            workflowId: run.workflow_id,
            workflowRevision: run.revision,
            trigger: 'booking.created',
            workflowRunId: run.id,
          },
          Temporal.Now.instant(),
        ),
      )
      const delivery = await db
        .selectFrom('webhook_deliveries')
        .select('payload')
        .where('workflow_run_id', '=', run.id)
        .executeTakeFirstOrThrow()
      expect(JSON.parse(delivery.payload)).toMatchObject({
        type: 'workflow.executed',
        data: { bookingId: root.bookingId, seriesId, occurrenceCount: 3 },
      })

      const movedStart = Temporal.Instant.from(member.start).add({ hours: 2 })
      const move = await post(
        `/bookings/${member.bookingId}/reschedule`,
        { start: movedStart.toString() },
        auth,
      )
      expect(move.status).toBe(200)
      const { booking: successor } = (await move.json()) as { booking: { id: string } }
      const afterMove = await workflowRuns()
      const original = runs.find(
        (run) => run.booking_id === member.bookingId && run.trigger === 'before_start',
      )
      expect(afterMove.find((run) => run.id === original?.id)?.state).toBe('retired')
      expect(
        afterMove.filter(
          (run) => run.booking_id === successor.id && run.trigger === 'before_start',
        ),
      ).toMatchObject([
        {
          workflow_id: original?.workflow_id,
          revision: original?.revision,
          state: 'pending',
          due_at: new Date(movedStart.subtract({ minutes: 45 }).epochMilliseconds),
        },
      ])
      expect(afterMove.filter((run) => run.trigger === 'booking.created')).toEqual(creation)
    } finally {
      try {
        await web?.close()
      } finally {
        await owned.drop()
      }
    }
  }, 40_000)
})
