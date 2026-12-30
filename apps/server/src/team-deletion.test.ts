import { randomBytes, randomUUID } from 'node:crypto'
import { createDb, type Db } from '@hourmere/db'
import { createTestDatabase, type TestDatabase } from '@hourmere/db/testing'
import { createJobs } from '@hourmere/jobs'
import type { MailMessage } from '@hourmere/mail'
import {
  createFixtures,
  createTestTeam,
  createTestUser,
  type TestUser,
} from '@hourmere/scheduling/testing'
import { sql } from 'kysely'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  cancelDeletion,
  challengeDeletion,
  challengeRecovery,
  confirmDeletion,
  deletionPreview,
} from './account-deletion.ts'
import { accountDeletionMailJob, type DeletionQueue, signature } from './account-deletion-mail.ts'
import { createApp } from './app.ts'
import type { receipt } from './deletion-lifecycle.ts'
import { createRateLimiter } from './rate-limit.ts'
import { teamDeletionRoutes } from './routes/team-deletion.ts'
import {
  bindingCookieName,
  browserBindingDigest,
  consumeMailboxProof,
  deliverMailboxProof,
} from './sso-mailbox-proof.ts'
import type { previewTeamDeletion, TeamDeletionDeps } from './team-deletion.ts'

const url = process.env.DATABASE_URL
const publicUrl = 'https://team-delete.example.test'
const path = '/api/v1/team/deletion'
const secret = randomUUID()
const capabilities = { accountDeletionEnabled: true, ssoOidcEnabled: false, ssoSamlEnabled: false }
type Receipt = ReturnType<typeof receipt>
type Notice = Parameters<DeletionQueue['enqueue']>[1]

