import { randomBytes, randomUUID } from 'node:crypto'
import {
  acceptHostMailProbe,
  createDb,
  type Db,
  evaluateHostMail,
  hostMailAgentTag,
  hostMailCorrelation,
  hostMailHealth,
  lockHostMailMonitor,
  operateHostMail,
  recordHostMailFault,
} from '@hourmere/db'
import { createTestDatabase, type TestDatabase } from '@hourmere/db/testing'
import type { Mailer, MailMessage } from '@hourmere/mail'
import { sql } from 'kysely'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { executionFixture } from '../../../packages/db/src/workflow-storage-execution-protections.ts'
import { loadConfig } from './config.ts'
import { parseHostMailCommand, runHostMailCli } from './host-mail-cli.ts'
import { hostMailMonitorJob, monitorHostMail } from './host-mail-monitor.ts'
import { hostMailTestSettings } from './host-mail-testing.ts'

const key = randomBytes(32).toString('hex')
const cloud = {
  ...hostMailTestSettings,
  HOURMERE_DEPLOYMENT: 'cloud',
  SIGNUP: 'open',
  CLOUD_DEFAULT_PLAN: 'team',
  FOLLOW_UP_HOST_NOTES_ENABLED: 'false',
  CLOUD_WORKFLOW_TEMPLATES_ENABLED: 'true',
  BETTER_AUTH_SECRET: key,
}
const who = { operator: 'oncall_A', ticket: 'INC-456' }
const agentId = cloud.CLOUD_HOST_MAIL_AGENT_ID
const agentTag = hostMailAgentTag(key, agentId)
const resume = { action: 'resume' as const, expectedRevision: 2, ...who }
const changes = ['--expected-revision', '1', '--operator', who.operator, '--ticket', who.ticket]

it('requires explicit scoped and revision-bound operator writes', () => {
  const command = ['suspend', 'instance', ...changes]
  expect(parseHostMailCommand(command)).toEqual({
    organizationId: null,
    command: { action: 'suspend', expectedRevision: 1, ...who },
  })
  for (const invalid of [
    ['resume', 'instance'],
    ['show', 'instance', ...changes],
    ['resume', 'all', ...changes],
    ['resume', randomUUID(), ...changes, '--review', 'a'.repeat(64)],
    command.slice(0, -2),
    [...command, '--operator', 'other'],
    [...command.slice(0, -1), 'secret@example.test'],
  ])
    expect(() => parseHostMailCommand(invalid)).toThrow()
})

it('keeps intake during rollback and requires fresh proof on key or sender changes', () => {
  const env = { ...cloud, DATABASE_URL: 'postgres://unused/unused' }
  const active = loadConfig(env)
  const off = loadConfig({ ...env, CLOUD_WORKFLOW_TEMPLATES_ENABLED: 'false' })
  expect(off.hostMail).toBeUndefined()
  expect(off.hostFeedback?.agentTag === active.hostFeedback?.agentTag).toBe(true)
  for (const patch of [
    { CLOUD_HOST_MAIL_WEBHOOK_SECRET: 'different-synthetic-key' },
    { CLOUD_HOST_MAIL_FROM: 'ops@sink.hourmere.example' },
  ])
    expect(
      loadConfig({ ...env, ...patch }).hostFeedback?.agentTag === active.hostFeedback?.agentTag,
    ).toBe(false)
  expect(() =>
    loadConfig({ ...env, CLOUD_HOST_MAIL_WEBHOOK_SECRET: env.MAIL_WEBHOOK_SECRET }),
  ).toThrow()
  expect(() =>
    loadConfig({ ...env, CLOUD_HOST_MAIL_PROBE_RECIPIENT: 'bad+alias@example.test' }),
  ).toThrow()
})

