import { randomBytes, randomUUID } from 'node:crypto'
import { type ApiKeyScope, createAuth, createAuthPool, createCallerResolver } from '@hourmere/auth'
import { createDb, type Db } from '@hourmere/db'
import { createTestDatabase, type TestDatabase } from '@hourmere/db/testing'
import { createFixtures, type Fixtures } from '@hourmere/scheduling/testing'
import type { WebhookView } from '@hourmere/webhooks'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { runCli } from '../../../../tools/cli/src/cli.ts'
import { createApp } from '../app.ts'
import { WebhookDeliveryPage, webhookRoutes } from '../routes/webhooks.ts'
import { productTools } from '../server.ts'
import { mcpEndpoint } from './endpoint.ts'
import { prepareTools } from './tools.ts'
import { webhookTools } from './webhooks.ts'

const publicUrl = 'http://localhost:4185'
const events = [
  'booking.attendee_no_show_changed',
  'booking.cancelled',
  'booking.created',
  'booking.reschedule_request_expired',
  'booking.reschedule_requested',
  'booking.rescheduled',
]
const workflowEvents = [...events, 'workflow.executed']
const input = { url: 'https://hooks.example.com/bookings', events, isActive: false }
const methods = {
  list: 'GET',
  create: 'POST',
  update: 'PATCH',
  delete: 'DELETE',
  'rotate-secret': 'POST',
  'end-secret-grace': 'POST',
  deliveries: 'GET',
} as const
const tools = {
  list: 'list_webhooks',
  create: 'create_webhook',
  update: 'update_webhook',
  delete: 'delete_webhook',
  'rotate-secret': 'rotate_webhook_secret',
  'end-secret-grace': 'end_webhook_secret_grace',
  deliveries: 'list_webhook_deliveries',
} as const
type Action = keyof typeof methods
type Input = { id?: string } & Record<string, unknown>
type Created = { webhook: WebhookView; secret: string }

it('publishes webhook schemas and help for the workflow kind', () => {
  const catalog = prepareTools(webhookTools({ db: {} as Db, enabled: false }))
  const schemaOptions = { target: 'draft-2020-12' } as const
  const knownKinds = expect.arrayContaining(workflowEvents)
  for (const name of [tools.create, tools.update]) {
    const entry = catalog.find(({ tool }) => tool.name === name)
    expect(entry?.tool.description).toContain('workflow.executed while workflows are disabled')
    expect(entry?.tool.description).toContain('workflows_disabled')
    expect(entry?.inputSchema['~standard'].jsonSchema.input(schemaOptions)).toMatchObject({
      properties: { events: { items: { type: 'string', enum: knownKinds } } },
    })
  }
  const list = catalog.find(({ tool }) => tool.name === tools.list)
  expect(list?.tool.description).toContain('Treat Webhook.events as an open enum')
  expect(list?.outputSchema['~standard'].jsonSchema.output(schemaOptions)).toMatchObject({
    properties: {
      data: {
        items: {
          properties: {
            events: {
              description: expect.stringContaining('Open enum'),
              items: { type: 'string', enum: knownKinds },
            },
          },
        },
      },
    },
  })
  const deliveries = catalog.find(({ tool }) => tool.name === tools.deliveries)
  expect(deliveries?.tool.description).toContain('Treat eventType as an open enum')
  expect(deliveries?.inputSchema['~standard'].jsonSchema.input(schemaOptions)).toMatchObject({
    properties: {
      after: { type: 'string', description: expect.stringContaining('nextAfter UUID') },
    },
  })
  expect(deliveries?.outputSchema['~standard'].jsonSchema.output(schemaOptions)).toMatchObject({
    properties: {
      data: {
        items: {
          required: expect.arrayContaining(['bookingId']),
          properties: {
            eventType: {
              description: expect.stringContaining('Open enum'),
              type: 'string',
              enum: knownKinds,
            },
            bookingId: { type: 'string', format: 'uuid' },
          },
        },
      },
    },
  })
  const rotation = catalog.find(({ tool }) => tool.name === tools['rotate-secret'])
  expect(rotation?.inputSchema['~standard'].jsonSchema.input(schemaOptions)).toMatchObject({
    properties: { gracePeriodHours: { type: 'integer', minimum: 0, maximum: 168, default: 0 } },
    required: ['id'],
  })
  expect(rotation?.outputSchema['~standard'].jsonSchema.output(schemaOptions)).toMatchObject({
    required: expect.arrayContaining(['secret', 'graceEndsAt']),
  })
})