describe.skipIf(!url)('owner-confirmed team deletion', () => {
  let owned: TestDatabase,
    db: Db,
    queue: DeletionQueue & { stop: () => Promise<void> },
    job: ReturnType<typeof accountDeletionMailJob>
  const mail: MailMessage[] = []
  beforeAll(async () => {
    owned = await createTestDatabase(url as string)
    db = createDb(owned.pool)
    job = accountDeletionMailJob(db, secret, { send: async (m) => void mail.push(m) }, true)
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

  async function browser(
    user: TestUser,
    organizationId: string,
    active: string | null = organizationId,
  ) {
    const session = await db
      .insertInto('auth.session')
      .values({
        userId: user.id,
        token: randomUUID(),
        expiresAt: sql`now()+interval '1 hour'`,
        updatedAt: sql`now()`,
        activeOrganizationId: active,
      })
      .returningAll()
      .executeTakeFirstOrThrow()
    const binding = randomBytes(32).toString('base64url')
    const headers = new Headers({
      origin: publicUrl,
      cookie: `better-auth.session_token=${session.token}; ${bindingCookieName(publicUrl)}=${binding}`,
    })
    const deps: TeamDeletionDeps = {
      db,
      secret,
      queue,
      capabilities,
      publicUrl,
      transferEnabled: true,
      notify: vi.fn(async () => {}),
      readSession: async (h) =>
        h.get('cookie')?.includes(session.token)
          ? db
              .selectFrom('auth.session')
              .select(['id', 'userId'])
              .where('id', '=', session.id)
              .executeTakeFirst()
          : undefined,
    }
    const app = (enabled = true) =>
      createApp({
        publicUrl,
        checkDb: async () => {},
        authHandler: async () => new Response(null, { status: 404 }),
        resolveCaller: async () => ({ ok: false, error: 'unauthorized', setCookie: [] }),
        routes: [teamDeletionRoutes(enabled ? deps : undefined)],
      })
    const server = app()
    const post = (suffix: string, input: unknown, extra: Record<string, string> = {}) =>
      server.request(path + suffix, {
        method: 'POST',
        headers: { ...Object.fromEntries(headers), 'content-type': 'application/json', ...extra },
        body: JSON.stringify(input),
      })
    const get = (id = organizationId) => server.request(`${path}?organizationId=${id}`, { headers })
    const preview = async () => {
      const response = await get()
      expect(response.status).toBe(200)
      return (await response.json()) as Awaited<ReturnType<typeof previewTeamDeletion>>
    }
    async function prove(response: Response) {
      expect(response.status).toBe(403)
      const body = (await response.json()) as { attemptId: string; proofMethods: string[] }
      expect(body.proofMethods).toEqual(['mailbox'])
      const attemptId = body.attemptId
      const presenter = {
        binding: browserBindingDigest(binding),
        sessionId: session.id,
        userId: user.id,
      }
      const messages: MailMessage[] = []
      await deliverMailboxProof(
        {
          db,
          secret,
          capabilities,
          publicUrl,
          mailMaxPerHour: 0,
          mailer: { send: async (m) => void messages.push(m) },
        },
        { ...presenter, attemptId, language: 'en' },
      )
      expect(messages.map((m) => m.to)).toEqual([user.email])
      const token = /#attempt=[0-9a-f-]+&token=([A-Za-z0-9_-]+)/.exec(messages[0]?.text ?? '')?.[1]
      if (!token) throw new Error('Missing mailbox challenge')
      expect(
        await consumeMailboxProof(
          { db, capabilities, guesses: createRateLimiter({ limit: 5, windowSeconds: 600 }) },
          { attemptId, token },
          presenter,
        ),
      ).toBe(true)
      return attemptId
    }
    const prepare = async () => {
      const { slug, revision } = await preview()
      const input = { organizationId, slug, revision }
      return {
        ...input,
        confirm: true,
        proofAttemptId: await prove(await post('/challenge', input)),
      }
    }
    const recover = async (receipt: string) => {
      const input = { receipt, confirm: true }
      return { ...input, proofAttemptId: await prove(await post('/cancel', input)) }
    }
    const pending = async () => read(await post('', await prepare()))
    const cancel = async (id: string) => read(await post('/cancel', await recover(id)))
    const accountCode = async (action: string) => {
      const proof = await db
        .selectFrom('deletion_proofs')
        .selectAll()
        .where('user_id', '=', user.id)
        .where('action', '=', action)
        .orderBy('issued_at', 'desc')
        .executeTakeFirstOrThrow()
      return `${proof.id}.${signature(secret, proof)}`
    }
    const account = async () => {
      const { revision } = await deletionPreview(deps, headers)
      await challengeDeletion(deps, headers, revision)
      const code = await accountCode('request')
      return () => confirmDeletion(deps, headers, revision, code)
    }
    return {
      user,
      deps,
      headers,
      session,
      app,
      get,
      post,
      preview,
      prepare,
      pending,
      recover,
      cancel,
      account,
      accountCode,
    }
  }
  async function read(response: Response) {
    expect(response.status).toBe(200)
    return (await response.json()) as Receipt
  }
  async function fixture(role = 'member') {
    const owner = await createTestUser(db),
      other = await createTestUser(db)
    const team = await createTestTeam(db, [
      { user: owner, role: 'owner' },
      { user: other, role },
    ])
    return { id: team.id, a: await browser(owner, team.id), b: await browser(other, team.id) }
  }
  it('requires a verified owner for preview and again after demotion between confirmations', async () => {
    const { id, a, b } = await fixture('admin')
    expect((await b.get()).status).toBe(403)
    expect((await a.get(a.user.principal.organization.id)).status).toBe(403)
    expect(
      (await a.app(false).request(`${path}?organizationId=${id}`, { headers: a.headers })).status,
    ).toBe(404)
    const approval = await a.prepare()
    expect((await a.post('', approval, { origin: 'https://other.example.test' })).status).toBe(403)
    expect((await a.post('', approval, { authorization: 'Bearer synthetic' })).status).toBe(403)
    expect((await a.post('', { ...approval, confirm: false })).status).toBe(400)
    await db
      .updateTable('auth.member')
      .set({ role: 'admin' })
      .where('organizationId', '=', id)
      .where('userId', '=', a.user.id)
      .execute()
    expect((await a.post('', approval)).status).toBe(403)
    expect(
      await db
        .selectFrom('deletion_requests')
        .select('generation')
        .where('subject_id', '=', id)
        .execute(),
    ).toHaveLength(0)
  })
  it('invalidates an exact slug, active target or impact that changed before approval', async () => {
    const { id, a } = await fixture()
    const { slug, revision } = await a.preview()
    expect(
      (await a.post('/challenge', { organizationId: id, slug: slug.toUpperCase(), revision }))
        .status,
    ).toBe(409)
    const approval = await a.prepare()
    await db
      .updateTable('auth.session')
      .set({ activeOrganizationId: null })
      .where('id', '=', a.session.id)
      .execute()
    expect((await a.post('', approval)).status).toBe(409)
    await db
      .updateTable('auth.session')
      .set({ activeOrganizationId: id })
      .where('id', '=', a.session.id)
      .execute()
    await createFixtures(db).booking(id, [a.user.id], '2050-01-01T10:00Z', '2050-01-01T11:00Z')
    expect((await a.post('', approval)).status).toBe(409)
    expect(await a.preview()).toMatchObject({ bookings: 1, members: 2, integrations: 0 })
  })
  it('commits one receipt and private deduplicated notices, then recovers from another space', async () => {
    const { id, a, b } = await fixture('owner')
    await db
      .insertInto('profiles')
      .values({
        user_id: b.user.id,
        handle: `host-${b.user.id.slice(0, 8)}`,
        time_zone: 'UTC',
        locale: 'zh-CN',
      })
      .execute()
    const proof = await a.prepare()
    const other = await browser(a.user, id)
    expect((await other.post('', proof)).status).toBe(403)
    const first = await Promise.all([a.post('', proof), a.post('', proof)])
    const pending = await read(first[0])
    expect(await read(first[1])).toEqual(pending)
    expect(Date.parse(pending.cancelBefore) - Date.parse(pending.requestedAt)).toBe(672 * 3600000)
    expect(Date.parse(pending.purgeBefore) - Date.parse(pending.requestedAt)).toBe(720 * 3600000)
    const { receipt } = pending
    expect(await read(await b.post('/status', { receipt }))).toMatchObject(pending)
    const notices = async (kind: string) => {
      const { rows } = await owned.pool.query<{ data: Notice }>(
        `SELECT j.data FROM pgboss.job j JOIN deletion_work w ON j.data->>'id'=w.target_id
     JOIN deletion_requests r USING(generation) WHERE j.name='account-deletion-email' AND r.receipt=$1 AND w.kind=$2`,
        [receipt, kind],
      )
      expect(rows).toHaveLength(2)
      const offset = mail.length
      for (const row of rows) {
        const send = () =>
          job.handler(row.data, { id: randomUUID(), attempt: 1, signal: AbortSignal.timeout(5000) })
        await Promise.all([send(), send()])
      }
      const sent = mail.slice(offset)
      expect(sent.map((m) => m.to).sort()).toEqual([a.user.email, b.user.email].sort())
      for (const m of sent) {
        expect(m.sensitive).toBe(true)
        for (const value of [pending.cancelBefore, pending.purgeBefore, receipt])
          expect(m.text).toContain(value)
        expect(m.text).not.toContain(m.to === a.user.email ? b.user.email : a.user.email)
      }
      return sent
    }
    expect((await notices('team_pending')).find((m) => m.to === a.user.email)?.text).toContain(
      'Eligible owners can cancel',
    )
    expect((await b.cancel(receipt)).state).toBe('cancelled')
    expect((await notices('team_cancelled')).find((m) => m.to === b.user.email)?.text).toContain(
      '已取消',
    )
    expect((await read(await b.post('/status', { receipt }))).state).toBe('cancelled')
    expect((await a.post('', proof)).status).toBe(409)
    expect(
      await db.selectFrom('deletion_barriers').selectAll().where('subject_id', '=', id).execute(),
    ).toEqual([])
  })
  it('rolls back on lost outbox work and never delivers a stale pending warning after recovery', async () => {
    const { a, id } = await fixture()
    const approval = await a.prepare()
    a.deps.queue = { enqueue: async () => null }
    expect((await a.post('', approval)).status).toBe(500)
    expect(
      await db.selectFrom('deletion_barriers').selectAll().where('subject_id', '=', id).execute(),
    ).toEqual([])
    a.deps.queue = queue
    const pending = await read(await a.post('', approval))
    await a.cancel(pending.receipt)
    const { rows } = await owned.pool.query<{ data: Notice }>(
      `SELECT j.data FROM pgboss.job j JOIN deletion_work w ON j.data->>'id'=w.target_id
      JOIN deletion_requests r USING(generation) WHERE r.receipt=$1 ORDER BY w.kind`,
      [pending.receipt],
    )
    expect(rows).toHaveLength(4)
    const offset = mail.length
    for (const { data } of rows)
      await job.handler(data, { id: randomUUID(), attempt: 1, signal: AbortSignal.timeout(5000) })
    const sent = mail.slice(offset)
    expect(sent).toHaveLength(2)
    for (const message of sent) {
      expect(message.subject).toBe('Team deletion cancelled')
      expect(message.text).toContain(pending.requestedAt)
    }
    expect(
      (
        await owned.pool.query(
          `SELECT FROM deletion_work w JOIN deletion_requests r USING(generation)
      WHERE receipt=$1 AND kind IN ('team_pending','team_cancelled') AND payload ? 'memberId'`,
          [pending.receipt],
        )
      ).rowCount,
    ).toBe(0)
  })
  it('refuses recovery on a replacement membership or without a live accepted recovery owner', async () => {
    const { a, b, id } = await fixture('owner')
    const { receipt } = await a.pending()
    const input = { receipt, confirm: true }
    await db
      .updateTable('team_deletion_owners')
      .set({ member_id: randomUUID() })
      .where('user_id', '=', a.user.id)
      .execute()
    expect((await a.post('/cancel', input)).status).toBe(403)
    await db.insertInto('sso_policies').values({ organization_id: id, require_sso: true }).execute()
    const membership = await db
      .selectFrom('auth.member')
      .select('id')
      .where('organizationId', '=', id)
      .where('userId', '=', a.user.id)
      .executeTakeFirstOrThrow()
    await db
      .insertInto('sso_recovery_owners')
      .values({
        organization_id: id,
        member_id: membership.id,
        user_id: a.user.id,
        nominated_by_user_id: b.user.id,
      })
      .execute()
    await (await a.account())()
    const response = await b.post('/cancel', input)
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ error: 'deletion_owner_required' })
  })
  it('requires the same membership at request time, and checks the cutoff after a lock wait', async () => {
    const { id, a, b } = await fixture()
    const { receipt } = await a.pending()
    expect((await b.post('/cancel', { receipt, confirm: true })).status).toBe(403)
    const recovery = await a.recover(receipt)
    const client = await owned.pool.connect()
    try {
      await client.query('BEGIN')
      await client.query('SELECT FROM auth.organization WHERE id=$1 FOR UPDATE', [id])
      const waiting = a.post('/cancel', recovery)
      await vi.waitFor(async () =>
        expect(
          (
            await client.query(
              'SELECT FROM pg_stat_activity WHERE datname=current_database() AND pg_backend_pid()=ANY(pg_blocking_pids(pid))',
            )
          ).rowCount,
        ).toBeGreaterThan(0),
      )
      await client.query(
        `UPDATE deletion_requests SET requested_at=now()-interval '672 hours',cancel_before=now(),purge_before=now()+interval '48 hours' WHERE receipt=$1`,
        [receipt],
      )
      await client.query('COMMIT')
      expect((await waiting).status).toBe(403)
    } finally {
      await client.query('ROLLBACK')
      client.release()
    }
    expect((await read(await a.post('/status', { receipt }))).state).toBe('pending')
  })
  it('blocks a departing sole owner if the team reopens before the account confirmation', async () => {
    const { a } = await fixture()
    const team = await a.pending()
    const commit = await a.account()
    await a.cancel(team.receipt)
    await expect(commit()).rejects.toMatchObject({ code: 'deletion_owner_required' })
  })
  it('links each sole-owner team, keeps the original clocks through account recovery and requires new sign-in', async () => {
    const { a, id } = await fixture()
    const second = await createTestTeam(db, [{ user: a.user, role: 'owner' }])
    const other = await browser(a.user, second.id)
    const team = await a.pending()
    expect((await deletionPreview(a.deps, a.headers)).blockedTeams).toEqual([second.id])
    const next = await other.pending()
    const account = await (await a.account())()
    const links = await db
      .selectFrom('deletion_work as w')
      .innerJoin('deletion_requests as r', 'r.generation', 'w.linked_team_generation')
      .select('r.receipt')
      .where('w.kind', '=', 'linked_team')
      .where('w.target_id', 'in', [id, second.id])
      .execute()
    expect(links.map((l) => l.receipt).sort()).toEqual([team.receipt, next.receipt].sort())
    expect((await a.post('/cancel', { receipt: team.receipt, confirm: true })).status).toBe(403)
    await challengeRecovery(a.deps, a.user.email)
    expect((await cancelDeletion(a.deps, await a.accountCode('cancel'))).receipt).toBe(
      account.receipt,
    )
    const fresh = await browser(a.user, id, null)
    expect(await read(await fresh.post('/status', { receipt: team.receipt }))).toMatchObject(team)
    await fresh.cancel(team.receipt)
    expect(await read(await fresh.post('/status', { receipt: next.receipt }))).toMatchObject(next)
  })
  it('allows a surviving owner to reopen without revoking the other owner’s account request', async () => {
    const { a, b } = await fixture('owner')
    const team = await a.pending()
    const account = await (await a.account())()
    await b.cancel(team.receipt)
    expect(
      await db
        .selectFrom('deletion_requests')
        .select('state')
        .where('receipt', '=', account.receipt)
        .executeTakeFirst(),
    ).toEqual({ state: 'pending' })
  })
})
