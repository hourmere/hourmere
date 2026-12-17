import { createHash, randomUUID } from 'node:crypto'
import { createDb, type Db } from '@hourmere/db'
import { createTestDatabase, type TestDatabase } from '@hourmere/db/testing'
import { createJobs } from '@hourmere/jobs'
import type { MailMessage } from '@hourmere/mail'
import {
  createSchedule,
  getProfile,
  getPublicBranding,
  getPublicBrandLogo,
  getPublicHost,
  putProfile,
} from '@hourmere/scheduling'
import {
  createFixtures,
  createTestTeam,
  createTestUser,
  type TestUser,
} from '@hourmere/scheduling/testing'
import { sql } from 'kysely'
import sharp from 'sharp'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  type AccountDeletionDeps,
  cancelDeletion,
  challengeDeletion,
  challengeRecovery,
  confirmDeletion,
  deletionPreview,
} from './account-deletion.ts'
import { accountDeletionMailJob, type DeletionQueue } from './account-deletion-mail.ts'
import { createApp } from './app.ts'
import { loadConfig } from './config.ts'
import { accountDeletionRoutes } from './routes/account-deletion.ts'

const url = process.env.DATABASE_URL
const publicUrl = 'https://delete.example.test'
const secret = randomUUID()
const path = '/api/v1/account/deletion'
type Notice = Parameters<DeletionQueue['enqueue']>[1]

it('defaults off and only accepts an explicit boolean switch', () => {
  const config = { DATABASE_URL: 'postgres://localhost/test', BETTER_AUTH_SECRET: secret }
  expect(loadConfig(config).ACCOUNT_DELETION_ENABLED).toBe(false)
  expect(loadConfig({ ...config, ACCOUNT_DELETION_ENABLED: 'true' }).ACCOUNT_DELETION_ENABLED).toBe(
    true,
  )
  expect(() => loadConfig({ ...config, ACCOUNT_DELETION_ENABLED: 'yes' })).toThrow()
})