describe.skipIf(!process.env.DATABASE_URL)('Webhook REST, MCP and CLI parity', () => {
  let database: TestDatabase
  let db: Db
  let authPool: ReturnType<typeof createAuthPool>
  let auth: ReturnType<typeof createAuth>
  let fixtures: Fixtures
  let app: ReturnType<typeof createApp>

  beforeAll(async () => {
    database = await createTestDatabase(process.env.DATABASE_URL as string)
    db = createDb(database.pool)
    fixtures = createFixtures(db)
    const signup = { mode: 'closed', allowedDomains: [] } as const
    authPool = createAuthPool(database.url, signup)
    auth = createAuth({
      pool: authPool,
      db,
      baseURL: publicUrl,
      secret: randomBytes(32).toString('base64'),
      mailer: {
        send: async () => {
          throw new Error('Mail delivery is forbidden in webhook tests')
        },
      },
      signup,
    })
    app = appWithWebhooks(true)
  })

  afterAll(async () => {
    await authPool?.end()
    await database?.drop()
  })

  function appWithWebhooks(enabled: boolean, now = () => Temporal.Now.instant()) {
    const webhooks = { enabled, encryptionKey: randomBytes(32).toString('base64'), now }
    return createApp({
      checkDb: async () => {},
      authHandler: auth.handler,
      resolveCaller: createCallerResolver({ auth, db }),
      publicUrl,
      routes: [webhookRoutes({ db, ...webhooks })],
      mcp: mcpEndpoint({ tools: productTools({ db, webhooks }) }),
    })
  }

  async function credential(userId: string, organizationId: string, scope: ApiKeyScope = 'full') {
    const { key } = await auth.api.createApiKey({
      body: { userId, metadata: { organizationId, scope } },
    })
    return key
  }

  function rest(
    key: string,
    args?: Input,
    action: Action = args ? 'create' : 'list',
    target = app,
  ) {
    const { id, after, ...changes } = args ?? {}
    let path = '/api/v1/webhooks'
    if (action !== 'list' && action !== 'create') path += `/${id}`
    if (action === 'rotate-secret' || action === 'end-secret-grace' || action === 'deliveries')
      path += `/${action}`
    if (action === 'deliveries' && typeof after === 'string')
      path += `?${new URLSearchParams({ after })}`
    const body =
      action === 'update' || (action === 'rotate-secret' && Object.keys(changes).length)
        ? changes
        : action === 'create'
          ? args
          : undefined
    return target.request(path, {
      method: methods[action],
      headers: {
        authorization: `Bearer ${key}`,
        ...(body && { 'content-type': 'application/json' }),
      },
      ...(body && { body: JSON.stringify(body) }),
    })
  }

  async function mcp(
    key: string,
    body?: Input,
    action: Action = body ? 'create' : 'list',
    target = app,
  ) {
    const response = await target.request('/mcp', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${key}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: tools[action], arguments: body ?? {} },
      }),
    })
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    const text = await response.text()
    const event = text.split('\n').find((line) => line.startsWith('data: '))
    return JSON.parse(event ? event.slice(6) : text).result
  }

  async function cli(
    key: string,
    body?: Input,
    action: Action = body ? 'create' : 'list',
    target = app,
  ) {
    let stdout = ''
    let stderr = ''
    const code = await runCli({
      argv: [
        'webhooks',
        action,
        '--json',
        '--input',
        '-',
        ...(action === 'delete' ? ['--yes'] : []),
      ],
      env: { HOURMERE_URL: publicUrl, HOURMERE_API_KEY: key },
      stdin: (async function* () {
        yield JSON.stringify(body ?? {})
      })(),
      stdout: (value) => {
        stdout += value
      },
      stderr: (value) => {
        stderr += value
      },
      fetch: async (request, init) => target.request(request, init),
    })
    expect((stdout + stderr).includes(key)).toBe(false)
    return { code, stdout, stderr }
  }

  async function expectFailure(
    key: string,
    status: number,
    error: string,
    body?: Input,
    action?: Action,
    target = app,
  ) {
    const result = await mcp(key, body, action, target)
    expect(result.isError).toBe(true)
    const mcpError = JSON.parse(result.content[0].text)
    expect(mcpError).toMatchObject({ error })
    const command = await cli(key, body, action, target)
    expect(command.code).toBe(1)
    expect(command.stdout).toBe('')
    expect(JSON.parse(command.stderr)).toMatchObject({ error })
    const response = await rest(key, body, action, target)
    expect(response.status).toBe(status)
    const restError = await response.json()
    expect(restError).toMatchObject({ error })
    if (status === 403 || status === 404) expect(mcpError).toEqual(restError)
    if (status === 404) expect(restError).toEqual({ error })
  }

  it('creates and lists only within the credential organization, revealing each secret once', async () => {
    const owner = await fixtures.host()
    const admin = await fixtures.host()
    const teamId = await fixtures.organization()
    await fixtures.member(owner.userId, teamId, 'owner')
    await fixtures.member(admin.userId, teamId, 'admin')
    const personalFull = await credential(owner.userId, owner.organizationId)
    const personalRead = await credential(owner.userId, owner.organizationId, 'read')
    const teamFull = await credential(owner.userId, teamId)
    const teamRead = await credential(owner.userId, teamId, 'read')
    const adminFull = await credential(admin.userId, teamId)

    const restCreated = await rest(personalFull, input)
    expect(restCreated.status).toBe(201)
    const personal = (await restCreated.json()) as Created
    const mcpCreated = await mcp(teamFull, input)
    expect(mcpCreated.isError).toBeFalsy()
    const team = mcpCreated.structuredContent as Created
    const cliCreated = await cli(adminFull, input)
    expect(cliCreated.code).toBe(0)
    const forAdmin = JSON.parse(cliCreated.stdout) as Created
    expect(cliCreated.stderr.includes(forAdmin.secret)).toBe(false)
    expect(cliCreated.stderr).toBe('')

    const secrets = [personal.secret, team.secret, forAdmin.secret]
    expect(secrets.every((secret) => typeof secret === 'string' && secret.length > 0)).toBe(true)
    expect(new Set(secrets).size).toBe(3)
    expect(personal.webhook.organizationId).toBe(owner.organizationId)
    expect(team.webhook.organizationId).toBe(teamId)
    expect(forAdmin.webhook.organizationId).toBe(teamId)
    for (const result of [personal, team, forAdmin]) expect(result.webhook).toMatchObject(input)

    await expectFailure(personalFull, 400, 'invalid_request', { ...input, organizationId: teamId })
    for (const [key, webhooks] of [
      [personalFull, [personal.webhook]],
      [personalRead, [personal.webhook]],
      [teamFull, [team.webhook, forAdmin.webhook]],
      [teamRead, [team.webhook, forAdmin.webhook]],
    ] as const) {
      const response = await rest(key)
      expect(response.status).toBe(200)
      const listed = await response.text()
      const mcpList = await mcp(key)
      const cliList = await cli(key)
      expect(cliList.code).toBe(0)
      expect(mcpList.isError).toBeFalsy()
      const outputs = listed + JSON.stringify(mcpList) + cliList.stdout + cliList.stderr
      expect(secrets.some((secret) => outputs.includes(secret))).toBe(false)
      expect(JSON.parse(listed)).toEqual(
        [...webhooks].sort((left, right) => left.id.localeCompare(right.id)),
      )
      expect(mcpList.structuredContent).toEqual({ data: JSON.parse(listed) })
      expect(JSON.parse(cliList.stdout)).toEqual({ data: JSON.parse(listed) })
    }
  })

  it('denies scoped writes and rechecks a demoted team admin on both operations', async () => {
    const host = await fixtures.host()
    const teamId = await fixtures.organization()
    await fixtures.member(host.userId, teamId, 'admin')
    const full = await credential(host.userId, teamId)
    const read = await credential(host.userId, teamId, 'read')
    const bookings = await credential(host.userId, teamId, 'bookings')
    await expectFailure(read, 403, 'insufficient_scope', input)
    await expectFailure(bookings, 403, 'insufficient_scope', input)
    await expectFailure(bookings, 403, 'insufficient_scope')
    expect((await mcp(full)).structuredContent).toEqual({ data: [] })
    await db
      .updateTable('auth.member')
      .set({ role: 'member' })
      .where('organizationId', '=', teamId)
      .where('userId', '=', host.userId)
      .execute()
    await expectFailure(full, 403, 'insufficient_role', input)
    await expectFailure(full, 403, 'insufficient_role')
    await expectFailure(read, 403, 'insufficient_role')
    const rows = await db
      .selectFrom('webhooks')
      .select('id')
      .where('organization_id', '=', teamId)
      .execute()
    expect(rows).toEqual([])
  })

  it('preserves webhook validation codes and rejects new workflow subscriptions before the webhook opt-in check', async () => {
    const host = await fixtures.host()
    const key = await credential(host.userId, host.organizationId)
    await expectFailure(key, 400, 'invalid_webhook', { ...input, events: [] })
    await expectFailure(key, 400, 'invalid_request', { ...input, oneTimeToken: 'unused' })
    const workflow = { ...input, events: workflowEvents }
    await expectFailure(key, 404, 'workflows_disabled', workflow)
    const disabled = appWithWebhooks(false)
    await expectFailure(key, 404, 'workflows_disabled', workflow, 'create', disabled)
    await expectFailure(key, 409, 'webhooks_disabled', input, 'create', disabled)
    expect((await mcp(key)).structuredContent).toEqual({ data: [] })
  })

  it('lists and preserves an existing workflow kind and lets its owner remove it', async () => {
    const owner = await fixtures.host()
    const other = await fixtures.host()
    const full = await credential(owner.userId, owner.organizationId)
    const read = await credential(owner.userId, owner.organizationId, 'read')
    const foreign = await credential(other.userId, other.organizationId)
    const response = await rest(full, input)
    expect(response.status).toBe(201)
    const { webhook } = (await response.json()) as Created
    const { id } = webhook
    const workflow = { id, events: workflowEvents }

    await expectFailure(read, 403, 'insufficient_scope', workflow, 'update')
    await expectFailure(foreign, 404, 'webhook_not_found', workflow, 'update')
    await expectFailure(full, 404, 'workflows_disabled', workflow, 'update')
    expect(await (await rest(read)).json()).toEqual([webhook])

    // An endpoint saved by a build with workflows enabled can outlive that build.
    await db.updateTable('webhooks').set({ events: workflowEvents }).where('id', '=', id).execute()
    const expected = { data: [{ ...webhook, events: workflowEvents }] }
    expect((await mcp(read)).structuredContent).toEqual(expected)
    const listed = await cli(read)
    expect(listed.code).toBe(0)
    expect(listed.stderr).toBe('')
    expect(JSON.parse(listed.stdout)).toEqual(expected)

    const kept = await mcp(full, workflow, 'update')
    expect(kept.isError).toBeFalsy()
    expect(kept.structuredContent).toMatchObject(workflow)
    const removed = await cli(full, { id, events }, 'update')
    expect(removed.code).toBe(0)
    expect(removed.stderr).toBe('')
    expect(JSON.parse(removed.stdout)).toMatchObject({ id, events })
    await expectFailure(full, 404, 'workflows_disabled', workflow, 'update')
  })

  it('updates subscriptions and pauses or resumes without changing the destination, then deletes', async () => {
    const owner = await fixtures.host()
    const admin = await fixtures.host()
    const teamId = await fixtures.organization()
    await fixtures.member(owner.userId, teamId, 'owner')
    await fixtures.member(admin.userId, teamId, 'admin')
    const ownerKey = await credential(owner.userId, teamId)
    const adminKey = await credential(admin.userId, teamId)
    const personalKey = await credential(owner.userId, owner.organizationId)
    const created = (await (
      await rest(ownerKey, { ...input, events: ['booking.created'] })
    ).json()) as Created
    const personal = (await (await rest(personalKey, input)).json()) as Created
    const { id } = created.webhook

    await expectFailure(
      ownerKey,
      400,
      'invalid_request',
      { id, url: 'https://replacement.example.test' },
      'update',
    )
    await expectFailure(ownerKey, 400, 'invalid_webhook', { id }, 'update')

    const edited = await mcp(adminKey, { id, events }, 'update')
    expect(edited.isError).toBeFalsy()
    expect(edited.structuredContent).toMatchObject({
      id,
      url: input.url,
      events,
      isActive: false,
    })
    expect(JSON.stringify(edited).includes(created.secret)).toBe(false)
    expect(await (await rest(ownerKey)).json()).toEqual([edited.structuredContent])

    const resumed = await cli(ownerKey, { id, isActive: true }, 'update')
    expect(resumed.code).toBe(0)
    expect(resumed.stderr).toBe('')
    expect(resumed.stdout.includes(created.secret)).toBe(false)
    expect(JSON.parse(resumed.stdout)).toMatchObject({
      id,
      url: input.url,
      events,
      isActive: true,
    })
    const paused = await rest(adminKey, { id, isActive: false }, 'update')
    expect(paused.status).toBe(200)
    expect(await paused.json()).toMatchObject({
      id,
      url: input.url,
      events,
      isActive: false,
    })

    expect((await mcp(adminKey, { id }, 'delete')).structuredContent).toEqual({ deleted: true })
    expect(await (await rest(ownerKey)).json()).toEqual([])
    await expectFailure(ownerKey, 404, 'webhook_not_found', { id }, 'delete')
    const deleted = await cli(personalKey, { id: personal.webhook.id }, 'delete')
    expect(deleted.code).toBe(0)
    expect(deleted.stderr).toBe('')
    expect(JSON.parse(deleted.stdout)).toEqual({ deleted: true })
    expect(await (await rest(personalKey)).json()).toEqual([])
  })

  it('requires full scope and current admin authority for writes, with uniform organization isolation', async () => {
    const host = await fixtures.host()
    const teamId = await fixtures.organization()
    await fixtures.member(host.userId, teamId, 'admin')
    const full = await credential(host.userId, teamId)
    const read = await credential(host.userId, teamId, 'read')
    const bookings = await credential(host.userId, teamId, 'bookings')
    const personal = await credential(host.userId, host.organizationId)
    const created = (await (await rest(full, input)).json()) as Created
    const { id } = created.webhook

    for (const action of ['update', 'delete'] as const) {
      const args = (target: string) => ({
        id: target,
        ...(action === 'update' && { isActive: true }),
      })
      for (const key of [read, bookings])
        await expectFailure(key, 403, 'insufficient_scope', args(id), action)
      for (const target of [id, randomUUID(), 'malformed'])
        await expectFailure(personal, 404, 'webhook_not_found', args(target), action)
    }

    await db
      .updateTable('auth.member')
      .set({ role: 'member' })
      .where('organizationId', '=', teamId)
      .where('userId', '=', host.userId)
      .execute()
    await expectFailure(full, 403, 'insufficient_role', { id, isActive: true }, 'update')
    await expectFailure(full, 403, 'insufficient_role', { id }, 'delete')
    const row = await db
      .selectFrom('webhooks')
      .select('is_active')
      .where('id', '=', id)
      .executeTakeFirst()
    expect(row).toEqual({ is_active: false })
  })

  it('returns each rotated secret only from the successful rotation response', async () => {
    const owner = await fixtures.host()
    const admin = await fixtures.host()
    const teamId = await fixtures.organization()
    await fixtures.member(owner.userId, teamId, 'owner')
    await fixtures.member(admin.userId, teamId, 'admin')
    const ownerKey = await credential(owner.userId, teamId)
    const adminKey = await credential(admin.userId, teamId)
    const readKey = await credential(admin.userId, teamId, 'read')
    const created = (await (await rest(ownerKey, input)).json()) as Created
    const args = { id: created.webhook.id }
    const grace = () =>
      db
        .selectFrom('webhook_secret_graces')
        .select('expires_at')
        .where('webhook_id', '=', args.id)
        .executeTakeFirst()

    const startedAt = Temporal.Now.instant().epochMilliseconds
    const response = await rest(ownerKey, { ...args, gracePeriodHours: 24 }, 'rotate-secret')
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    const restRotation = (await response.json()) as { secret: string; graceEndsAt: string }
    expect((await grace())?.expires_at.toISOString()).toBe(restRotation.graceEndsAt)
    const ended = await rest(ownerKey, args, 'end-secret-grace')
    expect(ended.status).toBe(204)
    expect(await ended.text()).toBe('')
    expect(await grace()).toBeUndefined()

    const mcpRotation = await mcp(adminKey, { ...args, gracePeriodHours: 1 }, 'rotate-secret')
    expect(mcpRotation.isError).toBeFalsy()
    expect((await grace())?.expires_at.toISOString()).toBe(
      mcpRotation.structuredContent.graceEndsAt,
    )
    const mcpEnd = await mcp(adminKey, args, 'end-secret-grace')
    expect(mcpEnd.isError).toBeFalsy()
    expect(mcpEnd.structuredContent).toEqual({ ended: true })
    expect(await grace()).toBeUndefined()

    const cliRotation = await cli(adminKey, { ...args, gracePeriodHours: 2 }, 'rotate-secret')
    expect(cliRotation.code).toBe(0)
    expect(cliRotation.stderr === '').toBe(true)
    const cliRotated = JSON.parse(cliRotation.stdout)
    expect((await grace())?.expires_at.toISOString()).toBe(cliRotated.graceEndsAt)
    const cliEnd = await cli(adminKey, args, 'end-secret-grace')
    expect(cliEnd.code).toBe(0)
    expect(JSON.parse(cliEnd.stdout)).toEqual({ ended: true })
    expect(cliEnd.stderr).toBe('')
    expect(await grace()).toBeUndefined()

    const mcpImmediate = await mcp(adminKey, args, 'rotate-secret')
    expect(mcpImmediate.isError).toBeFalsy()
    expect(await grace()).toBeUndefined()
    const cliImmediate = await cli(adminKey, args, 'rotate-secret')
    expect(cliImmediate.code).toBe(0)
    expect(await grace()).toBeUndefined()

    const finishedAt = Temporal.Now.instant().epochMilliseconds
    const rotations = [
      [restRotation, 24],
      [mcpRotation.structuredContent, 1],
      [cliRotated, 2],
      [mcpImmediate.structuredContent, 0],
      [JSON.parse(cliImmediate.stdout), 0],
    ] as const
    const seen = new Set([created.secret])
    for (const [rotation, hours] of rotations) {
      expect(Object.keys(rotation).sort()).toEqual(['graceEndsAt', 'secret'])
      const expiry = Temporal.Instant.from(rotation.graceEndsAt).epochMilliseconds
      expect(expiry).toBeGreaterThanOrEqual(startedAt + hours * 3_600_000)
      expect(expiry).toBeLessThanOrEqual(finishedAt + hours * 3_600_000)
      expect(typeof rotation.secret === 'string' && rotation.secret.startsWith('whsec_')).toBe(true)
      expect(seen.has(rotation.secret)).toBe(false)
      seen.add(rotation.secret)
    }
    const reads = [
      JSON.stringify(mcpEnd),
      cliEnd.stdout,
      cliEnd.stderr,
      await (await rest(readKey)).text(),
      JSON.stringify(await mcp(readKey)),
      (await cli(readKey)).stdout,
      await (await rest(readKey, args, 'deliveries')).text(),
      JSON.stringify(await mcp(readKey, args, 'deliveries')),
      (await cli(readKey, args, 'deliveries')).stdout,
    ]
    expect([...seen].every((secret) => reads.every((read) => !read.includes(secret)))).toBe(true)
  })

  it('keeps both signing secrets out of active-grace responses, errors and diagnostics', async () => {
    const host = await fixtures.host()
    const key = await credential(host.userId, host.organizationId)
    const requestLog = vi.spyOn(console, 'log').mockImplementation(() => {})
    const warningLog = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {})
    let failure: Error | undefined
    const target = appWithWebhooks(true, () => {
      if (failure) throw failure
      return Temporal.Now.instant()
    })
    try {
      const created = await rest(key, input, 'create', target)
      expect(created.status).toBe(201)
      const { webhook, secret: previous } = (await created.json()) as Created
      const args = { id: webhook.id, gracePeriodHours: 1 }
      const rotated = await rest(key, args, 'rotate-secret', target)
      expect(rotated.status).toBe(200)
      const { secret: current } = (await rotated.json()) as { secret: string }
      const containsSecret = (text: string) =>
        [previous, current].some((secret) => text.includes(secret))

      const listed = await rest(key, undefined, 'list', target)
      expect(listed.status).toBe(200)
      const listText = await listed.text()
      expect(JSON.parse(listText)[0]?.id === args.id).toBe(true)
      const toolList = await mcp(key, undefined, 'list', target)
      expect(toolList.isError).toBeFalsy()
      const cliList = await cli(key, undefined, 'list', target)
      expect(cliList.code).toBe(0)

      // Strict schemas can echo unknown keys in validation errors.
      const invalid = { ...args, [previous]: true, [current]: true }
      const refused = await rest(key, invalid, 'rotate-secret', target)
      expect(refused.status).toBe(400)
      const refusalText = await refused.text()
      expect(JSON.parse(refusalText).error === 'invalid_request').toBe(true)
      const toolError = await mcp(key, invalid, 'rotate-secret', target)
      expect(toolError.isError).toBe(true)
      expect(JSON.parse(toolError.content[0].text).error === 'invalid_request').toBe(true)
      const cliError = await cli(key, invalid, 'rotate-secret', target)
      expect(cliError.code).toBe(1)
      expect(cliError.stdout === '').toBe(true)
      expect(JSON.parse(cliError.stderr).error === 'invalid_request').toBe(true)

      const missing = await rest(key, { id: previous }, 'deliveries', target)
      expect(missing.status).toBe(404)
      const missingText = await missing.text()
      expect(JSON.parse(missingText).error === 'webhook_not_found').toBe(true)

      failure = new Error(`Injected webhook dependency failure ${previous} ${current}`)
      const failed = await rest(key, args, 'rotate-secret', target)
      expect(failed.status).toBe(500)
      const failedText = await failed.text()
      expect(JSON.parse(failedText).error === 'internal_error').toBe(true)
      const diagnostics = errorLog.mock.calls.flat().join(' ')
      expect(diagnostics.includes('Injected webhook dependency failure')).toBe(true)
      errorLog.mockClear()
      const failedTool = await mcp(key, args, 'rotate-secret', target)
      expect(failedTool.isError).toBe(true)
      const toolErrorText = failedTool.content[0].text
      expect(JSON.parse(toolErrorText).error === 'internal_error').toBe(true)
      const toolDiagnostics = errorLog.mock.calls.flat().join(' ')
      expect(toolDiagnostics.includes('[private request diagnostic omitted]')).toBe(true)
      expect({
        endpointLists: containsSecret(
          listText + JSON.stringify(toolList) + cliList.stdout + cliList.stderr,
        ),
        restValidation: containsSecret(refusalText),
        mcpValidation: containsSecret(JSON.stringify(toolError)),
        cliValidation: containsSecret(cliError.stderr),
        restErrors: containsSecret(missingText + failedText),
        mcpErrors: containsSecret(toolErrorText),
        requestLog: containsSecret(requestLog.mock.calls.flat().join(' ')),
        errorDiagnostics: containsSecret(diagnostics + warningLog.mock.calls.flat().join(' ')),
        mcpDiagnostics: containsSecret(toolDiagnostics),
      }).toEqual({
        endpointLists: false,
        restValidation: false,
        mcpValidation: false,
        cliValidation: false,
        restErrors: false,
        mcpErrors: false,
        requestLog: false,
        errorDiagnostics: false,
        mcpDiagnostics: false,
      })
    } finally {
      for (const logger of [requestLog, warningLog, errorLog]) logger.mockRestore()
    }
  })

  it('enforces current authority and gives the same webhook error for missing and foreign ids', async () => {
    const host = await fixtures.host()
    const teamId = await fixtures.organization()
    await fixtures.member(host.userId, teamId, 'admin')
    const full = await credential(host.userId, teamId)
    const read = await credential(host.userId, teamId, 'read')
    const bookings = await credential(host.userId, teamId, 'bookings')
    const foreign = await credential(host.userId, host.organizationId)
    const created = (await (await rest(full, input)).json()) as Created
    const { id } = created.webhook
    expect((await rest(full, { id, gracePeriodHours: 1 }, 'rotate-secret')).status).toBe(200)

    for (const key of [read, bookings]) {
      await expectFailure(key, 403, 'insufficient_scope', { id }, 'rotate-secret')
      await expectFailure(key, 403, 'insufficient_scope', { id }, 'end-secret-grace')
    }
    await expectFailure(bookings, 403, 'insufficient_scope', { id }, 'deliveries')
    for (const target of [id, randomUUID(), 'malformed']) {
      await expectFailure(foreign, 404, 'webhook_not_found', { id: target }, 'rotate-secret')
      await expectFailure(foreign, 404, 'webhook_not_found', { id: target }, 'end-secret-grace')
      await expectFailure(
        foreign,
        404,
        'webhook_not_found',
        { id: target, after: 'bad-cursor' },
        'deliveries',
      )
    }
    await expectFailure(foreign, 404, 'webhook_not_found', { id }, 'deliveries')

    await db
      .updateTable('auth.member')
      .set({ role: 'member' })
      .where('organizationId', '=', teamId)
      .where('userId', '=', host.userId)
      .execute()
    await expectFailure(full, 403, 'insufficient_role', { id }, 'rotate-secret')
    await expectFailure(full, 403, 'insufficient_role', { id }, 'end-secret-grace')
    for (const key of [full, read])
      await expectFailure(key, 403, 'insufficient_role', { id }, 'deliveries')

    const grace = await db
      .selectFrom('webhook_secret_graces')
      .select('webhook_id')
      .where('webhook_id', '=', id)
      .executeTakeFirst()
    expect(grace?.webhook_id).toBe(id)
    const changes = await db
      .selectFrom('audit_events')
      .select('action')
      .where('target_id', '=', id)
      .where('action', 'in', ['webhook.secret_rotated', 'webhook.secret_grace_ended'])
      .execute()
    expect(changes).toEqual([{ action: 'webhook.secret_rotated' }])
  })

  it('pages only retained delivery metadata and keeps cursor bounds inside the endpoint', async () => {
    const host = await fixtures.host()
    const other = await fixtures.host()
    const full = await credential(host.userId, host.organizationId)
    const read = await credential(host.userId, host.organizationId, 'read')
    const foreign = await credential(other.userId, other.organizationId)
    async function endpoint(key: string) {
      return ((await (await rest(key, input)).json()) as Created).webhook.id
    }
    const id = await endpoint(full)
    const siblingId = await endpoint(full)
    const foreignId = await endpoint(foreign)
    const bookingId = await fixtures.booking(
      host.organizationId,
      [host.userId],
      '2026-11-21T09:00Z',
      '2026-11-21T09:30Z',
    )
    const foreignBookingId = await fixtures.booking(
      other.organizationId,
      [other.userId],
      '2026-11-21T09:00Z',
      '2026-11-21T09:30Z',
    )
    const now = new Date()
    function deliveryRow(webhookId: string, organizationId: string, booking: string) {
      return {
        id: randomUUID(),
        webhook_id: webhookId,
        organization_id: organizationId,
        booking_id: booking,
        request_id: randomUUID(),
        event_id: randomUUID(),
        event_type: 'booking.reschedule_requested',
        status: 'failed',
        attempts: 2,
        http_status: 503,
        last_error: 'http_error',
        last_attempt_at: now,
        created_at: now,
        payload: JSON.stringify({ body: 'synthetic private payload', signature: 'synthetic' }),
      }
    }
    const rows = Array.from({ length: 52 }, () => deliveryRow(id, host.organizationId, bookingId))
    const foreignRow = deliveryRow(foreignId, other.organizationId, foreignBookingId)
    await db
      .insertInto('webhook_deliveries')
      .values([
        ...rows,
        { ...deliveryRow(id, host.organizationId, bookingId), created_at: new Date(0) },
        deliveryRow(siblingId, host.organizationId, bookingId),
        foreignRow,
      ])
      .execute()
    const expected = rows
      .sort((left, right) => right.id.localeCompare(left.id))
      .map((row) => ({
        id: row.id,
        eventId: row.event_id,
        eventType: row.event_type,
        bookingId,
        status: row.status,
        attempts: row.attempts,
        httpStatus: row.http_status,
        lastError: row.last_error,
        createdAt: now.toISOString(),
        lastAttemptAt: now.toISOString(),
        deliveredAt: null,
      }))

    async function page(key: string, args: Input) {
      const response = await rest(key, args, 'deliveries')
      expect(response.status).toBe(200)
      const result = await response.json()
      const tool = await mcp(key, args, 'deliveries')
      expect(tool.isError).toBeFalsy()
      expect(tool.structuredContent).toEqual(result)
      const command = await cli(key, args, 'deliveries')
      expect(command.code).toBe(0)
      expect(command.stderr).toBe('')
      expect(JSON.parse(command.stdout)).toEqual(result)
      return result
    }

    const first = await page(read, { id })
    expect(first).toEqual({ data: expected.slice(0, 50), nextAfter: expected[49]?.id })
    const { nextAfter } = WebhookDeliveryPage.parse(first)
    expect(await page(full, { id, after: nextAfter })).toEqual({
      data: expected.slice(50),
      nextAfter: null,
    })
    const belowForeign = expected.filter((row) => row.id < foreignRow.id)
    expect(await page(read, { id, after: foreignRow.id })).toEqual({
      data: belowForeign.slice(0, 50),
      nextAfter: belowForeign.length > 50 ? belowForeign[49]?.id : null,
    })
    await expectFailure(read, 400, 'invalid_cursor', { id, after: 'bad-cursor' }, 'deliveries')
    const offset = { id, offset: 100_000 }
    const tool = await mcp(read, offset, 'deliveries')
    expect(tool.isError).toBe(true)
    expect(JSON.parse(tool.content[0].text)).toMatchObject({ error: 'invalid_request' })
    const command = await cli(read, offset, 'deliveries')
    expect(command.code).toBe(1)
    expect(JSON.parse(command.stderr)).toMatchObject({ error: 'invalid_request' })
    const ignoredOffset = await app.request(`/api/v1/webhooks/${id}/deliveries?offset=100000`, {
      headers: { authorization: `Bearer ${read}` },
    })
    expect(ignoredOffset.status).toBe(200)
    expect(await ignoredOffset.json()).toEqual(first)
  })
})
