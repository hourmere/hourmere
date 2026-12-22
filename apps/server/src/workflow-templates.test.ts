import '@hono/zod-openapi'
import { randomUUID } from 'node:crypto'
import type { Principal } from '@hourmere/auth'
import { createDb, type Db } from '@hourmere/db'
import { createTestDatabase, type TestDatabase } from '@hourmere/db/testing'
import { createTestTeam, createTestUser } from '@hourmere/scheduling/testing'
import { createWorkflow } from '@hourmere/workflows'
import { sql } from 'kysely'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from './app.ts'
import { loadConfig } from './config.ts'
import { hostMailTestSettings } from './host-mail-testing.ts'
import { operateEntitlements } from './organization-entitlements.ts'
import { Workflow } from './routes/workflows.ts'
import { productionAppOptions } from './server.ts'

const cloud = loadConfig({
  ...hostMailTestSettings,
  DATABASE_URL: 'postgres://localhost/unused',
  BETTER_AUTH_SECRET: 'x'.repeat(32),
  HOURMERE_DEPLOYMENT: 'cloud',
  CLOUD_DEFAULT_PLAN: 'team',
  SIGNUP: 'open',
  FOLLOW_UP_HOST_NOTES_ENABLED: 'false',
  CLOUD_WORKFLOW_TEMPLATES_ENABLED: 'true',
})
const unavailable = async (): Promise<never> => {
  throw new Error('Unexpected provider call')
}
const mail = { type: 'email', recipients: ['booker'] }
const custom = { ...mail, content: { 'zh-CN': { subject: '专用主题', body: '专用正文' } } }
const denied = { error: 'entitlement_denied', key: 'mail.templates' }
const invalid = { error: 'invalid_workflow' }
const url = process.env.DATABASE_URL