describe.skipIf(!url)('account deletion', () => {
  let owned: TestDatabase,
    db: Db,
    queue: DeletionQueue & { stop(): Promise<void> },
    job: ReturnType<typeof accountDeletionMailJob>
  const sent: MailMessage[] = []
  beforeAll(async () => {
    owned = await createTestDatabase(url as string)
    db = createDb(owned.pool)
    job = accountDeletionMailJob(
      db,
      secret,
      {
        async send(m) {
          sent.push(m)
        },
      },
      true,
    )
    const jobs = createJobs({
      connectionString: owned.url,
      definitions: [job],
      migrate: true,
      work: false,
      maxConnections: 2,
    })
    await jobs.start()
    queue = jobs
  })
  afterAll(async () => {
    try {
      await queue?.stop()
    } finally {
      await owned?.drop()
    }
  })

  async function fixture(user: TestUser | undefined = undefined) {
    const who = user ?? (await createTestUser(db))
    const session = await db
      .insertInto('auth.session')
      .values({
        userId: who.id,
        expiresAt: new Date(Date.now() + 3600000),
        updatedAt: new Date(),
        token: randomUUID(),
      })
      .returning(['id', 'userId', 'token'])
      .executeTakeFirstOrThrow()
    const headers = new Headers({
      origin: publicUrl,
      cookie: `better-auth.session_token=${session.token}`,
    })
    const deps: AccountDeletionDeps = {
      db,
      secret,
      queue,
      publicUrl,
      transferEnabled: true,
      readSession: async (h) =>
        db
          .selectFrom('auth.session')
          .select(['id', 'userId'])
          .where('token', '=', h.get('cookie')?.split('=')[1] ?? '')
          .executeTakeFirst(),
      notify: vi.fn(async () => {}),
    }
    const app = createApp({
      publicUrl,
      checkDb: async () => {},
      authHandler: async () => new Response(null, { status: 404 }),
      resolveCaller: async () => ({ ok: false, error: 'unauthorized', setCookie: [] }),
      routes: [accountDeletionRoutes(deps)],
    })
    const post = (route: string, data: unknown, extra: Record<string, string> = {}) =>
      app.request(path + route, {
        method: 'POST',
        headers: { ...Object.fromEntries(headers), 'content-type': 'application/json', ...extra },
        body: JSON.stringify(data),
      })
    const preview = () => deletionPreview(deps, headers)
    const challenge = async () => {
      const { revision } = await preview()
      await challengeDeletion(deps, headers, revision)
      const code = await readCode(who.id, 'request')
      return { revision, code, confirm: true }
    }
    const confirm = ({ revision, code }: { revision: string; code: string }) =>
      confirmDeletion(deps, headers, revision, code)
    return { who, session, headers, deps, app, post, preview, challenge, confirm }
  }
  async function readCode(userId: string, action: string) {
    const {
      rows: [notice],
    } = await owned.pool.query<{ data: Notice }>(
      `
    SELECT data FROM pgboss.job j JOIN deletion_proofs p ON j.data->>'id'=p.id::text
    WHERE j.name='account-deletion-email' AND p.user_id=$1 AND p.action=$2 ORDER BY p.issued_at DESC LIMIT 1`,
      [userId, action],
    )
    if (!notice) throw new Error('No challenge enqueued')
    const index = sent.length
    await job.handler(notice.data, {
      id: randomUUID(),
      attempt: 1,
      signal: AbortSignal.timeout(5000),
    })
    const mail = sent[index]
    expect(mail?.sensitive).toBe(true)
    return mail?.text.split('\n').at(-1) ?? ''
  }

  it('binds mailbox proof to the browser, actor, action, session and preview, and consumes it only with the write', async () => {
    const a = await fixture()
    const proof = await a.challenge()
    const other = await fixture(a.who)
    expect((await other.post('', proof)).status).toBe(403)
    for (const extra of [
      { origin: 'https://other.example.test' },
      { authorization: 'Bearer hm_example' },
      { authorization: 'Bearer oauth' },
    ] as Record<string, string>[])
      expect((await a.post('', proof, extra)).status).toBe(403)
    expect((await a.post('', { ...proof, target: other.who.id })).status).toBe(400)
    expect((await a.post('/cancel', { code: proof.code, confirm: true })).status).toBe(403)
    expect((await a.post('', { ...proof, revision: '0'.repeat(64) })).status).toBe(403)
    const { deps, headers } = a
    const original = deps.queue
    deps.queue = { enqueue: async () => null }
    await expect(a.confirm(proof)).rejects.toThrow('Could not queue account notice')
    deps.queue = original
    expect((await a.preview()).revision).toBe(proof.revision)
    await db
      .updateTable('deletion_proofs')
      .set({ issued_at: sql`clock_timestamp()-interval '10 minutes'` })
      .where('user_id', '=', a.who.id)
      .execute()
    await expect(confirmDeletion(deps, headers, proof.revision, proof.code)).rejects.toMatchObject({
      code: 'account_deletion_denied',
    })
    const next = await a.challenge()
    await createTestTeam(db, [
      { user: a.who, role: 'member' },
      { user: await createTestUser(db), role: 'owner' },
    ])
    await expect(a.confirm(next)).rejects.toMatchObject({ code: 'deletion_preview_changed' })
  })

  it('replays one committed receipt, stops publication and restores only unpublished configuration', async () => {
    const a = await fixture()
    const f = createFixtures(db)
    const personal = a.who.principal.organization.id
    const handle = `host-${a.who.id.slice(0, 8)}`
    await db
      .insertInto('profiles')
      .values({ user_id: a.who.id, handle, time_zone: 'UTC', locale: 'zh-CN' })
      .execute()
    const png = await sharp({ create: { width: 1, height: 1, channels: 4, background: 'white' } })
      .png()
      .toBuffer()
    const hash = createHash('sha256').update(png).digest('hex')
    await db
      .insertInto('organization_brand_logos')
      .values({ organization_id: personal, hash, data: png })
      .execute()
    await db
      .insertInto('organization_branding')
      .values({ organization_id: personal, brand_logo: hash })
      .execute()
    const normalized = (await getPublicBranding(db, personal))?.logoUrl?.split('/').at(-1)
    const logo = () => getPublicBrandLogo(db, personal, normalized ?? '')
    const originalLogo = await logo()
    expect(originalLogo.length).toBeGreaterThan(0)
    const eventId = await f.eventType(personal, a.who.id, { slug: 'demo' })
    const booking = await f.booking(
      personal,
      [a.who.id],
      '2050-01-01T10:00Z',
      '2050-01-01T11:00Z',
      { eventTypeId: eventId },
    )
    const other = await createTestUser(db)
    const team = await createTestTeam(db, [
      { user: a.who, role: 'member' },
      { user: other, role: 'owner' },
    ])
    const affected = await f.eventType(team.id, null, { hosts: [{ userId: a.who.id }] })
    const survivor = await f.eventType(team.id, null, { hosts: [{ userId: other.id }] })
    const before = await a.app.request(path, { headers: a.headers })
    expect(before.status).toBe(200)
    const { revision, warning, exportPath } = (await before.json()) as Awaited<
      ReturnType<typeof deletionPreview>
    >
    expect(warning['zh-CN']).toContain('不可撤销')
    expect(exportPath).toContain('export.csv')
    expect((await a.post('/challenge', { revision })).status).toBe(202)
    const code = await readCode(a.who.id, 'request')
    const payload = { code, revision, confirm: true }
    const responses = await Promise.all([a.post('', payload), a.post('', payload)])
    expect(responses.map((r) => r.status)).toEqual([200, 200])
    const [r, replay] = (await Promise.all(responses.map((r) => r.json()))) as [
      Awaited<ReturnType<typeof confirmDeletion>>,
      unknown,
    ]
    expect(r).toEqual(replay)
    expect(Date.parse(r.cancelBefore) - Date.parse(r.requestedAt)).toBe(672 * 3600000)
    expect(Date.parse(r.purgeBefore) - Date.parse(r.requestedAt)).toBe(720 * 3600000)
    expect(
      (await a.post('', payload, { cookie: 'better-auth.session_token=different' })).status,
    ).toBe(403)
    await sql`INSERT INTO deletion_work(generation, kind, target_id, payload, completed_at)
      SELECT generation,'provider_cleanup','private-provider-id','{"outcome":"unresolved"}',now()
      FROM deletion_requests WHERE receipt=${r.receipt}`.execute(db)
    await db
      .updateTable('deletion_work')
      .set({ payload: { outcome: 'delivery_failed' } })
      .where('kind', '=', 'booking_cancelled')
      .where('target_id', '=', booking)
      .execute()
    expect(await (await a.post('/status', { receipt: r.receipt })).json()).toEqual({
      ...r,
      pendingExternalCopies: 0,
      unresolvedExternalCopies: 1,
      failedCancellationNotices: 1,
    })
    expect(a.deps.notify).toHaveBeenCalledTimes(1)
    expect(
      await db.selectFrom('auth.session').select('id').where('userId', '=', a.who.id).execute(),
    ).toEqual([])
    const published = async () =>
      (
        await db
          .selectFrom('event_types')
          .select('id')
          .where('is_active', '=', true)
          .where('id', 'in', [eventId, affected, survivor])
          .execute()
      ).map((r) => r.id)
    expect(await published()).toEqual([survivor])
    const host = () => getPublicHost({ db, now: () => Temporal.Now.instant() }, { handle })
    await expect(host()).rejects.toMatchObject({ code: 'host_not_found' })
    const stale = { db, now: () => Temporal.Now.instant(), principal: a.who.principal }
    await expect(getProfile(stale)).rejects.toMatchObject({ code: 'profile_not_found' })
    await expect(
      putProfile(stale, { handle: 'republished', timeZone: 'UTC', locale: 'en' }),
    ).rejects.toMatchObject({ code: 'profile_not_found' })
    await expect(
      createSchedule(stale, { name: 'Late write', timeZone: 'UTC', weeklyHours: {} }),
    ).rejects.toMatchObject({ code: 'schedule_not_found' })
    await expect(logo()).rejects.toMatchObject({ code: 'brand_logo_not_found' })
    const original = a.deps.queue
    a.deps.queue = { enqueue: async () => null }
    const unavailable = await a.post('/recovery', { email: a.who.email })
    expect(unavailable.status).toBe(202)
    expect(await unavailable.json()).toEqual({ accepted: true })
    a.deps.queue = original
    const known = await a.post('/recovery', { email: a.who.email })
    const unknown = await a.post('/recovery', { email: 'missing@example.test' })
    expect([known.status, unknown.status]).toEqual([202, 202])
    expect(await known.text()).toBe(await unknown.text())
    for (let i = 0; i < 4; i++)
      expect((await a.post('/recovery', { email: a.who.email })).status).toBe(202)
    expect(
      await db
        .selectFrom('deletion_proofs')
        .select('id')
        .where('user_id', '=', a.who.id)
        .where('action', '=', 'cancel')
        .execute(),
    ).toHaveLength(3)
    const recover = { code: await readCode(a.who.id, 'cancel'), confirm: true }
    expect((await a.post('/cancel', recover)).status).toBe(200)
    expect((await a.post('/cancel', recover)).status).toBe(403)
    expect((await a.post('', payload)).status).toBe(403)
    await expect(host()).rejects.toMatchObject({ code: 'host_not_found' })
    await expect(logo()).rejects.toMatchObject({ code: 'brand_logo_not_found' })
    expect(await published()).toEqual([survivor])
    expect(
      await db.selectFrom('bookings').select('status').where('id', '=', booking).executeTakeFirst(),
    ).toEqual({ status: 'cancelled' })
    expect((await a.app.request(path, { headers: a.headers })).status).toBe(403)
    await db.updateTable('event_types').set({ is_active: true }).where('id', '=', eventId).execute()
    expect((await host()).eventTypes).toHaveLength(1)
    expect(await logo()).toEqual(originalLogo)
  })

  it('serializes two last-owner exits, without promoting a member', async () => {
    const a = await fixture(),
      b = await fixture()
    const team = await createTestTeam(db, [
      { user: a.who, role: 'owner' },
      { user: b.who, role: 'owner' },
      { user: await createTestUser(db), role: 'member' },
    ])
    const [p, q] = await Promise.all([a.challenge(), b.challenge()])
    const results = await Promise.allSettled([a.confirm(p), b.confirm(q)])
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    expect(results.find((r) => r.status === 'rejected')).toMatchObject({
      reason: { code: 'deletion_owner_required' },
    })
    expect(
      await db
        .selectFrom('auth.member')
        .select('userId')
        .where('organizationId', '=', team.id)
        .where('role', '=', 'owner')
        .execute(),
    ).toHaveLength(2)
  })

  it('checks the committed role after waiting for the organization write lock', async () => {
    const a = await fixture(),
      b = await fixture()
    const team = await createTestTeam(db, [
      { user: a.who, role: 'owner' },
      { user: b.who, role: 'owner' },
    ])
    const proof = await a.challenge()
    const attempt = await behindLock(
      async (client) => {
        await client.query('SELECT FROM auth.organization WHERE id=$1 FOR UPDATE', [team.id])
        await client.query(
          `UPDATE auth.member SET role='admin' WHERE "organizationId"=$1 AND "userId"=$2`,
          [team.id, b.who.id],
        )
      },
      () => a.confirm(proof),
    )
    expect(attempt).toMatchObject({ code: 'deletion_owner_required' })
  })

  it('requires an accepted SSO recovery owner, or a pending generation requested by this owner', async () => {
    const a = await fixture(),
      b = await fixture()
    const team = await createTestTeam(db, [
      { user: a.who, role: 'owner' },
      { user: b.who, role: 'owner' },
    ])
    await db
      .insertInto('sso_policies')
      .values({ organization_id: team.id, require_sso: true })
      .execute()
    expect((await a.preview()).blockedTeams).toEqual([team.id])
    const link = await db
      .insertInto('deletion_requests')
      .values({
        scope: 'organization',
        subject_id: team.id,
        requested_by: b.who.id,
        requested_at: sql`now()`,
        cancel_before: sql`now()+interval '672 hours'`,
        purge_before: sql`now()+interval '720 hours'`,
      })
      .returningAll()
      .executeTakeFirstOrThrow()
    expect((await a.preview()).blockedTeams).toEqual([team.id])
    await db
      .updateTable('deletion_requests')
      .set({ requested_by: a.who.id })
      .where('generation', '=', link.generation)
      .execute()
    const result = await a.confirm(await a.challenge())
    expect(
      await db
        .selectFrom('deletion_work')
        .select('payload')
        .where('kind', '=', 'linked_team')
        .where('target_id', '=', team.id)
        .executeTakeFirst(),
    ).toEqual({ payload: { generation: link.generation } })
    await challengeRecovery(a.deps, a.who.email)
    await cancelDeletion(a.deps, await readCode(a.who.id, 'cancel'))
    expect(
      await db
        .selectFrom('deletion_requests')
        .selectAll()
        .where('receipt', '=', link.receipt)
        .executeTakeFirst(),
    ).toEqual({ ...link, requested_by: a.who.id })
    expect(result.state).toBe('pending')
  })

  async function behindLock(
    prepare: (client: import('pg').PoolClient) => Promise<void>,
    run: () => Promise<unknown>,
  ) {
    const client = await owned.pool.connect()
    try {
      await client.query('BEGIN')
      await prepare(client)
      const result = run().catch((error) => error)
      await vi.waitFor(async () =>
        expect(
          (
            await client.query(
              'SELECT FROM pg_stat_activity WHERE datname=current_database() AND pg_backend_pid()=ANY(pg_blocking_pids(pid))',
            )
          ).rowCount,
        ).toBeGreaterThan(0),
      )
      await client.query('COMMIT')
      return await result
    } finally {
      await client.query('ROLLBACK')
      client.release()
    }
  }

  it('rechecks session validity after waiting for the proof lock', async () => {
    const a = await fixture()
    const proof = await a.challenge()
    const attempt = await behindLock(
      async (client) => {
        await client.query('SELECT FROM deletion_proofs WHERE user_id=$1 FOR UPDATE', [a.who.id])
        await client.query('UPDATE auth.session SET "expiresAt"=clock_timestamp() WHERE id=$1', [
          a.session.id,
        ])
      },
      () => a.confirm(proof),
    )
    expect(attempt).toMatchObject({ code: 'account_deletion_denied' })
  })

  it('closes cancellation at database wall time even when the request started before the lock cleared', async () => {
    const a = await fixture()
    const request = await a.confirm(await a.challenge())
    await challengeRecovery(a.deps, a.who.email)
    const code = await readCode(a.who.id, 'cancel')
    const attempt = await behindLock(
      async (client) => {
        await client.query(
          `UPDATE deletion_requests SET requested_at=t-interval '672 hours',cancel_before=t,purge_before=t+interval '48 hours'
      FROM (SELECT clock_timestamp() t) instant WHERE receipt=$1`,
          [request.receipt],
        )
      },
      () => cancelDeletion(a.deps, code),
    )
    expect(attempt).toMatchObject({ code: 'account_deletion_denied' })
    expect(
      await db
        .selectFrom('deletion_requests')
        .select('state')
        .where('receipt', '=', request.receipt)
        .executeTakeFirst(),
    ).toEqual({ state: 'pending' })
    expect(
      await db
        .selectFrom('deletion_barriers')
        .select('scope')
        .where('subject_id', '=', a.who.id)
        .executeTakeFirst(),
    ).toEqual({ scope: 'account' })
  })
})
