import { createHash, randomUUID } from 'node:crypto'
import {
  createDb,
  type Db,
  hostMailAgentTag,
  hostMailCorrelation,
  operateHostMail,
} from '@hourmere/db'
import { enableCloudEntitlements } from '@hourmere/db/entitlements'
import { createTestDatabase, type TestDatabase } from '@hourmere/db/testing'
import {
  type Mailer,
  type MailMessage,
  renderMailSource,
  type WorkflowSmtpAttemptOutcome,
} from '@hourmere/mail'
import { type BookingEvent, ensureMeetingPollKey } from '@hourmere/scheduling'
import { createNotificationSnapshot } from '@hourmere/scheduling/notification-settings'
import {
  createFixtures,
  createTestTeam,
  createTestUser,
  type TestUser,
} from '@hourmere/scheduling/testing'
import { sql } from 'kysely'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { captureWorkflowBooking } from './capture.ts'
import { createWorkflowDefinition } from './creates.ts'
import { deleteWorkflowDefinition } from './deletes.ts'
import { claimDueWorkflowRuns, WORKFLOW_CLAIM_SECONDS } from './dispatcher.ts'
import {
  attemptWorkflowEmail,
  deliverMarkedWorkflowEmail,
  markWorkflowEmailAttempt,
} from './email-attempt.ts'
import { executeWorkflowClaim } from './execution.ts'
import { applyHostMailControl } from './host-mail-controls.ts'
import { updateWorkflowDefinition } from './updates.ts'

const settings = {
  workflowsEnabled: true,
  workflowTemplates: { mode: 'cloud' as const, enabled: true },
}
const secret = 'synthetic-workflow-mail-test-secret'
const body = 'Please bring your notebook'
const publicUrl = 'https://hourmere.example'
const age = (hours: number) => sql<Date>`clock_timestamp() - ${hours} * interval '1 hour'`
const instant = (date: Date) => Temporal.Instant.fromEpochMilliseconds(date.getTime())

function transport(senderEmail: string) {
  const messages: MailMessage[] = []
  const results: WorkflowSmtpAttemptOutcome[] = []
  const mailer: Mailer = {
    senderEmail,
    async send() {
      throw new Error('Unexpected generic send')
    },
    async sendWorkflowAttempt(message) {
      messages.push(message)
      return results.shift() ?? 'sent'
    },
  }
  return { mailer, messages, results }
}

