import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, readdir, rmdir, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createAuth, createAuthPool, createCallerResolver } from '@hourmere/auth'
import { calendarEncryptionKey, encryptCredential } from '@hourmere/calendars'
import { createZoomMeetingsClient } from '@hourmere/conferences/zoom-meetings'
import { createDb, type Db, findMailSuppression } from '@hourmere/db'
import { createTestDatabase, type TestDatabase } from '@hourmere/db/testing'
import { createJobs } from '@hourmere/jobs'
import type { MailMessage } from '@hourmere/mail'
import { bookingNotificationJob, bookingNotifier } from '@hourmere/notifications'
import {
  createFixtures,
  createTestTeam,
  createTestUser,
  type TestUser,
} from '@hourmere/scheduling/testing'
import { sql } from 'kysely'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { fakeGoogle, TEST_CALENDAR_KEY } from '../../../packages/calendars/src/testing.ts'
import type { deletionPreview } from './account-deletion.ts'
import { accountDeletionMailJob } from './account-deletion-mail.ts'
import { createApp } from './app.ts'
import { loadConfig } from './config.ts'
import { readExclusions } from './deletion-exclusions.ts'
import type { receipt } from './deletion-lifecycle.ts'
import { runDeletionOperator } from './deletion-operator-cli.ts'
import { runDeletionProviderCleanup } from './deletion-provider-job.ts'
import { claimPurge, drainPurge } from './deletion-purge.ts'
import { replayExclusions } from './deletion-replay-cli.ts'
import { operateEntitlements } from './organization-entitlements.ts'
import { ownershipTransferNoticeJob } from './ownership-transfer-notices.ts'
import { productionAppOptions, productionSsoCapabilities } from './server.ts'
import {
  bindingCookieName,
  MAILBOX_PROOF_CONSUME_PATH,
  MAILBOX_PROOF_SEND_PATH,
  mailboxProofJobs,
} from './sso-mailbox-proof.ts'
import type { previewTeamDeletion } from './team-deletion.ts'

const origin = 'http://localhost:4826'
const account = '/api/v1/account/deletion'
const team = '/api/v1/team/deletion'
const secret = randomBytes(32).toString('base64')
const unavailable = async (): Promise<never> => {
  throw new Error('Unexpected external effect')
}
const jobRun = () => ({ id: randomUUID(), attempt: 1, signal: new AbortController().signal })
type Receipt = ReturnType<typeof receipt>
type Preview = Awaited<ReturnType<typeof deletionPreview>>
type TeamPreview = Awaited<ReturnType<typeof previewTeamDeletion>>