describe.skipIf(!url)('Cloud workflow template admission', () => {
  let owned: TestDatabase
  let db: Db
  let caller: Principal
  beforeAll(async () => {
    owned = await createTestDatabase(url as string, undefined, { tag: 'wf_templates' })
    db = createDb(owned.pool)
  })
  afterAll(async () => owned?.drop())

  function server(config = cloud) {
    const database = createDb(owned.pool)
    const app = createApp(
      productionAppOptions({
        config,
        db: database,
        auth: { handler: unavailable },
        resolveCaller: async () => ({ ok: true, principal: caller, setCookie: [] }),
        resolveMcpOAuth: unavailable,
        checkDb: unavailable,
        waitlist: { verify: unavailable, remove: unavailable },
        invitationMailLimits: { secret: 'test-only' },
        webhookSettings: { enabled: false },
        webhookQueue: { enqueue: unavailable },
        notify: unavailable,
        notifyAttendeeNoShow: unavailable,
        googleCalendar: undefined,
        microsoftCalendar: undefined,
        zoomConference: undefined,
        enqueueCalendarSync: unavailable,
        enqueueCalendarWritebackRecovery: unavailable,
        mailboxProofQueue: { enqueue: unavailable },
        scimMappingNotices: { enqueue: unavailable },
        enqueueScimInvitation: unavailable,
      }),
    )
    const headers = {
      authorization: 'Bearer hm_template_fixture',
      'content-type': 'application/json',
    }
    const request = async (path: string, body?: object, status = 200) => {
      const res = await app.request(`/api/v1/${path}`, {
        headers,
        ...(body && {
          method: path.startsWith('workflows/') && path !== 'workflows/preview' ? 'PATCH' : 'POST',
          body: JSON.stringify(body),
        }),
      })
      const value = await res.json()
      expect(res.status, path).toBe(status)
      if (status >= 400) expect(JSON.stringify(value)).not.toContain('专用')
      return value
    }
    const mcp = async (name: string, args: object) => {
      const res = await app.request('/mcp', {
        method: 'POST',
        headers: { ...headers, accept: 'application/json, text/event-stream' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name, arguments: args },
        }),
      })
      const text = await res.text()
      const data = text.split('\n').find((line) => line.startsWith('data: '))
      const result = JSON.parse(data ? data.slice(6) : text).result
      return JSON.parse(result.content[0].text)
    }
    const discover = async (expected: boolean) => {
      expect(await request(`organizations/${caller.organization.id}/entitlements`)).toMatchObject({
        features: { 'mail.hostNotes': false, 'mail.templates': expected },
      })
    }
    return { app, request, mcp, discover }
  }
  it('keeps private recipient actions available during Cloud rollback', async () => {
    const { app } = server({ ...cloud, CLOUD_WORKFLOW_TEMPLATES_ENABLED: false })
    for (const action of ['stop', 'report']) {
      const page = await app.request(`/booking/host-mail/${action}`)
      expect(page.status).toBe(200)
      expect(page.headers.get('referrer-policy')).toBe('no-referrer')
      expect(page.headers.get('cache-control')).toBe('no-store')
      expect(page.headers.has('set-cookie')).toBe(false)
      expect(await page.text()).toContain('data-activated="false"')
    }
  })
  async function fixture(teamSpace = false) {
    const user = await createTestUser(db)
    const admin = await createTestUser(db)
    const member = await createTestUser(db)
    const team = await createTestTeam(db, [
      { user, role: 'owner' },
      { user: admin, role: 'admin' },
      { user: member, role: 'member' },
    ])
    if (teamSpace) {
      for (const principal of [team.as(user), team.as(admin), team.as(member)]) {
        if (principal.kind !== 'api_key') throw new Error('Expected team key')
        await db
          .insertInto('auth.apikey')
          .values({
            id: principal.apiKeyId,
            configId: 'default',
            referenceId: principal.user.id,
            key: randomUUID(),
            createdAt: new Date(),
            updatedAt: new Date(),
            metadata: JSON.stringify({ scope: 'full', organizationId: team.id }),
            enabled: true,
            rateLimitEnabled: false,
          })
          .execute()
      }
    }
    caller = teamSpace ? team.as(user) : user.principal
    const id = caller.organization.id
    const draft = {
      owner: teamSpace ? { kind: 'team', id } : { kind: 'personal', id: user.id },
      name: 'Cloud pilot',
      scope: { type: 'all_event_types' },
      trigger: { type: 'before_start', offsetMinutes: 45 },
      actions: [custom],
    }
    const create = { ...draft, idempotencyKey: randomUUID() }
    let revision = 0
    const set = async (
      plan: 'free' | 'pro' | 'team' | null,
      overrides: Record<string, false> = {},
    ) => {
      const result = await operateEntitlements(db, cloud, false, id, {
        action: 'write',
        expectedRevision: revision,
        actor: 'operator',
        reason: 'test',
        change: plan ? { action: 'set', plan, overrides } : { action: 'clear' },
      })
      revision = result.policy.revision
    }
    const approve = () =>
      db
        .insertInto('host_mail_scopes')
        .values({ organization_id: id, pilot_approved: true })
        .execute()
    return { user, admin, member, team, id, draft, create, set, approve }
  }

  it('requires an assigned grant even on replay and preview, and fences old approvals on loss', async () => {
    const { id, draft, create, set, approve } = await fixture()
    const { request, discover, mcp } = server()
    await approve()
    for (const plan of [undefined, 'free'] as const) {
      if (plan) await set(plan)
      await discover(false)
      expect(await request('workflows', create, 403)).toEqual(denied)
      expect(await mcp('preview_workflow', draft)).toEqual(denied)
    }
    await set('pro')
    await discover(true)
    const preview = await request('workflows/preview', { ...draft, example: { locale: 'zh-CN' } })
    expect(preview).toMatchObject({
      emails: [
        {
          subject: '[预约主持人] 专用主题',
          contentSource: 'custom',
          text: expect.stringContaining('退订此组织的主持人消息'),
          html: expect.stringContaining('举报滥用'),
        },
      ],
    })
    expect(JSON.stringify(preview)).not.toMatch(/https?:|href=|#token/)
    const unsafe = {
      ...custom,
      content: { ...custom.content, en: { subject: 'Private', body: 'pay [dot] example' } },
    }
    expect(await request('workflows', { ...create, actions: [unsafe] }, 400)).toMatchObject(invalid)
    expect(await mcp('preview_workflow', { ...draft, actions: [unsafe] })).toMatchObject(invalid)
    const expanded = {
      ...custom,
      content: { en: { subject: 'Private', body: '{{booking.start}}'.repeat(120) } },
    }
    expect(
      await request('workflows/preview', { ...draft, actions: [expanded] }, 400),
    ).toMatchObject(invalid)
    const saved = Workflow.parse(await request('workflows', { ...create, enabled: true }, 201))
    const path = `workflows/${saved.id}`
    expect(await request('workflows', { ...create, enabled: true }, 201)).toEqual(saved)
    const malformed = {
      ...custom,
      content: { 'zh-CN': { ...custom.content['zh-CN'], subject: '专用主题\n' } },
    }
    expect(
      await request('workflows', { ...create, enabled: true, actions: [malformed] }, 400),
    ).toMatchObject(invalid)
    const off = server({ ...cloud, CLOUD_WORKFLOW_TEMPLATES_ENABLED: false })
    await off.discover(false)
    expect(await off.request('workflows', { ...create, enabled: true }, 400)).toMatchObject(invalid)
    expect(await off.mcp('preview_workflow', draft)).toMatchObject(invalid)
    for (const restriction of ['mail.templates', 'workflows', null] as const) {
      if (restriction) await set('pro', { [restriction]: false })
      else await set(null)
      await discover(false)
      const error = { ...denied, key: restriction ?? 'mail.templates' }
      expect(await request('workflows', { ...create, enabled: true }, 403)).toEqual(error)
      expect(await request(path, { expectedRevision: 1, name: 'Edited' }, 403)).toEqual(error)
      expect(
        await mcp('update_workflow', { id: saved.id, expectedRevision: 1, enabled: true }),
      ).toEqual(error)
      expect(await request(path, { expectedRevision: 1, enabled: false })).toMatchObject({
        enabled: false,
      })
      await set('pro')
    }
    const scope = await db
      .selectFrom('host_mail_scopes')
      .select(['id', 'generation'])
      .where('organization_id', '=', id)
      .executeTakeFirstOrThrow()
    expect(scope.generation).toBe(4)
    expect(
      await db
        .selectFrom('host_mail_journal')
        .select('generation')
        .where('scope_id', '=', scope.id)
        .where('event', '=', 'grant_loss')
        .orderBy('generation')
        .execute(),
    ).toEqual([{ generation: 2 }, { generation: 3 }, { generation: 4 }])
    expect(
      await db
        .selectFrom('host_mail_provenance')
        .select('organization_generation')
        .where('workflow_id', '=', saved.id)
        .executeTakeFirst(),
    ).toMatchObject({ organization_generation: 1 })
    await set(null)
    expect(await request(path, { expectedRevision: 1, actions: [mail] })).toMatchObject({
      revision: 2,
      actions: [mail],
    })
  })

  it('checks authority before policy, rejects mixed copy and records the author separately from the activator', async () => {
    const { user, admin, member, team, create, draft, set, approve } = await fixture(true)
    const { request, mcp, discover } = server()
    await set('team')
    await discover(false)
    expect(await request('workflows', create, 403)).toEqual(denied)
    caller = team.as(member)
    expect(await request('workflows', create, 404)).toMatchObject({ error: 'workflow_not_found' })
    caller = user.principal
    expect(await request('workflows', create, 404)).toMatchObject({ error: 'workflow_not_found' })
    await approve()
    caller = team.as(admin)
    await discover(true)
    for (const recipients of [['guests'], ['hosts'], ['booker', 'guests'], ['booker', 'hosts']]) {
      const actions = [{ ...custom, recipients }]
      expect(await request('workflows', { ...create, actions }, 400)).toMatchObject(invalid)
      expect(await mcp('preview_workflow', { ...draft, actions })).toMatchObject(invalid)
    }
    const toolResult = await mcp('create_workflow', create)
    expect(toolResult).toMatchObject({ revision: 1 })
    const saved = Workflow.parse(toolResult)
    const path = `workflows/${saved.id}`
    const provenance = () =>
      db
        .selectFrom('host_mail_provenance')
        .selectAll()
        .where('workflow_id', '=', saved.id)
        .orderBy('revision')
        .execute()
    expect(await provenance()).toMatchObject([
      { author_user_id: admin.id, activator_user_id: null },
    ])
    caller = user.principal
    expect(await request(path, { expectedRevision: 1, enabled: true }, 404)).toMatchObject({
      error: 'workflow_not_found',
    })
    caller = team.as(user)
    expect(
      await request(
        path,
        { expectedRevision: 1, actions: [{ ...custom, recipients: ['hosts'] }] },
        400,
      ),
    ).toMatchObject(invalid)
    expect(await request(path, { expectedRevision: 1, enabled: true })).toMatchObject({
      enabled: true,
    })
    expect(await provenance()).toMatchObject([
      {
        author_user_id: admin.id,
        activator_user_id: user.id,
        organization_generation: 1,
        instance_generation: 1,
      },
    ])
    const active = await provenance()
    caller = team.as(admin)
    await request(path, { expectedRevision: 1, enabled: true })
    expect(await provenance()).toEqual(active)
    caller = team.as(user)
    expect(await request(path, { expectedRevision: 1, name: 'Updated' })).toMatchObject({
      revision: 2,
    })
    expect(await provenance()).toMatchObject([
      {},
      { author_user_id: user.id, activator_user_id: null },
    ])
    expect(await request(path, { expectedRevision: 1, enabled: true }, 409)).toMatchObject({
      error: 'workflow_revision_conflict',
    })
    await db
      .updateTable('auth.user')
      .set({ emailVerified: false })
      .where('id', '=', user.id)
      .execute()
    expect(await request(path, { expectedRevision: 2, enabled: true }, 404)).toMatchObject({
      error: 'workflow_not_found',
    })
  })

  it('keeps historical revisions unapproved and fails closed for suspension and unknown safety state', async () => {
    const { id, create, draft, set, approve } = await fixture()
    await approve()
    await set('pro')
    const legacy = await createWorkflow({ db, principal: caller, workflowsEnabled: true }, create)
    const { request, discover } = server()
    const path = `workflows/${legacy.id}`
    expect(await request(path, { expectedRevision: 1, enabled: true }, 400)).toMatchObject(invalid)
    expect(
      await request(path, { expectedRevision: 1, actions: [custom], enabled: true }),
    ).toMatchObject({ revision: 2 })
    await db
      .updateTable('host_mail_scopes')
      .set({ generation: 2, suspended: true })
      .where('organization_id', '=', id)
      .execute()
    await discover(false)
    expect(await request('workflows/preview', draft, 403)).toEqual(denied)
    await sql`ALTER TABLE host_mail_scopes RENAME TO unavailable_scopes`.execute(db)
    try {
      await request(`organizations/${id}/entitlements`, undefined, 503)
      await request('workflows/preview', draft, 503)
      expect(await request(path, { expectedRevision: 2, enabled: false })).toMatchObject({
        enabled: false,
      })
    } finally {
      await sql`ALTER TABLE unavailable_scopes RENAME TO host_mail_scopes`.execute(db)
    }
  })
})