describe.skipIf(!process.env.DATABASE_URL)('Cloud sender operations', () => {
  let database: TestDatabase
  let db: Db
  let scope_id: string
  beforeAll(async () => {
    database = await createTestDatabase(process.env.DATABASE_URL as string)
    db = createDb(database.pool)
  })
  afterAll(async () => database?.drop())
  beforeEach(async () => {
    // Reset only private sender fixtures in this file's throwaway database.
    await sql`TRUNCATE host_mail_journal,host_mail_scopes CASCADE`.execute(db)
    await sql`INSERT INTO host_mail_scopes DEFAULT VALUES`.execute(db)
    scope_id = await db.transaction().execute(lockHostMailMonitor)
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })
  async function seed(proofHours = 1, heartbeatMinutes = 1, tag = agentTag) {
    const id = randomUUID()
    const occurred_at = sql<Date>`statement_timestamp()-${proofHours}*interval '1 hour'`
    await db
      .insertInto('host_mail_journal')
      .values([
        {
          id,
          scope_id,
          event: 'attempt',
          reason: 'probe_registered',
          evidence_id: tag,
          occurred_at,
        },
        { scope_id, event: 'outcome', reason: 'probe_passed', evidence_id: id, occurred_at },
        {
          scope_id,
          event: 'outcome',
          reason: 'monitor_heartbeat',
          occurred_at: sql`statement_timestamp()-${heartbeatMinutes}*interval '1 minute'`,
        },
      ])
      .execute()
  }
  const state = () =>
    operateHostMail(createDb(database.pool), null, { action: 'show' }, key, agentTag)
  const run = () => db.transaction().execute((tx) => evaluateHostMail(tx, agentTag))

  it('registers one exact daily probe before SMTP and does not release the startup stop automatically', async () => {
    const sent: MailMessage[] = []
    const mailer: Mailer = {
      async send() {
        throw new Error()
      },
      async sendWorkflowAttempt(message) {
        sent.push(message)
        const ref = message.hostMailReference ?? ''
        await db.transaction().execute(async (tx) => {
          await lockHostMailMonitor(tx)
          expect(
            await acceptHostMailProbe(
              tx,
              hostMailCorrelation(key, agentId, ref, 'other@example.test'),
            ),
          ).toBe(false)
          expect(
            await acceptHostMailProbe(tx, hostMailCorrelation(key, agentId, ref, message.to)),
          ).toBe(true)
        })
        return 'sent'
      },
    }
    const deps = {
      db,
      key,
      agentTag,
      agentId,
      probe: { mailer, recipient: cloud.CLOUD_HOST_MAIL_PROBE_RECIPIENT },
    }
    expect(hostMailMonitorJob(deps).schedule?.cron).toBe('* * * * *')
    expect(hostMailMonitorJob().schedule).toBeUndefined()
    const logs = vi.spyOn(console, 'error').mockImplementation(() => {})
    await Promise.all([monitorHostMail(deps), monitorHostMail(deps)])
    expect(sent).toHaveLength(1)
    expect(sent[0]?.sensitive).toBe(true)
    expect(logs).toHaveBeenCalledTimes(1)
    expect(await state()).toMatchObject({
      suspended: true,
      revision: 2,
      health: { reason: null },
      metrics: { n: 0 },
    })
    expect(await operateHostMail(db, null, resume, key, agentTag)).toMatchObject({
      revision: 3,
      suspended: false,
    })
    await monitorHostMail({ ...deps, probe: undefined })
    expect(await state()).toMatchObject({ suspended: false, revision: 3 })
    expect(sent).toHaveLength(1)
    const audit = JSON.stringify([
      logs.mock.calls,
      await db.selectFrom('host_mail_journal').selectAll().execute(),
    ])
    for (const value of [sent[0]?.hostMailReference, sent[0]?.to, key, who.operator, who.ticket])
      expect(!!value && !audit.includes(value)).toBe(true)
  })

  it.each(['expired', 'stale', 'timeout', 'failed'] as const)(
    'latches %s proof or health across restart',
    async (mode) => {
      await seed(mode === 'expired' ? 24 : 1, mode === 'stale' ? 6 : 1)
      if (mode === 'timeout')
        await db
          .insertInto('host_mail_journal')
          .values({
            scope_id,
            event: 'attempt',
            reason: 'probe_registered',
            evidence_id: agentTag,
            occurred_at: sql`statement_timestamp()-interval '15 minutes'`,
          })
          .execute()
      if (mode === 'failed')
        await db
          .transaction()
          .execute((tx) => recordHostMailFault(tx, 'proof_failed', randomBytes(32)))
      const reason =
        mode === 'expired' ? 'proof_expired' : mode === 'stale' ? 'monitor_stale' : 'proof_failed'
      expect(await run()).toMatchObject([{ reason }])
      expect(await run()).toEqual([])
      expect(await state()).toMatchObject({ suspended: true, revision: 2, health: { reason } })
      await expect(operateHostMail(db, null, resume, key, agentTag)).rejects.toThrow('blocked')
      await seed(0, 0)
      expect(await run()).toEqual([])
      expect(await state()).toMatchObject({ suspended: true, health: { reason: null } })
    },
  )

  it('requires a new proof and exact incident review for unresolved signed feedback after fifteen minutes', async () => {
    await seed()
    const event = randomUUID()
    await db
      .insertInto('mail_feedback_events')
      .values({
        provider_event_id: event,
        event_type: 'complaint',
        recipient_hash: randomBytes(32),
        occurred_at: new Date(),
      })
      .execute()
    await db.insertInto('host_mail_feedback').values({ provider_event_id: event }).execute()
    expect(await run()).toEqual([])
    await db
      .updateTable('host_mail_feedback')
      .set({ received_at: sql`statement_timestamp()-interval '15 minutes'` })
      .execute()
    expect(await run()).toMatchObject([{ reason: 'unresolved_feedback' }])
    const review = (await hostMailHealth(db, agentTag)).review ?? ''
    await expect(operateHostMail(db, null, { ...resume, review }, key, agentTag)).rejects.toThrow(
      'blocked',
    )
    await db
      .transaction()
      .execute((tx) => recordHostMailFault(tx, 'malformed_feedback', randomBytes(32)))
    await seed(0, 0)
    await expect(operateHostMail(db, null, { ...resume, review }, key, agentTag)).rejects.toThrow(
      'blocked',
    )
    await expect(operateHostMail(db, null, resume, key, agentTag)).rejects.toThrow('blocked')
    const latest = (await hostMailHealth(db, agentTag)).review ?? ''
    await operateHostMail(db, null, { ...resume, review: latest }, key, agentTag)
    expect(await run()).toEqual([])
    expect(await state()).toMatchObject({
      suspended: false,
      health: { unmatched: 1, malformed: 1, review: null },
    })
  })

  it('persists manual CLI stops, rejects stale revisions, and refuses a local release under a global stop', async () => {
    const env = { ...cloud, DATABASE_URL: database.url }
    const config = loadConfig(env)
    await seed(1, 1, config.hostFeedback?.agentTag)
    const { team } = await executionFixture(database.pool)
    await db.insertInto('host_mail_scopes').values({ organization_id: team }).execute()
    const out = vi.spyOn(console, 'log').mockImplementation(() => {})
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const cli = (action: string, scope: string, rev: string) =>
      runHostMailCli([action, scope, changes[0] ?? '', rev, ...changes.slice(2)], env)
    expect(await cli('suspend', team, '1')).toBe(0)
    expect(await cli('suspend', 'instance', '1')).toBe(0)
    expect(await cli('resume', 'instance', '1')).toBe(1)
    expect(await cli('resume', team, '2')).toBe(1)
    expect(await runHostMailCli(['show', team], env)).toBe(0)
    expect(JSON.parse(String(out.mock.calls.at(-1)?.[0]))).toMatchObject({
      revision: 2,
      suspended: true,
      instanceSuspended: true,
    })
    expect(await cli('resume', 'instance', '2')).toBe(0)
    expect(await cli('resume', team, '2')).toBe(0)
    expect(
      await runHostMailCli(['show', 'instance'], { ...env, HOURMERE_DEPLOYMENT: 'self-hosted' }),
    ).toBe(1)
    const output = JSON.stringify([out.mock.calls, errors.mock.calls])
    for (const value of [key, who.ticket, who.operator, database.url])
      expect(output.includes(value)).toBe(false)
    const changesMade = await db
      .selectFrom('host_mail_journal')
      .select(['event', 'actor', 'evidence_id', 'was_suspended', 'suspended'])
      .where('actor', '=', 'operator')
      .execute()
    expect(changesMade).toHaveLength(4)
    expect(changesMade.every((row) => row.evidence_id && row.was_suspended !== row.suspended)).toBe(
      true,
    )
  })

  async function cohort() {
    const f = await executionFixture(database.pool)
    const scope = await db
      .insertInto('host_mail_scopes')
      .values({ organization_id: f.team })
      .returning('id')
      .executeTakeFirstOrThrow()
    async function submit(type?: 'soft_bounce' | 'complaint', late = false) {
      const { claim } = await f.capture()
      const hash = randomBytes(32)
      const target = { scope_id: scope.id, claim_id: claim }
      await db
        .insertInto('host_mail_charges')
        .values({
          ...target,
          organization_id: f.team,
          mailbox_hash: hash,
          author_hash: hash,
          activator_hash: hash,
        })
        .execute()
      await db
        .insertInto('host_mail_attempts')
        .values({
          ...target,
          outcome: 'accepted',
          correlation_hash: hash,
          attempted_at: late ? sql`statement_timestamp()-interval '8 days'` : new Date(),
        })
        .execute()
      if (!type) return
      const event = randomUUID()
      await db
        .insertInto('mail_feedback_events')
        .values({
          provider_event_id: event,
          event_type: type,
          recipient_hash: hash,
          occurred_at: new Date(),
        })
        .execute()
      await db
        .insertInto('host_mail_feedback')
        .values({ provider_event_id: event, correlation_hash: hash })
        .execute()
    }
    return { team: f.team, submit }
  }

  it('alerts once per scope at ten percent and blocks instance recovery during an active rate breach', async () => {
    await seed()
    const { submit } = await cohort()
    for (let i = 0; i < 20; i++) await submit(i < 2 ? 'soft_bounce' : undefined)
    expect((await run()).map((a) => a.reason)).toEqual(['soft_alert', 'soft_alert'])
    expect(await run()).toEqual([])
    await submit('complaint')
    expect((await run()).map((a) => a.reason)).toEqual(['complaint'])
    await submit('complaint')
    expect((await run()).map((a) => a.reason)).toEqual(['complaint_rate'])
    expect(await state()).toMatchObject({
      suspended: true,
      metrics: { n: 22, complaints: 2, soft: 2 },
    })
    await expect(operateHostMail(db, null, resume, key, agentTag)).rejects.toThrow('blocked')
  })

  it('rolls the scope change back if audit fails', async () => {
    await sql`ALTER TABLE host_mail_journal ADD CONSTRAINT fail_audit CHECK (event <> 'suspend')`.execute(
      db,
    )
    await expect(
      operateHostMail(db, null, { ...resume, action: 'suspend', expectedRevision: 1 }, key),
    ).rejects.toMatchObject({ code: '23514' })
    await sql`ALTER TABLE host_mail_journal DROP CONSTRAINT fail_audit`.execute(db)
    expect(await state()).toMatchObject({ revision: 1, suspended: false })
  })

  it('pages a late complaint once, reviews it without erasing it, then stops again on a new incident', async () => {
    await seed()
    const { team, submit } = await cohort()
    const complaint = () => submit('complaint', true)
    await complaint()
    expect((await run()).map((a) => a.reason)).toEqual(['late_complaint', 'complaint'])
    expect(await run()).toEqual([])
    await operateHostMail(db, team, resume, key, agentTag)
    expect(await run()).toEqual([])
    expect(await state()).toMatchObject({ suspended: false, metrics: { n: 0 } })
    await complaint()
    expect((await run()).map((a) => a.reason)).toEqual(['late_complaint', 'complaint'])
    expect(
      await db.selectFrom('host_mail_feedback').select('provider_event_id').execute(),
    ).toHaveLength(2)
  })
})