describe.skipIf(!process.env.DATABASE_URL)('Cloud workflow mail delivery', () => {
  let owned: TestDatabase
  let db: Db
  let bookingNumber = 0
  let core: ReturnType<typeof transport>
  let custom: ReturnType<typeof transport>

  async function proof(stale = false) {
    const { id: scope_id } = await db
      .selectFrom('host_mail_scopes')
      .select('id')
      .where('organization_id', 'is', null)
      .executeTakeFirstOrThrow()
    const id = randomUUID()
    await db
      .insertInto('host_mail_journal')
      .values([
        {
          scope_id,
          id,
          event: 'attempt',
          reason: 'probe_registered',
          evidence_id: hostMailAgentTag(secret, 'test-agent'),
        },
        { scope_id, event: 'outcome', reason: 'probe_passed', evidence_id: id },
        {
          scope_id,
          event: 'outcome',
          reason: 'monitor_heartbeat',
          occurred_at: age(stale ? 0.1 : 0),
        },
      ])
      .execute()
  }

  beforeAll(async () => {
    owned = await createTestDatabase(process.env.DATABASE_URL as string, undefined, {
      tag: 'wf_pilot',
    })
    owned.pool.options.max = 5
    db = createDb(owned.pool)
    enableCloudEntitlements(db)
    await db.transaction().execute((trx) => ensureMeetingPollKey(trx, secret))
    await proof()
  })
  afterAll(async () => {
    await owned?.drop()
  })
  beforeEach(async () => {
    core = transport('core@example.test')
    custom = transport('host@pilot.example.test')
    await db.deleteFrom('notification_email_sends').execute()
    await db.deleteFrom('workflow_mail_reservations').execute()
  })

  async function account(hours = 240) {
    const user = await createTestUser(db)
    await db
      .updateTable('auth.user')
      .set({ createdAt: age(hours) })
      .where('id', '=', user.id)
      .execute()
    return user
  }

  async function space(
    options: {
      author?: TestUser
      activator?: TestUser
      orgHours?: number
      planHours?: number
      approvalHours?: number
    } = {},
  ) {
    const author = options.author ?? (await account())
    const activator = options.activator ?? author
    const team = await createTestTeam(db, [
      { user: author, role: 'owner' },
      ...(activator.id === author.id ? [] : [{ user: activator, role: 'admin' }]),
    ])
    const org = team.id
    await db
      .updateTable('auth.organization')
      .set({ createdAt: age(options.orgHours ?? 240) })
      .where('id', '=', org)
      .execute()
    const planAt = age(options.planHours ?? 240)
    await db
      .insertInto('organization_entitlements')
      .values({ organization_id: org, plan: 'team', updated_at: planAt })
      .execute()
    await db
      .insertInto('organization_entitlement_history')
      .values({
        organization_id: org,
        revision: 1,
        actor: 'test',
        reason: 'pilot',
        before_policy: { plan: null, overrides: {}, revision: 0 },
        after_policy: { plan: 'team', overrides: {}, revision: 1 },
        created_at: planAt,
      })
      .execute()
    await db
      .insertInto('host_mail_scopes')
      .values({
        organization_id: org,
        pilot_approved: true,
        changed_at: age(options.approvalHours ?? 240),
      })
      .execute()
    const eventTypeId = await createFixtures(db).eventType(org, null, {
      hosts: [{ userId: author.id }],
    })
    const context = (user: TestUser) => ({
      ...settings,
      db,
      principal: team.as(user),
      followUpHostNotesEnabled: false,
    })
    const workflow = await createWorkflowDefinition(context(author), {
      owner: { kind: 'team', id: org },
      idempotencyKey: randomUUID(),
      name: 'Preparation',
      scope: { type: 'all_event_types' },
      trigger: { type: 'before_start', offsetMinutes: 90 },
      actions: [
        {
          type: 'email',
          recipients: ['booker'],
          content: { en: { subject: 'Workshop notes', body } },
        },
      ],
      enabled: author.id === activator.id,
    })
    if (author.id !== activator.id)
      await updateWorkflowDefinition(context(activator), workflow.id, {
        expectedRevision: 1,
        enabled: true,
      })
    return { org, author, activator, eventTypeId, workflow, context: context(author) }
  }

  type Space = Awaited<ReturnType<typeof space>>
  async function book(
    s: Space,
    options: {
      email?: string
      previous?: string
      series?: boolean
      handoff?: boolean
      disabled?: boolean
      cancelled?: boolean
      locale?: string
    } = {},
  ) {
    const start = Temporal.Instant.from('2035-01-08T12:00Z').add({ hours: 2 * ++bookingNumber })
    const email = options.email ?? `${randomUUID()}@example.test`
    const bookingId = randomUUID()
    const event: BookingEvent = options.cancelled
      ? { type: 'cancelled', bookingId }
      : options.previous
        ? { type: 'rescheduled', bookingId, start }
        : {
            type: 'created',
            bookingId,
            start,
            ...(options.series && { series: { id: randomUUID(), ordinal: 1, count: 2 } }),
            ...(options.handoff && { handoff: 'replacement' as const }),
          }
    const capture = (trx: Db, enabled: boolean) =>
      captureWorkflowBooking(trx, event, start.subtract({ hours: 72 }), secret, {
        ...settings,
        workflowTemplates: { mode: 'cloud', enabled },
      })
    await db.transaction().execute(async (trx) => {
      if (options.previous)
        await trx
          .updateTable('bookings')
          .set({ status: 'cancelled', cancelled_at: sql`clock_timestamp()` })
          .where('id', '=', options.previous)
          .execute()
      await trx
        .insertInto('bookings')
        .values({
          id: bookingId,
          organization_id: s.org,
          event_type_id: s.eventTypeId,
          required_host_user_ids: [s.author.id],
          manage_token_hash: createHash('sha256').update(randomUUID()).digest(),
          source: 'web',
          ...(options.cancelled && { status: 'cancelled', cancelled_at: new Date() }),
          title: 'Workshop',
          start_at: start.toString(),
          end_at: start.add({ minutes: 30 }).toString(),
          rescheduled_from_id: options.previous ?? null,
          notification_snapshot: JSON.stringify(
            createNotificationSnapshot({ reminders: [], followUps: [] }),
          ),
        })
        .execute()
      await trx
        .insertInto('booking_hosts')
        .values({ booking_id: bookingId, user_id: s.author.id })
        .execute()
      await trx
        .insertInto('booking_attendees')
        .values([
          {
            booking_id: bookingId,
            is_booker: true,
            name: 'Booker',
            email,
            time_zone: 'UTC',
            locale: options.locale ?? 'en',
          },
          {
            booking_id: bookingId,
            is_booker: false,
            name: 'Guest',
            email: 'guest@example.test',
            time_zone: 'UTC',
          },
        ])
        .execute()
      await capture(trx, !options.disabled)
    })
    const row = await db
      .selectFrom('workflow_runs as r')
      .innerJoin('workflow_recipient_claims as c', 'c.run_id', 'r.id')
      .select(['r.id as runId', 'r.due_at', 'c.id as id', 'c.recipient_hash'])
      .where('r.booking_id', '=', bookingId)
      .orderBy('r.due_at')
      .executeTakeFirstOrThrow()
    const { runId, id, recipient_hash } = row
    const clock = { now: instant(row.due_at) }
    const ctx = {
      ...settings,
      db,
      now: () => clock.now,
      followUpHostNotesEnabled: () => false,
      mailer: core.mailer,
      hostMail: {
        mailer: custom.mailer,
        publicUrl,
        agentId: 'test-agent',
        agentTag: hostMailAgentTag(secret, 'test-agent'),
      },
      budget: {
        secret,
        mailSuppressionEnabled: true,
        mailMaxPerHour: 100,
        workflowMailMaxPerHour: 20,
        workflowOwnerMailMaxPerHour: 5,
      },
      captureWebhook: async () => false,
    }
    const due = () => claimDueWorkflowRuns(ctx, { runId })
    const claim = async () => {
      const [lease] = await due()
      if (!lease) throw new Error('Missing workflow lease')
      return lease
    }
    const send = async () => attemptWorkflowEmail(ctx, await claim(), id)
    const recipient = () =>
      db
        .selectFrom('workflow_recipient_claims')
        .selectAll()
        .where('id', '=', id)
        .executeTakeFirstOrThrow()
    const charges = () =>
      db.selectFrom('host_mail_charges').selectAll().where('claim_id', '=', id).execute()
    const attempts = () =>
      db
        .selectFrom('host_mail_attempts')
        .selectAll()
        .where('claim_id', '=', id)
        .orderBy('attempted_at')
        .execute()
    return {
      clock,
      ctx,
      due,
      claim,
      send,
      recipient,
      charges,
      attempts,
      runId,
      id,
      recipient_hash,
      bookingId,
      email,
      replay: () => db.transaction().execute((trx) => capture(trx, true)),
    }
  }

  // Put the previous shared send outside its one-hour window. The separate
  // instance-wide custom charges remain current and must still be counted.
  const ageShared = () =>
    db
      .updateTable('notification_email_sends')
      .set({ sent_at: age(2) })
      .execute()

  async function control(message: MailMessage, purpose: 'unsubscribe' | 'report') {
    const path = purpose === 'unsubscribe' ? 'stop' : 'report'
    const prefix = `${publicUrl}/booking/host-mail/${path}#`
    const token = message.text.split(prefix)[1]?.match(/^[\w-]{43}/)?.[0]
    if (!token) throw new Error('Expected a control in the delivered message')
    await applyHostMailControl(db, { key: secret, token, purpose, ip: '192.0.2.8' })
  }

  it('refuses a stale replica after a key change and pins the key while blocks remain', async () => {
    const s = await space()
    const old = 'old-replica'.repeat(4)
    await expect(
      applyHostMailControl(db, {
        key: old,
        purpose: 'unsubscribe',
        token: 'A'.repeat(43),
        ip: '192.0.2.6',
      }),
    ).rejects.toThrow('key unavailable')
    await db
      .insertInto('host_mail_blocks')
      .values({ organization_id: s.org, mailbox_hash: Buffer.alloc(32) })
      .execute()
    await expect(
      db.transaction().execute((trx) => ensureMeetingPollKey(trx, old)),
    ).rejects.toMatchObject({ code: 'meeting_poll_key_mismatch' })
  })

  it('sends the first message only to the booker via the dedicated sender, without opt-in or tenant branding', async () => {
    const s = await space()
    const data = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAADUlEQVQImWP4////fwAJ+wP9CNHoHgAAAABJRU5ErkJggg==',
      'base64',
    )
    const hash = createHash('sha256').update(data).digest('hex')
    await db
      .insertInto('organization_brand_logos')
      .values({ organization_id: s.org, hash, data })
      .execute()
    await db
      .insertInto('organization_branding')
      .values({ organization_id: s.org, brand_logo: hash, brand_primary_color: '#005544' })
      .execute()
    const b = await book(s)
    await executeWorkflowClaim(b.ctx, await b.claim())
    expect(core.messages).toEqual([])
    expect(custom.messages).toHaveLength(1)
    const message = custom.messages[0]
    if (!message) throw new Error('Expected custom mail')
    expect(message).toMatchObject({
      to: b.email,
      sensitive: true,
      subject: expect.stringContaining('[Booking host]'),
    })
    const [attempt] = await b.attempts()
    const reference = message.hostMailReference
    if (!reference || !attempt) throw new Error('Missing correlation')
    expect(
      attempt.correlation_hash?.equals(
        hostMailCorrelation(secret, 'test-agent', reference, b.email),
      ),
    ).toBe(true)
    expect(JSON.stringify(attempt).includes(reference)).toBe(false)
    const mime = await renderMailSource(message, 'host@pilot.example.test', new Date())
    expect(mime.includes(`X-Hourmere-Reference: ${reference}`)).toBe(true)
    expect(message.replyTo).toBeUndefined()
    expect(message.attachments).toBeUndefined()
    for (const part of [message.text, message.html]) {
      expect(part).toContain(body)
      expect(part).toContain(`${publicUrl}/booking/host-mail/stop#`)
      expect(part).toContain(`${publicUrl}/booking/host-mail/report#`)
      expect(part).not.toMatch(/cid:|#005544|guest@example|<img/i)
    }
    const [charge] = await b.charges()
    expect(charge?.mailbox_hash).not.toEqual(b.recipient_hash)
    expect(charge?.author_hash).toEqual(charge?.activator_hash)
    expect(await b.attempts()).toMatchObject([{ outcome: 'accepted' }])
    expect(await b.due()).toEqual([])
  })

  it.each([
    'author',
    'activator',
    'organization',
    'assignment',
    'reinstatement',
    'missing history',
  ])('enforces the 24-hour cooldown and evidence for %s', async (source) => {
    const s = await space({
      author: await account(source === 'author' ? 23 : 240),
      activator: await account(source === 'activator' ? 23 : 240),
      orgHours: source === 'organization' ? 23 : 240,
      planHours: source === 'assignment' ? 23 : 240,
      approvalHours: source === 'reinstatement' ? 23 : 240,
    })
    if (source === 'missing history')
      await db
        .deleteFrom('organization_entitlement_history')
        .where('organization_id', '=', s.org)
        .execute()
    const b = await book(s)
    expect(await b.send()).toBe('sent')
    expect(custom.messages).toEqual([])
    expect(core.messages).toHaveLength(1)
    expect(core.messages[0]?.text).not.toContain(body)
    expect(await b.charges()).toEqual([])
    expect(await b.due()).toEqual([])
  })

  it('races the last slot of a new account across teams and roles, even after definition deletion', async () => {
    const writer = await account(48)
    const first = await space({ author: writer })
    for (let i = 0; i < 4; i++) expect(await (await book(first)).send()).toBe('sent')
    await deleteWorkflowDefinition(first.context, first.workflow.id, { expectedRevision: 1 })
    const left = await book(await space({ author: writer }))
    const right = await book(await space({ activator: writer }))
    const [a, b] = await Promise.all([left.claim(), right.claim()])
    const results = await Promise.all([
      attemptWorkflowEmail(left.ctx, a, left.id),
      attemptWorkflowEmail(right.ctx, b, right.id),
    ])
    expect(results.sort()).toEqual(['budget_suppressed', 'sent'])
    expect(custom.messages).toHaveLength(5)
    expect(core.messages).toEqual([])
    expect([...(await left.charges()), ...(await right.charges())]).toHaveLength(1)
    expect(
      await db
        .selectFrom('host_mail_charges')
        .select('claim_id')
        .where('organization_id', '=', first.org)
        .execute(),
    ).toHaveLength(4)
    expect(await left.due()).toEqual([])
    expect(await right.due()).toEqual([])
  })

  it.each(['unsubscribe', 'report'] as const)(
    'honors a durable %s block across new bookings while isolating organizations and mailboxes',
    async (purpose) => {
      const s = await space()
      const original = await book(s)
      expect(await original.send()).toBe('sent')
      const message = custom.messages[0]
      if (!message) throw new Error('Expected custom mail')
      await control(message, purpose)
      await db.deleteFrom('host_mail_tokens').where('claim_id', '=', original.id).execute()
      await ageShared()
      const blocked = await book(s, { email: original.email.toUpperCase() })
      expect(await blocked.send()).toBe('budget_suppressed')
      expect(await blocked.charges()).toEqual([])
      expect(await blocked.due()).toEqual([])
      expect(await (await book(s)).send()).toBe('sent')
      expect(await (await book(await space(), { email: original.email })).send()).toBe('sent')
      expect(custom.messages).toHaveLength(3)
      expect(core.messages).toEqual([])
    },
  )

  it('limits a normalized mailbox to two messages across unrelated organizations', async () => {
    const email = `${randomUUID()}@example.test`
    for (const address of [email, email.toUpperCase()]) {
      expect(await (await book(await space(), { email: address })).send()).toBe('sent')
      await ageShared()
    }
    const b = await book(await space(), { email })
    expect(await b.send()).toBe('budget_suppressed')
    expect(custom.messages).toHaveLength(2)
    expect(core.messages).toEqual([])
    expect(await b.charges()).toEqual([])
  })

  it.each([
    'downgrade',
    'author demotion',
    'activator unverified',
    'mailbox block',
    'suppression',
    'stop',
    'lease expiry',
    'SSO enforced',
    'deletion',
    'booker change',
    'host change',
  ])('vetoes %s committed between marking and SMTP without refund or retry', async (race) => {
    const s = await space({ activator: await account() })
    const b = await book(s)
    const lease = await b.claim()
    const marked = await markWorkflowEmailAttempt(b.ctx, lease, b.id)
    if (typeof marked === 'string') throw new Error('Expected an admitted marker')
    expect(marked.message.text).toContain(body)
    const before = await b.charges()
    expect(before).toHaveLength(1)
    switch (race) {
      case 'downgrade':
        await db
          .updateTable('organization_entitlements')
          .set({ plan: 'free', revision: 2 })
          .where('organization_id', '=', s.org)
          .execute()
        break
      case 'author demotion':
        await db
          .updateTable('auth.member')
          .set({ role: 'member' })
          .where('organizationId', '=', s.org)
          .where('userId', '=', s.author.id)
          .execute()
        break
      case 'activator unverified':
        await db
          .updateTable('auth.user')
          .set({ emailVerified: false })
          .where('id', '=', s.activator.id)
          .execute()
        break
      case 'mailbox block':
        await control(marked.message, 'unsubscribe')
        break
      case 'suppression':
        await db
          .insertInto('mail_suppressions')
          .values({ recipient: b.email, reason: 'mail_hard_bounce', suppressed_at: new Date() })
          .execute()
        break
      case 'stop':
        await db
          .updateTable('host_mail_scopes')
          .set({ suspended: true, generation: 2 })
          .where('organization_id', '=', s.org)
          .execute()
        break
      case 'lease expiry':
        b.clock.now = b.clock.now.add({ seconds: WORKFLOW_CLAIM_SECONDS + 1 })
        break
      case 'SSO enforced':
        await db
          .insertInto('sso_policies')
          .values({ organization_id: s.org, require_sso: true })
          .onConflict((oc) => oc.column('organization_id').doUpdateSet({ require_sso: true }))
          .execute()
        break
      case 'deletion':
        await deleteWorkflowDefinition(s.context, s.workflow.id, { expectedRevision: 1 })
        break
      case 'booker change':
        await db
          .updateTable('booking_attendees')
          .set({ email: 'someone-else@example.test' })
          .where('booking_id', '=', b.bookingId)
          .where('is_booker', '=', true)
          .execute()
        break
      case 'host change':
        await db
          .updateTable('booking_hosts')
          .set({ user_id: s.activator.id })
          .where('booking_id', '=', b.bookingId)
          .execute()
        break
    }
    expect(await deliverMarkedWorkflowEmail(b.ctx, lease, b.id, marked)).toBe('budget_suppressed')
    expect(custom.messages).toEqual([])
    expect(core.messages).toEqual([])
    expect(await b.charges()).toEqual(before)
    expect(await b.attempts()).toMatchObject([{ outcome: 'skipped' }])
    expect(await b.recipient()).toMatchObject({ state: 'skipped', next_attempt_at: null })
    expect(await b.due()).toEqual([])
  })

  it.each([
    { scope: 'organization', limit: 5, ageHours: 48 },
    { scope: 'organization', limit: 40, ageHours: 240 },
    { scope: 'account', limit: 20, ageHours: 240 },
  ])(
    'enforces the rolling $scope cap of $limit, ignoring expired charges',
    async ({ scope, limit, ageHours }) => {
      const s = await space({ orgHours: ageHours })
      const first = await book(s)
      expect(await first.send()).toBe('sent')
      const [charge] = await first.charges()
      if (!charge) throw new Error('Missing first charge')
      // Fill the historical window with distinct claims without requiring dozens
      // of SMTP attempts. For the organization case use unrelated account digests.
      const spare = await book(s)
      const rows = await db
        .insertInto('workflow_recipient_claims')
        .values(
          Array.from({ length: limit - 1 }, () => ({
            organization_id: s.org,
            run_id: spare.runId,
            booking_id: spare.bookingId,
            recipient: `attendee:${randomUUID()}`,
            recipient_hash: createHash('sha256').update(randomUUID()).digest(),
          })),
        )
        .returning(['id', 'recipient_hash'])
        .execute()
      await db
        .insertInto('host_mail_charges')
        .values(
          rows.map((row, i) => ({
            claim_id: row.id,
            scope_id: charge.scope_id,
            organization_id: s.org,
            mailbox_hash: row.recipient_hash,
            author_hash: scope === 'account' ? charge.author_hash : row.recipient_hash,
            activator_hash: scope === 'account' ? charge.activator_hash : row.recipient_hash,
            charged_at: age(i === 0 ? 25 : 23),
          })),
        )
        .execute()
      expect(await (await book(s)).send()).toBe('sent')
      expect(await (await book(s)).send()).toBe('budget_suppressed')
      expect(custom.messages).toHaveLength(2)
      expect(core.messages).toEqual([])
    },
  )

  it('carries an authorized timer but never resets the chain on reschedule, even after delivery retention', async () => {
    const s = await space()
    const first = await book(s)
    expect(await first.send()).toBe('sent')
    await ageShared()
    const second = await book(s, { previous: first.bookingId, email: first.email })
    expect(await second.send()).toBe('sent')
    const chain = () =>
      db
        .selectFrom('host_mail_chain_counts')
        .selectAll()
        .where('organization_id', '=', s.org)
        .execute()
    expect(await chain()).toMatchObject([{ root_booking_id: first.bookingId, deliveries: 2 }])
    // Make the chain the only remaining protection, independent of the daily limit.
    for (const table of ['host_mail_attempts', 'host_mail_tokens', 'host_mail_charges'] as const)
      await db.deleteFrom(table).where('claim_id', 'in', [first.id, second.id]).execute()
    await ageShared()
    const third = await book(s, { previous: second.bookingId, email: first.email })
    expect(await third.send()).toBe('budget_suppressed')
    expect(await chain()).toMatchObject([{ root_booking_id: first.bookingId, deliveries: 2 }])
    expect(custom.messages).toHaveLength(2)
    expect(core.messages).toEqual([])
  })

  it('does not open a second address on a rescheduled booking with a newly approved action', async () => {
    const s = await space()
    const first = await book(s)
    expect(await first.send()).toBe('sent')
    await updateWorkflowDefinition(s.context, s.workflow.id, {
      expectedRevision: 1,
      enabled: true,
      trigger: { type: 'booking.rescheduled', delayMinutes: 30 },
    })
    const moved = await book(s, { previous: first.bookingId })
    expect(await moved.send()).toBe('budget_suppressed')
    expect(await moved.charges()).toEqual([])
    expect(custom.messages).toHaveLength(1)
    expect(core.messages).toEqual([])
  })

  it('never backfills an old enrollment on replay or when carrying a timer', async () => {
    const s = await space()
    const first = await book(s, { disabled: true })
    await first.replay()
    expect(await first.send()).toBe('sent')
    await ageShared()
    const second = await book(s, { previous: first.bookingId, email: first.email })
    expect(await second.send()).toBe('sent')
    expect(custom.messages).toEqual([])
    expect(core.messages).toHaveLength(2)
    expect(
      await db
        .selectFrom('host_mail_captures')
        .select('enrollment_id')
        .where('organization_id', '=', s.org)
        .execute(),
    ).toEqual([])
  })

  it.each([
    'series',
    'handoff',
    'missing locale',
    'disabled sender',
    'shared sender',
    'unbounded budget',
    'lost grant',
    'immediate creation',
    'cancellation',
    'suspended scope',
  ])('uses built-in copy for %s before marking', async (reason) => {
    const s = await space()
    if (reason === 'immediate creation' || reason === 'cancellation')
      await updateWorkflowDefinition(s.context, s.workflow.id, {
        expectedRevision: 1,
        enabled: true,
        trigger: {
          type: reason === 'cancellation' ? 'booking.cancelled' : 'booking.created',
          delayMinutes: reason === 'cancellation' ? 30 : 0,
        },
      })
    const b = await book(s, {
      cancelled: reason === 'cancellation',
      series: reason === 'series',
      handoff: reason === 'handoff',
      locale: reason === 'missing locale' ? 'zh-CN' : 'en',
    })
    if (reason === 'shared sender') b.ctx.hostMail.mailer = core.mailer
    if (reason === 'unbounded budget') b.ctx.budget.mailMaxPerHour = 0
    if (reason === 'suspended scope')
      await db
        .updateTable('host_mail_scopes')
        .set({ suspended: true, generation: 2 })
        .where('organization_id', '=', s.org)
        .execute()
    if (reason === 'lost grant')
      await db
        .updateTable('organization_entitlements')
        .set({ revision: 2, overrides: { 'mail.templates': false } })
        .where('organization_id', '=', s.org)
        .execute()
    const ctx = reason === 'disabled sender' ? { ...b.ctx, hostMail: undefined } : b.ctx
    expect(await attemptWorkflowEmail(ctx, await b.claim(), b.id)).toBe('sent')
    expect(custom.messages).toEqual([])
    expect(core.messages).toHaveLength(1)
    expect(core.messages[0]?.text).not.toContain(body)
    expect(core.messages[0]?.html).not.toContain(body)
    if (reason === 'missing locale') expect(core.messages[0]?.subject).toContain('预约即将开始')
    expect(await b.charges()).toEqual([])
  })

  it('only retries proven unsent mail, moving both charges forward with a fresh attempt identity', async () => {
    const b = await book(await space())
    custom.results.push('known_not_sent')
    expect(await b.send()).toBe('retry_scheduled')
    const [before] = await b.charges()
    if (!before) throw new Error('Missing original charge')
    const reservation = () =>
      db
        .selectFrom('workflow_mail_reservations')
        .selectAll()
        .where('claim_id', '=', b.id)
        .executeTakeFirstOrThrow()
    const original = await reservation()
    b.clock.now = b.clock.now.add({ minutes: 1 })
    expect(await b.send()).toBe('sent')
    expect(await b.charges()).toEqual([{ ...before, charged_at: expect.any(Date) }])
    expect((await b.charges())[0]?.charged_at.getTime()).toBeGreaterThan(
      before.charged_at.getTime(),
    )
    const current = await reservation()
    expect(current.id).toEqual(original.id)
    expect(current.reserved_at.getTime()).toBeGreaterThan(original.reserved_at.getTime())
    const attempts = await b.attempts()
    expect(attempts).toMatchObject([{ outcome: 'known_not_sent' }, { outcome: 'accepted' }])
    expect(attempts[0]?.id).not.toEqual(attempts[1]?.id)
    expect(custom.messages[0]?.hostMailReference === custom.messages[1]?.hostMailReference).toBe(
      false,
    )
    expect(
      await db
        .selectFrom('host_mail_chain_counts')
        .select('deliveries')
        .where('root_booking_id', '=', b.bookingId)
        .execute(),
    ).toEqual([{ deliveries: 1 }])
    expect(custom.messages).toHaveLength(2)
    expect(core.messages).toEqual([])
  })

  it('pins an initial fallback when a sender becomes available before the retry', async () => {
    const b = await book(await space())
    core.results.push('known_not_sent')
    expect(
      await attemptWorkflowEmail({ ...b.ctx, hostMail: undefined }, await b.claim(), b.id),
    ).toBe('retry_scheduled')
    b.clock.now = b.clock.now.add({ minutes: 1 })
    expect(await b.send()).toBe('sent')
    expect(custom.messages).toEqual([])
    expect(core.messages).toHaveLength(2)
    expect(core.messages[0]?.text).toEqual(core.messages[1]?.text)
    expect(await b.charges()).toEqual([])
  })

  it('does not switch senders when a custom retry loses its authorization', async () => {
    const b = await book(await space())
    custom.results.push('known_not_sent')
    expect(await b.send()).toBe('retry_scheduled')
    const before = await b.charges()
    b.clock.now = b.clock.now.add({ minutes: 1 })
    expect(
      await attemptWorkflowEmail({ ...b.ctx, hostMail: undefined }, await b.claim(), b.id),
    ).toBe('budget_suppressed')
    expect(custom.messages).toHaveLength(1)
    expect(core.messages).toEqual([])
    expect(await b.charges()).toEqual(before)
    expect(await b.due()).toEqual([])
  })

  it.each(['delivery_unknown', 'rejected', 'abandoned'] as const)(
    'keeps %s final and retains the charge',
    async (outcome) => {
      const b = await book(await space())
      const lease = await b.claim()
      if (outcome === 'abandoned') {
        expect(await markWorkflowEmailAttempt(b.ctx, lease, b.id)).toMatchObject({
          message: { to: b.email },
        })
      } else {
        custom.results.push(outcome)
        expect(await attemptWorkflowEmail(b.ctx, lease, b.id)).toBe(outcome)
      }
      b.clock.now = b.clock.now.add({ seconds: WORKFLOW_CLAIM_SECONDS + 1 })
      expect(await b.due()).toEqual([])
      expect(await attemptWorkflowEmail(b.ctx, lease, b.id)).toBe('stale')
      expect(await b.attempts()).toMatchObject([
        { outcome: outcome === 'abandoned' ? 'delivery_unknown' : outcome },
      ])
      expect(await b.charges()).toHaveLength(1)
      expect(custom.messages).toHaveLength(outcome === 'abandoned' ? 0 : 1)
      expect(core.messages).toEqual([])
    },
  )

  it('suspends on the second distinct report in the intake transaction, and refuses early resume', async () => {
    const s = await space()
    for (const suspended of [false, true]) {
      const b = await book(s)
      await b.send()
      const sent = custom.messages.at(-1)
      if (!sent) throw new Error('Missing host message')
      await control(sent, 'report')
      await control(sent, 'report')
      expect(
        await db
          .selectFrom('host_mail_scopes')
          .select(['suspended', 'generation'])
          .where('organization_id', '=', s.org)
          .executeTakeFirst(),
      ).toEqual({ suspended, generation: suspended ? 2 : 1 })
    }
    await expect(
      operateHostMail(
        db,
        s.org,
        { action: 'resume', operator: 'ops', ticket: 'investigation', expectedRevision: 2 },
        secret,
        hostMailAgentTag(secret, 'test-agent'),
      ),
    ).rejects.toThrow('recovery blocked')
    expect(await (await book(s)).send()).toBe('sent')
    expect(custom.messages).toHaveLength(2)
    expect(core.messages).toHaveLength(1)
  })

  describe('restored sender evidence', () => {
    let prior: Db
    let isolated: TestDatabase
    beforeAll(async () => {
      prior = db
      isolated = await createTestDatabase(process.env.DATABASE_URL as string)
      db = createDb(isolated.pool)
      enableCloudEntitlements(db)
      await db.transaction().execute((tx) => ensureMeetingPollKey(tx, secret))
      await proof()
    })
    afterAll(async () => {
      db = prior
      await isolated?.drop()
    })
    it('latches a stale monitor heartbeat at handoff after marking and never retries', async () => {
      // Restore a snapshot with a still-valid daily proof but no recent heartbeat.
      const b = await book(await space())
      const lease = await b.claim()
      const marked = await markWorkflowEmailAttempt(b.ctx, lease, b.id)
      if (typeof marked === 'string') throw new Error('Missing admission')
      await sql`TRUNCATE host_mail_journal`.execute(db)
      await proof(true)
      expect(await deliverMarkedWorkflowEmail(b.ctx, lease, b.id, marked)).toBe('budget_suppressed')
      expect(custom.messages).toHaveLength(0)
      expect(await b.attempts()).toMatchObject([{ outcome: 'skipped' }])
      expect(await b.charges()).toHaveLength(1)
      await proof()
      expect(
        await operateHostMail(createDb(isolated.pool), null, { action: 'show' }, secret),
      ).toMatchObject({ suspended: true, revision: 2, recent: [{ reason: 'monitor_stale' }] })
      expect(await b.due()).toEqual([])
    })
  })
})
