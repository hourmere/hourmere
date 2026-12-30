import { randomUUID } from 'node:crypto'
import { createDb, type Db } from '@hourmere/db'
import { enableCloudEntitlements } from '@hourmere/db/entitlements'
import { createTestDatabase, type TestDatabase } from '@hourmere/db/testing'
import {
  createFixtures,
  createTestTeam,
  createTestUser,
  testContext,
} from '@hourmere/scheduling/testing'
import {
  createSlackDestination,
  createWebhook,
  deleteSlackDestination,
  deleteWebhook,
  deliverWebhook,
  listSlackDestinations,
  listWebhooks,
  testSlackDestination,
  updateSlackDestination,
  updateWebhook,
  webhookBookingNotifier,
} from '@hourmere/webhooks'
import {
  captureWorkflowBooking,
  createWorkflow,
  deleteWorkflow,
  previewWorkflow,
  updateWorkflow,
} from '@hourmere/workflows'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { loadConfig } from './config.ts'
import { operateEntitlements } from './organization-entitlements.ts'

const serverUrl = process.env.DATABASE_URL
const settings = {
  enabled: true,
  encryptionKey: Buffer.alloc(32, 5).toString('base64'),
  workflowsEnabled: true,
}
const hook = { url: 'https://hooks.example.com/endpoint', events: ['booking.created'] }
const slack = { ...hook, url: 'https://hooks.slack.com/services/TTEST/BTEST/synthetic-secret' }
const mail = { type: 'email', recipients: ['booker'] }
const custom = { ...mail, content: { en: { subject: 'Hello', body: 'Thanks' } } }
const now = Temporal.Instant.from('2037-01-08T09:00Z')
const queue = { enqueue: async () => null }
const denied = (key: string) => ({ message: 'entitlement_denied', key })