// Exercise the production router and session resolver. Only transports and the
// passage of 28 days are simulated. Drain committed jobs deterministically.
describe.skipIf(!process.env.DATABASE_URL).each(['self-hosted', 'cloud'])('%s deletion', (mode) => {
  let owned: TestDatabase, db: Db, pool: ReturnType<typeof createAuthPool>, directory: string
  let app: ReturnType<typeof createApp>, stop: () => Promise<void>
  let notice: ReturnType<typeof accountDeletionMailJob>,
    booking: ReturnType<typeof bookingNotificationJob>,
    proof: ReturnType<typeof mailboxProofJobs>[0]
  const messages: MailMessage[] = []
  const mailer = {
    senderEmail: 'calendar@example.test',
    send: async (m: MailMessage) => void messages.push(m),
  }
  const env = () => ({
    DATABASE_URL: owned.url,
    BETTER_AUTH_SECRET: secret,
    PUBLIC_URL: origin,
    SIGNUP: 'open',
    HOURMERE_DEPLOYMENT: mode,
    CLOUD_DEFAULT_PLAN: 'team',
    FOLLOW_UP_HOST_NOTES_ENABLED: 'false',
    ACCOUNT_DELETION_ENABLED: 'true',
    TEAM_OWNERSHIP_TRANSFER_ENABLED: 'true',
  })
  beforeAll(async () => {
    owned = await createTestDatabase(process.env.DATABASE_URL as string)
    directory = await mkdtemp(join(tmpdir(), 'hourmere-acceptance-'))
    db = createDb(owned.pool)
    const config = loadConfig(env())
    pool = createAuthPool(owned.url, config.signup)
    const auth = createAuth({ pool, db, baseURL: origin, secret, signup: config.signup, mailer })
    notice = accountDeletionMailJob(db, secret, mailer, config.ACCOUNT_DELETION_ENABLED)
    booking = bookingNotificationJob({ db, secret, mailer, publicUrl: origin })
    proof = mailboxProofJobs({
      db,
      secret,
      mailer,
      publicUrl: origin,
      capabilities: productionSsoCapabilities(config),
      ownershipTransferEnabled: true,
      mailMaxPerHour: 0,
    })[0]
    const jobs = createJobs({
      connectionString: owned.url,
      definitions: [
        notice,
        booking,
        proof,
        ownershipTransferNoticeJob({ db, publicUrl: origin, mailer }),
      ],
      work: false,
      migrate: true,
      maxConnections: 2,
    })
    stop = () => jobs.stop()
    await jobs.start()
    app = createApp(
      productionAppOptions({
        config,
        db,
        auth,
        resolveCaller: createCallerResolver({ auth, db }),
        resolveMcpOAuth: unavailable,
        checkDb: unavailable,
        waitlist: { verify: unavailable, remove: unavailable },
        invitationMailLimits: { secret },
        webhookSettings: { enabled: false },
        webhookQueue: { enqueue: unavailable },
        notify: bookingNotifier(jobs),
        notifyAttendeeNoShow: unavailable,
        googleCalendar: undefined,
        microsoftCalendar: undefined,
        zoomConference: undefined,
        enqueueCalendarSync: unavailable,
        enqueueCalendarWritebackRecovery: unavailable,
        mailboxProofQueue: jobs,
        scimMappingNotices: { enqueue: unavailable },
        enqueueScimInvitation: unavailable,
        deletionQueue: jobs,
        ownershipTransferNoticeQueue: jobs,
      }),
    )
  })
  afterAll(async () => {
    try {
      await Promise.all([stop?.(), pool?.end()])
    } finally {
      await owned?.drop()
      if (directory) {
        for (const file of await readdir(directory)) await unlink(join(directory, file))
        await rmdir(directory)
      }
    }
  })

  async function browser(user: TestUser, organizationId: string, locale: string) {
    const token = randomUUID()
    await db
      .insertInto('auth.session')
      .values({
        userId: user.id,
        token,
        activeOrganizationId: organizationId,
        expiresAt: sql`now()+interval '1 hour'`,
        updatedAt: sql`now()`,
      })
      .execute()
    const signature = createHmac('sha256', secret).update(token).digest('base64')
    const cookie = `better-auth.session_token=${encodeURIComponent(`${token}.${signature}`)}; ${bindingCookieName(origin)}=${randomBytes(32).toString('base64url')}`
    async function send<T = unknown>(path: string, data?: unknown, status = 200) {
      const response = await app.request(path, {
        method: data === undefined ? 'GET' : 'POST',
        headers: {
          cookie,
          origin,
          'accept-language': locale,
          'content-type': 'application/json',
          'x-expected-organization-id': organizationId,
        },
        ...(data !== undefined && { body: JSON.stringify(data) }),
      })
      expect(response.status, path.split('?')[0]).toBe(status)
      return (await response.json()) as T
    }
    async function prove(path: string, input: object) {
      const { attemptId, proofMethods } = await send<{ attemptId: string; proofMethods: string[] }>(
        path,
        input,
        403,
      )
      expect(proofMethods).toEqual(['mailbox'])
      await send(MAILBOX_PROOF_SEND_PATH, { attemptId }, 202)
      const {
        rows: [row],
      } = await sql<{
        data: unknown
      }>`SELECT data FROM pgboss.job WHERE name=${proof.name} AND data->>'attemptId'=${attemptId}`.execute(
        db,
      )
      const offset = messages.length
      await proof.handler(proof.payload.parse(row?.data), jobRun())
      expect(messages[offset]?.to).toBe(user.email)
      const code = /&token=([A-Za-z0-9_-]+)/.exec(messages[offset]?.text ?? '')?.[1]
      await send(MAILBOX_PROOF_CONSUME_PATH, { attemptId, token: code })
      return { proofAttemptId: attemptId }
    }
    async function code(action: 'request' | 'cancel') {
      const {
        rows: [row],
      } = await sql<{
        data: unknown
      }>`SELECT j.data FROM pgboss.job j
          JOIN deletion_proofs p ON j.data->>'id'=p.id::text
          WHERE name=${notice.name} AND p.user_id=${user.id} AND p.action=${action}
          AND p.consumed_at IS NULL ORDER BY issued_at DESC LIMIT 1`.execute(db)
      const offset = messages.length
      await notice.handler(notice.payload.parse(row?.data), jobRun())
      expect(messages[offset]?.to).toBe(user.email)
      return messages[offset]?.text.split('\n').at(-1)
    }
    return { send, prove, code }
  }

  async function fixture(locale: string) {
    const owner = await createTestUser(db),
      member = await createTestUser(db)
    const { id } = await createTestTeam(db, [
      { user: owner, role: 'owner' },
      { user: member, role: 'member' },
    ])
    if (mode === 'cloud')
      await operateEntitlements(db, loadConfig(env()), false, id, {
        action: 'write',
        actor: 'test',
        reason: 'acceptance',
        expectedRevision: 0,
        change: { action: 'set', plan: 'team', overrides: {} },
      })
    await db
      .insertInto('profiles')
      .values(
        [owner, member].map((u) => ({
          user_id: u.id,
          handle: `host-${u.id.slice(0, 8)}`,
          time_zone: 'UTC',
          locale,
        })),
      )
      .execute()
    return {
      id,
      owner,
      member,
      a: await browser(owner, id, locale),
      b: await browser(member, id, locale),
    }
  }

  it.each(['en', 'zh-CN'])('requires transfer acceptance before departure (%s)', async (locale) => {
    const { a, b, id, member } = await fixture(locale)
    const path = `/api/v1/teams/${id}/ownership-transfer`
    const target = await db
      .selectFrom('auth.member')
      .select('id')
      .where('organizationId', '=', id)
      .where('userId', '=', member.id)
      .executeTakeFirstOrThrow()
    const input = { targetMembershipId: target.id }
    const offer = await a.send<{ id: string }>(
      path,
      { ...input, ...(await a.prove(path, input)) },
      201,
    )
    const preview = await a.send<Preview>(account)
    expect(preview).toMatchObject({ blockedTeams: [id], transferEnabled: true })
    expect(await a.send(`${account}/challenge`, { revision: preview.revision }, 409)).toMatchObject(
      { error: 'deletion_owner_required' },
    )
    const confirm = `${path}/${offer.id}/confirm`
    await b.send(confirm, await b.prove(confirm, {}))
    expect((await a.send<Preview>(account)).blockedTeams).toEqual([])
  })

  it.each(['en', 'zh-CN'] as const)(
    'recovers, then purges linked requests with private notices and unresolved copies (%s)',
    async (locale) => {
      const { id, owner, member, a, b } = await fixture(locale)
      const zh = locale === 'zh-CN'
      const previewPath = `${team}?organizationId=${id}`
      const personal = owner.principal.organization.id
      const check = (preview: Preview | TeamPreview) => {
        const text = preview.warning[locale]
        for (const value of [
          preview.estimated.cancelBefore,
          preview.estimated.purgeBefore,
          zh ? '不可撤销' : 'irreversible',
          zh ? '备份最多再保留 30 天' : 'further 30 days',
        ])
          expect(text).toContain(value)
        expect(preview.exportPath).toContain('export.csv')
      }
      type Browser = Awaited<ReturnType<typeof browser>>
      async function request(client: Browser) {
        const { send, prove, code } = client
        const preview = await send<TeamPreview>(previewPath)
        check(preview)
        const input = { organizationId: id, slug: preview.slug, revision: preview.revision }
        const group = await send<Receipt>(team, {
          ...input,
          ...(await prove(`${team}/challenge`, input)),
          confirm: true,
        })
        const user = await send<Preview>(account)
        check(user)
        expect(user.blockedTeams).toEqual([])
        const { revision } = user
        await send(`${account}/challenge`, { revision }, 202)
        const holder = await send<Receipt>(account, {
          revision,
          code: await code('request'),
          confirm: true,
        })
        for (const r of [group, holder]) {
          expect(Date.parse(r.cancelBefore) - Date.parse(r.requestedAt)).toBe(672 * 3600000)
          expect(Date.parse(r.purgeBefore) - Date.parse(r.requestedAt)).toBe(720 * 3600000)
        }
        await send(account, undefined, 403)
        return { group, holder, slug: preview.slug }
      }
      async function notices(r: Receipt, cancelled = false) {
        const { rows } = await sql<{
          data: unknown
        }>`SELECT j.data FROM pgboss.job j
          JOIN deletion_work w ON j.data->>'id'=w.target_id
          JOIN deletion_requests r USING(generation)
          WHERE j.name=${notice.name} AND r.receipt=${r.receipt} AND w.kind=${cancelled ? 'team_cancelled' : 'team_pending'}`.execute(
          db,
        )
        const offset = messages.length
        for (const row of rows) await notice.handler(notice.payload.parse(row.data), jobRun())
        const sent = messages.slice(offset)
        expect(sent.map((m) => m.to).sort()).toEqual([owner.email, member.email].sort())
        for (const m of sent) {
          for (const value of [
            r.receipt,
            r.cancelBefore,
            r.purgeBefore,
            cancelled ? (zh ? '已取消' : 'cancelled') : zh ? '符合条件的所有者' : 'Eligible owners',
          ])
            expect(m.text).toContain(value)
          expect(m.text.includes(m.to === owner.email ? member.email : owner.email)).toBe(false)
        }
      }
      await b.send(previewPath, undefined, 403)
      const first = await request(a)
      await notices(first.group)
      await a.send(`${account}/recovery`, { email: owner.email }, 202)
      expect(
        await a.send(`${account}/cancel`, { code: await a.code('cancel'), confirm: true }),
      ).toMatchObject({ state: 'cancelled' })
      const fresh = await browser(owner, personal, locale)
      const input = { receipt: first.group.receipt, confirm: true }
      expect(await fresh.send(`${team}/status`, { receipt: input.receipt })).toMatchObject(
        first.group,
      )
      await fresh.send(`${team}/cancel`, {
        ...input,
        ...(await fresh.prove(`${team}/cancel`, input)),
      })
      await notices(first.group, true)

      const f = createFixtures(db)
      const meeting = await f.booking(
        personal,
        [owner.id],
        '2050-01-01T10:00Z',
        '2050-01-01T11:00Z',
      )
      const groupMeeting = await f.booking(
        id,
        [member.id],
        '2050-01-02T10:00Z',
        '2050-01-02T11:00Z',
      )
      await db
        .updateTable('booking_attendees')
        .set({ locale })
        .where('booking_id', 'in', [meeting, groupMeeting])
        .execute()
      // A matching attendee mailbox grants no authority over another host's copy.
      const outside = await f.booking(
        member.principal.organization.id,
        [member.id],
        '2050-01-03T10:00Z',
        '2050-01-03T11:00Z',
        { attendee: { name: 'Attendee', email: owner.email } },
      )
      // No checkout binding. This reference needs isolated reconciliation, never a refund.
      const reference = `pi_${randomUUID()}`
      await sql`INSERT INTO bookings(organization_id,start_at,end_at,title,source,status,
        payment_hold_expires_at,payment_reference)
        VALUES (${personal},now()+interval '3 hours',now()+interval '4 hours','Private','web',
          'confirmed',now(),${reference})`.execute(db)
      const calendar = await f.meetDestination(owner.id)
      await db
        .insertInto('booking_calendar_events')
        .values({ booking_id: meeting, calendar_id: calendar, external_event_id: 'fake-copy' })
        .execute()
      const connection = await db
        .selectFrom('calendar_connections')
        .select(['id', 'external_account_id'])
        .where('user_id', '=', owner.id)
        .executeTakeFirstOrThrow()
      await db
        .updateTable('calendar_connections')
        .set({
          credentials: encryptCredential(
            calendarEncryptionKey(TEST_CALENDAR_KEY),
            `google:${owner.id}:${connection.external_account_id}`,
            JSON.stringify({
              accessToken: randomUUID(),
              refreshToken: randomUUID(),
              expiresAt: Date.now() + 3600000,
            }),
          ),
        })
        .where('id', '=', connection.id)
        .execute()
      const google = fakeGoogle()
      google.controls.storedEvents.set('fake-copy', {
        id: 'fake-copy',
        iCalUID: `${meeting}@hourmere`,
        etag: '"v1"',
        status: 'confirmed',
        start: { dateTime: '2050-01-01T10:00Z' },
        end: { dateTime: '2050-01-01T11:00Z' },
      })
      google.controls.eventPatchStatus = 503
      const { group, holder, slug } = await request(await browser(owner, id, locale))
      await notices(group)
      const { rows } = await sql<{
        data: unknown
      }>`SELECT data FROM pgboss.job WHERE name=${booking.name} AND data->>'bookingId' IN (${meeting},${groupMeeting})`.execute(
        db,
      )
      expect(rows).toHaveLength(2)
      for (const { data } of rows) {
        const offset = messages.length
        for (let i = 0; i < 2; i++) await booking.handler(booking.payload.parse(data), jobRun())
        expect(messages.length - offset).toBe(1)
        const sent = messages[offset]
        expect(sent?.to).toBe('invitee@example.com')
        expect(sent?.text).toContain(zh ? '已取消' : 'has been cancelled')
        expect(sent?.attachments?.[0]?.content).toContain('METHOD:CANCEL')
        expect(/deletion|deleted|删除|#token=/i.test(JSON.stringify(sent))).toBe(false)
      }
      await runDeletionProviderCleanup(
        {
          db,
          calendar: { db, google: { client: google.client, encryptionKey: TEST_CALENDAR_KEY } },
          caldav: undefined,
          zoom: undefined,
          meetings: createZoomMeetingsClient(unavailable),
          enabled: true,
        },
        jobRun().signal,
      )
      expect(google.calls.filter((c) => c.init.method === 'PATCH')).toHaveLength(1)
      const status = () => a.send(`${account}/status`, { receipt: holder.receipt })
      expect(await status()).toMatchObject({ state: 'pending', unresolvedExternalCopies: 1 })
      const io = { ask: async () => holder.receipt, show: vi.fn() }
      expect(await runDeletionOperator(['dry-run'], env(), io)).toBe(0)
      expect(JSON.stringify(io.show.mock.calls).includes(holder.receipt)).toBe(false)
      expect(await runDeletionOperator(['resume'], env(), io)).toBe(1)
      const deps = { db, enabled: true, publicUrl: origin, secret, directory, alert: vi.fn() }
      const requests = await db
        .selectFrom('deletion_requests')
        .select(['generation', 'scope'])
        .where('receipt', 'in', [holder.receipt, group.receipt])
        .orderBy('scope', zh ? 'asc' : 'desc')
        .execute()
      expect(requests).toHaveLength(2)
      for (const r of requests) expect(await claimPurge(deps, r.generation)).toBeUndefined()
      await sql`INSERT INTO mail_suppressions(recipient,reason,suppressed_at) VALUES (${owner.email},'mail_complaint',now())`.execute(
        db,
      )
      // Move the two linked cutoffs together, preserving the 48-hour purge window.
      await sql`UPDATE deletion_requests SET requested_at=t-interval '672 hours',
          cancel_before=t,purge_before=t+interval '48 hours'
        FROM (SELECT date_trunc('milliseconds',clock_timestamp()) t) at_cutoff
        WHERE receipt IN (${holder.receipt},${group.receipt})`.execute(db)
      const reuse = () =>
        db
          .insertInto('auth.organization')
          .values({ name: 'Another team', slug: slug.toUpperCase(), createdAt: sql`now()` })
          .execute()
      await expect(reuse()).rejects.toMatchObject({ code: '23505' })
      for (const r of requests) {
        const lease = await claimPurge(deps, r.generation)
        if (!lease) throw new Error('Expected claim at cutoff')
        expect(await drainPurge(deps, lease)).toBe('complete')
        expect(
          (
            await sql`SELECT FROM deletion_requests WHERE generation=${r.generation}
              AND state='purged' AND subject_id='' AND requested_by='' AND progressed_at<purge_before`.execute(
              db,
            )
          ).rows,
        ).toHaveLength(1)
        expect(
          (
            await sql`SELECT FROM deletion_work WHERE generation=${r.generation} UNION ALL SELECT FROM deletion_barriers WHERE generation=${r.generation}`.execute(
              db,
            )
          ).rows,
        ).toHaveLength(0)
      }
      expect(deps.alert.mock.calls.map(([reason]) => reason)).toEqual(['settlement'])
      expect(
        (
          await sql`SELECT FROM payment_settlement_exceptions e JOIN deletion_requests r
        ON e.retention_expires_at=r.purge_before+interval '4320 hours'
        WHERE r.receipt=${holder.receipt} AND e.retention_basis='settlement'
          AND e.payment_reference=${reference}`.execute(db)
        ).rows,
      ).toHaveLength(1)
      expect(
        (
          await sql`SELECT FROM payment_refund_obligations WHERE payment_reference=${reference}`.execute(
            db,
          )
        ).rows,
      ).toHaveLength(0)
      expect(
        (
          await sql`SELECT FROM bookings b JOIN booking_attendees a ON b.id=a.booking_id
        WHERE b.id=${outside} AND b.status='confirmed' AND a.email=${owner.email}`.execute(db)
        ).rows,
      ).toHaveLength(1)
      const events = await db
        .selectFrom('deletion_events')
        .selectAll()
        .where('receipt', '=', holder.receipt)
        .orderBy('occurred_at')
        .execute()
      expect(events.map((e) => e.action)).toEqual([
        'request',
        'dry-run',
        'resume',
        'claim',
        'failure',
        'complete',
      ])
      for (const value of [owner.email, owner.id, personal, reference])
        expect(JSON.stringify(events).includes(value)).toBe(false)
      expect(await status()).toMatchObject({
        state: 'purged',
        unresolvedExternalCopies: 1,
        failedCancellationNotices: 0,
      })
      expect(await b.send(`${team}/status`, { receipt: group.receipt })).toMatchObject({
        state: 'purged',
        failedCancellationNotices: 0,
      })
      expect(
        (
          await sql`SELECT FROM auth."user" WHERE id=${owner.id}
            UNION ALL SELECT FROM auth.organization WHERE id IN (${personal},${id})
            UNION ALL SELECT FROM bookings WHERE id IN (${meeting},${groupMeeting})
            UNION ALL SELECT FROM mail_suppressions WHERE recipient=${owner.email}`.execute(db)
        ).rows,
      ).toHaveLength(0)
      expect(await findMailSuppression(db, owner.email.toUpperCase(), secret)).toBe(
        'mail_complaint',
      )
      const entries = await readExclusions(deps)
      expect(entries.filter((e) => e.subject === owner.id || e.subject === id)).toHaveLength(2)
      const receipts = entries.map((e) => e.receipt)
      const show = vi.fn()
      await replayExclusions(deps, { ask: async () => receipts.pop() ?? '', show })
      expect(show).toHaveBeenCalledWith({ verified: entries.length })
      // Both locales replay the same inventory plus the latest exclusions.
      // Cloud stops once, even with the template switch off. Self-host stays untouched.
      expect(
        (
          await sql`SELECT suspended, generation FROM host_mail_scopes WHERE organization_id IS NULL`.execute(
            db,
          )
        ).rows,
      ).toEqual([{ suspended: mode === 'cloud', generation: mode === 'cloud' ? 2 : 1 }])
      await reuse()
    },
  )
})