describe.skipIf(!serverUrl)('organization automation entitlements', () => {
  let owned: TestDatabase
  let db: Db
  beforeAll(async () => {
    owned = await createTestDatabase(serverUrl as string, undefined, {
      tag: 'automation_plan',
    })
    db = createDb(owned.pool)
    enableCloudEntitlements(db)
  })
  afterAll(async () => owned?.drop())
  async function fixture() {
    const user = await createTestUser(db)
    const member = await createTestUser(db)
    const team = await createTestTeam(db, [
      { user, role: 'owner' },
      { user: member, role: 'member' },
    ])
    const ctx = {
      ...testContext(db, team.as(user), () => now),
      workflowsEnabled: true,
      workflowTemplates: { mode: 'cloud' as const, enabled: true },
    }
    const unauthorized = { ...ctx, principal: team.as(member) }
    const eventTypeId = await createFixtures(db).eventType(team.id, null, {
      hosts: [{ userId: user.id }],
    })
    const input = {
      owner: { kind: 'team', id: team.id },
      name: 'Follow up',
      trigger: { type: 'booking.created' },
      scope: { type: 'all_event_types' },
      actions: [mail],
      enabled: true,
    }
    const request = () => ({ ...input, idempotencyKey: randomUUID() })
    const config = loadConfig({
      DATABASE_URL: owned.url,
      BETTER_AUTH_SECRET: 'x'.repeat(32),
      HOURMERE_DEPLOYMENT: 'cloud',
      CLOUD_DEFAULT_PLAN: 'free',
      SIGNUP: 'open',
      FOLLOW_UP_HOST_NOTES_ENABLED: 'false',
    })
    let revision = 0
    const assign = async (overrides: Record<string, false | number>) => {
      const changed = await operateEntitlements(db, config, false, team.id, {
        action: 'write',
        actor: 'operator',
        reason: 'test',
        expectedRevision: revision,
        change: { action: 'set', plan: 'team', overrides },
      })
      revision = changed.policy.revision
    }
    const capture = async () => {
      const start = now.add({ hours: 24 })
      const bookingId = await createFixtures(db).booking(
        team.id,
        [user.id],
        start.toString(),
        start.add({ minutes: 30 }).toString(),
        { eventTypeId, attendee: { name: 'Booker', email: 'booker@example.test' } },
      )
      const event = { type: 'created' as const, bookingId, start }
      await db.transaction().execute(async (trx) => {
        await captureWorkflowBooking(trx, event, now, 'synthetic', settings)
        await webhookBookingNotifier(queue, settings)(trx, event, now)
      })
      return bookingId
    }
    const deliveries = () =>
      db
        .selectFrom('webhook_deliveries')
        .select(['id', 'status', 'attempts'])
        .where('organization_id', '=', team.id)
        .execute()
    return {
      id: team.id,
      ctx,
      unauthorized,
      input,
      request,
      assign,
      capture,
      eventTypeId,
      deliveries,
    }
  }

  it('keeps legacy automation for unassigned Cloud and ignores plan rows when self-hosted', async () => {
    const { ctx, request, id } = await fixture()
    const body = { ...request(), actions: [custom] }
    await expect(createWorkflow(ctx, body)).rejects.toMatchObject(denied('mail.templates'))
    const builtin = request()
    const first = await createWorkflow(ctx, builtin)
    await db
      .insertInto('organization_entitlements')
      .values({
        organization_id: id,
        plan: 'free',
        overrides: { webhooks: false, slack: false, workflows: false },
      })
      .execute()
    const local = { ...ctx, db: createDb(owned.pool), workflowTemplates: undefined }
    expect(await createWorkflow(local, builtin)).toEqual(first)
    await expect(
      createWorkflow(local, { ...body, idempotencyKey: randomUUID() }),
    ).resolves.toMatchObject({ enabled: true })
    await expect(createWebhook(local, settings, hook)).resolves.toMatchObject({
      webhook: { isActive: true },
    })
    await expect(createSlackDestination(local, settings, slack)).resolves.toMatchObject({
      isActive: true,
    })
  })

  it('enforces workflow limits including drafts and all-event rules after authorization and replay', async () => {
    const { ctx, unauthorized, assign, input, request, eventTypeId } = await fixture()
    await assign({
      'workflows.retained': 2,
      'workflows.enabledPerEvent': 1,
      'mail.templates': false,
    })
    await expect(previewWorkflow(ctx, { ...input, actions: [custom] })).rejects.toMatchObject(
      denied('mail.templates'),
    )
    await expect(createWorkflow(ctx, { ...request(), actions: [custom] })).rejects.toMatchObject(
      denied('mail.templates'),
    )
    const initial = request()
    const enabled = await createWorkflow(ctx, initial)
    const single = { ...request(), scope: { type: 'event_type', eventTypeId } }
    await expect(createWorkflow(ctx, single)).rejects.toMatchObject(
      denied('workflows.enabledPerEvent'),
    )
    const draft = await createWorkflow(ctx, { ...single, enabled: false })
    await expect(
      updateWorkflow(ctx, draft.id, { expectedRevision: 1, enabled: true }),
    ).rejects.toMatchObject(denied('workflows.enabledPerEvent'))
    await expect(createWorkflow(ctx, { ...request(), enabled: false })).rejects.toMatchObject(
      denied('workflows.retained'),
    )
    await assign({ workflows: false })
    await expect(createWorkflow(unauthorized, request())).rejects.toMatchObject({
      code: 'workflow_not_found',
    })
    await expect(createWorkflow(ctx, initial)).resolves.toMatchObject({
      id: enabled.id,
      enabled: false,
    })
    await expect(createWorkflow(ctx, request())).rejects.toMatchObject(denied('workflows'))
    await expect(
      updateWorkflow(ctx, draft.id, { expectedRevision: 1, name: 'Different' }),
    ).rejects.toMatchObject(denied('workflows'))
    await expect(
      updateWorkflow(ctx, draft.id, { expectedRevision: 1, enabled: false }),
    ).resolves.toMatchObject({ enabled: false })
    await deleteWorkflow(ctx, draft.id, { expectedRevision: 1 })
  })

  it('serializes the last destination and keeps disabled endpoints in the count', async () => {
    const { ctx, unauthorized, assign } = await fixture()
    await assign({ 'webhooks.destinations': 1, 'slack.destinations': 0 })
    const outcomes = await Promise.allSettled(
      [1, 2].map(() => createWebhook(ctx, settings, { ...hook, isActive: false })),
    )
    expect(outcomes.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect(outcomes.find((result) => result.status === 'rejected')).toMatchObject({
      reason: denied('webhooks.destinations'),
    })
    await expect(createSlackDestination(ctx, settings, slack)).rejects.toMatchObject(
      denied('slack.destinations'),
    )
    await assign({ webhooks: false, slack: false })
    await expect(createWebhook(unauthorized, settings, hook)).rejects.toMatchObject({
      code: 'insufficient_role',
    })
    await expect(createWebhook(ctx, { enabled: false }, hook)).rejects.toMatchObject({
      code: 'webhooks_disabled',
    })
    await expect(createWebhook(ctx, settings, hook)).rejects.toMatchObject(denied('webhooks'))
    await expect(createSlackDestination(ctx, settings, slack)).rejects.toMatchObject(
      denied('slack'),
    )
    await expect(updateWebhook(ctx, randomUUID(), { isActive: true })).rejects.toMatchObject({
      code: 'webhook_not_found',
    })
  })

  it('retires pending work even across an immediate upgrade, preserving pause, deletion and reactivation', async () => {
    const { ctx, assign, request, capture, deliveries } = await fixture()
    const { webhook } = await createWebhook(ctx, settings, hook)
    const destination = await createSlackDestination(ctx, settings, slack)
    const workflow = await createWorkflow(ctx, request())
    const bookingId = await capture()
    const run = () =>
      db
        .selectFrom('workflow_runs')
        .select('state')
        .where('booking_id', '=', bookingId)
        .executeTakeFirstOrThrow()
    expect(await run()).toMatchObject({ state: 'pending' })
    expect(await deliveries()).toHaveLength(2)
    await assign({ workflows: false, webhooks: false, slack: false })
    await expect(updateWebhook(ctx, webhook.id, { isActive: true })).rejects.toMatchObject(
      denied('webhooks'),
    )
    await expect(
      updateSlackDestination(ctx, destination.id, { isActive: true }, settings),
    ).rejects.toMatchObject(denied('slack'))
    await updateWebhook(ctx, webhook.id, { isActive: false })
    await updateSlackDestination(ctx, destination.id, { isActive: false }, settings)
    await assign({})
    expect(await run()).toMatchObject({ state: 'retired' })
    expect(await deliveries()).toMatchObject([{ status: 'skipped' }, { status: 'skipped' }])
    expect(await listWebhooks(ctx)).toMatchObject([{ isActive: false }])
    expect(await listSlackDestinations(ctx)).toMatchObject([{ isActive: false }])
    expect(
      await updateWorkflow(ctx, workflow.id, { expectedRevision: 1, enabled: true }),
    ).toMatchObject({ enabled: true })
    await updateWebhook(ctx, webhook.id, { isActive: true })
    await updateSlackDestination(ctx, destination.id, { isActive: true }, settings)
    await assign({ webhooks: false, slack: false })
    await deleteWebhook(ctx, webhook.id)
    await deleteSlackDestination(ctx, destination.id)
  })

  it('checks the persisted owner again for queued Slack samples and signed deliveries, even with active endpoints', async () => {
    const { id, ctx, capture, deliveries } = await fixture()
    await createWebhook(ctx, settings, hook)
    const destination = await createSlackDestination(ctx, settings, slack)
    await capture()
    await testSlackDestination(ctx, settings, destination.id, queue)
    // Isolate the worker fence from the operator's proactive queue retirement.
    await db
      .insertInto('organization_entitlements')
      .values({ organization_id: id, plan: 'team', overrides: { webhooks: false, slack: false } })
      .execute()
    const transport = vi.fn(async () => 200)
    const send = async () => {
      const pending = await deliveries()
      expect(pending).toHaveLength(3)
      for (const receipt of pending)
        await deliverWebhook(
          { db, ...settings, transport, now: () => now },
          receipt.id,
          new AbortController().signal,
        )
    }
    await send()
    expect((await deliveries()).map((row) => [row.status, row.attempts])).toEqual(
      Array(3).fill(['skipped', 0]),
    )
    await db
      .updateTable('organization_entitlements')
      .set({ revision: 2, overrides: {} })
      .where('organization_id', '=', id)
      .execute()
    await send()
    expect(transport).not.toHaveBeenCalled()
  })
})
