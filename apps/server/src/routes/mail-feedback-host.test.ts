import { createHmac, randomBytes, randomUUID } from 'node:crypto'
import { OpenAPIHono } from '@hono/zod-openapi'
import {
  createDb,
  type Db,
  evidenceHandle,
  findMailSuppression,
  hostMailAgentTag,
  hostMailCorrelation,
  hostMailHealth,
  mailFeedbackRecipientHash,
} from '@hourmere/db'
import { createTestDatabase, type TestDatabase } from '@hourmere/db/testing'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { executionFixture } from '../../../../packages/db/src/workflow-storage-execution-protections.ts'
import { MAIL_FEEDBACK_PATH, mountMailFeedback } from './mail-feedback.ts'

const agentId = 'synthetic-dedicated-agent'
const key = randomBytes(32).toString('hex')
const coreSecret = randomBytes(32).toString('hex')
const hostSecret = randomBytes(32).toString('hex')

function endpoint(db: Db) {
  const app = new OpenAPIHono()
  mountMailFeedback(app, async (_, next) => next(), {
    db,
    secret: coreSecret,
    recipientHashSecret: key,
    hostMail: { agentId, secret: hostSecret, agentTag: hostMailAgentTag(key, agentId) },
  })
  return async (payload: unknown, secret = hostSecret) => {
    const body = typeof payload === 'string' ? payload : JSON.stringify(payload)
    const mac = createHmac('sha256', secret).update(body).digest('base64')
    return app.request(MAIL_FEEDBACK_PATH, {
      method: 'POST',
      body,
      headers: {
        'producer-signature': `ts=${Date.now()};s=${encodeURIComponent(mac)};s-algorithm=HmacSHA256`,
      },
    })
  }
}

function message(
  reference: string,
  email: string,
  object: 'hardbounce' | 'softbounce' | 'fbl_complaint',
) {
  return {
    request_id: String(randomUUID()),
    email_info: { client_reference: reference, subject: 'private-copy' },
    event_data: [
      {
        object,
        details: [
          object === 'fbl_complaint'
            ? { fblFrom: email }
            : {
                bounced_recipient: email,
                time: new Date().toISOString(),
                reason: 'private-label',
                diagnostic_message: 'private-response',
              },
        ],
      },
    ],
  }
}
function batch(...messages: ReturnType<typeof message>[]) {
  return {
    webhook_request_id: randomUUID(),
    mailagent_key: agentId,
    event_name: messages.flatMap((m) => m.event_data.map((d) => d.object)),
    event_message: messages,
  }
}

describe.skipIf(!process.env.DATABASE_URL)(
  'signed dedicated-agent feedback, including during rollback',
  () => {
    let database: TestDatabase
    let db: Db
    beforeAll(async () => {
      database = await createTestDatabase(process.env.DATABASE_URL as string)
      db = createDb(database.pool)
    })
    afterAll(async () => database?.drop())

    async function attempt(email: string, outcome = 'accepted') {
      const f = await executionFixture(database.pool)
      const { claim } = await f.capture()
      const scope = await db
        .insertInto('host_mail_scopes')
        .values({ organization_id: f.team })
        .returning('id')
        .executeTakeFirstOrThrow()
      await db
        .insertInto('host_mail_charges')
        .values({
          scope_id: scope.id,
          claim_id: claim,
          organization_id: f.team,
          mailbox_hash: randomBytes(32),
          author_hash: randomBytes(32),
          activator_hash: randomBytes(32),
        })
        .execute()
      const reference = randomUUID()
      const correlation = hostMailCorrelation(key, agentId, reference, email)
      const row = await db
        .insertInto('host_mail_attempts')
        .values({ scope_id: scope.id, claim_id: claim, correlation_hash: correlation, outcome })
        .returning('id')
        .executeTakeFirstOrThrow()
      const state = () =>
        db
          .selectFrom('host_mail_scopes')
          .select(['suspended', 'generation'])
          .where('id', '=', scope.id)
          .executeTakeFirstOrThrow()
      const links = () =>
        db
          .selectFrom('host_mail_feedback as f')
          .innerJoin('mail_feedback_events as e', 'e.provider_event_id', 'f.provider_event_id')
          .select(['f.attempt_id', 'f.scope_id', 'e.event_type', 'e.reason'])
          .where('f.correlation_hash', '=', correlation)
          .execute()
      return { id: row.id, scope: scope.id, reference, state, links }
    }

    it('only accepts the signed hard bounce for the registered probe and excludes it from incident counts', async () => {
      const post = endpoint(db)
      const email = 'probe+unique@example.test'
      const reference = randomUUID()
      const tag = hostMailAgentTag(key, agentId)
      const id = evidenceHandle(hostMailCorrelation(key, agentId, reference, email))
      const instance = await db
        .selectFrom('host_mail_scopes')
        .select('id')
        .where('organization_id', 'is', null)
        .executeTakeFirstOrThrow()
      await db
        .insertInto('host_mail_journal')
        .values([
          {
            scope_id: instance.id,
            event: 'attempt',
            actor: 'worker',
            reason: 'probe_registered',
            id,
            evidence_id: tag,
          },
          { scope_id: instance.id, event: 'outcome', actor: 'worker', reason: 'monitor_heartbeat' },
        ])
        .execute()
      const before = await hostMailHealth(db, tag)
      const probe = message(reference, email, 'hardbounce')
      expect((await post(batch(probe), coreSecret)).status).toBe(401)
      expect((await hostMailHealth(db, tag)).proof).toBeNull()
      expect((await post(batch(probe))).status).toBe(200)
      expect((await post(batch(probe))).status).toBe(200)
      const health = await hostMailHealth(db, tag)
      expect(health.proof).not.toBeNull()
      expect(health.unmatched).toBe(before.unmatched)
      expect(health.reason).toBeNull()
      expect(
        await db
          .selectFrom('host_mail_journal')
          .select('id')
          .where('reason', '=', 'probe_passed')
          .where('evidence_id', '=', id)
          .execute(),
      ).toHaveLength(1)
      const suspension = {
        mailagent_key: agentId,
        webhook_request_id: randomUUID(),
        event_name: ['provider_suspended'],
      }
      expect((await post(suspension)).status).toBe(200)
      expect((await hostMailHealth(db, tag)).reason).toBe('provider_suspended')
      expect(
        await db
          .selectFrom('host_mail_scopes')
          .select('suspended')
          .where('id', '=', instance.id)
          .executeTakeFirstOrThrow(),
      ).toEqual({ suspended: true })
    })

    it('binds the agent and key in both directions and isolates same-address sends across tenants', async () => {
      const address = 'shared@example.test'
      const a = await attempt(address)
      const b = await attempt(address)
      const one = message(a.reference, address, 'softbounce')
      const two = message(b.reference, ' SHARED@example.test ', 'fbl_complaint')
      const payload = batch(two, one, one)
      const post = endpoint(db)
      expect((await post(payload, coreSecret)).status).toBe(401)
      expect((await post({ ...payload, mailagent_key: 'another-agent' })).status).toBe(401)
      expect(await findMailSuppression(db, address, key)).toBeUndefined()
      expect(await a.links()).toEqual([])
      expect(await b.links()).toEqual([])
      const log = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        expect((await post(payload)).status).toBe(200)
        expect(await (await endpoint(db)(payload)).json()).toEqual({ duplicate: true })
        expect(await (await post(batch(one, two))).json()).toEqual({ duplicate: true })
        expect(await a.links()).toEqual([
          { attempt_id: a.id, scope_id: a.scope, event_type: 'soft_bounce', reason: null },
        ])
        expect(await b.links()).toEqual([
          { attempt_id: b.id, scope_id: b.scope, event_type: 'complaint', reason: null },
        ])
        expect(await a.state()).toEqual({ suspended: false, generation: 1 })
        expect(await b.state()).toEqual({ suspended: true, generation: 2 })
        expect(await findMailSuppression(db, address, key)).toBe('mail_complaint')
        const evidence = await Promise.all([
          db.selectFrom('host_mail_feedback').selectAll().execute(),
          db.selectFrom('mail_feedback_requests').selectAll().execute(),
          db.selectFrom('mail_feedback_events').selectAll().execute(),
          db.selectFrom('host_mail_journal').selectAll().execute(),
        ])
        const output = JSON.stringify([evidence, log.mock.calls])
        for (const privateValue of [
          address,
          a.reference,
          b.reference,
          payload.webhook_request_id,
          one.request_id,
          agentId,
          'private-',
          key,
          hostSecret,
        ])
          expect(output.includes(privateValue)).toBe(false)
      } finally {
        log.mockRestore()
      }
    })

    it('preserves pending evidence and suppression through restart, then attributes a proven unknown exactly once', async () => {
      const email = 'pending@example.test'
      const a = await attempt(email, 'dispatching')
      const complaint = message(a.reference, email, 'fbl_complaint')
      const post = endpoint(db)
      expect((await post(batch(complaint))).status).toBe(200)
      expect(await findMailSuppression(db, email, key)).toBe('mail_complaint')
      expect(await a.links()).toMatchObject([{ attempt_id: null, scope_id: null }])
      expect((await a.state()).suspended).toBe(false)
      await db
        .updateTable('host_mail_attempts')
        .set({ outcome: 'delivery_unknown' })
        .where('id', '=', a.id)
        .execute()
      const later = endpoint(createDb(database.pool))
      expect(await (await later(batch(complaint))).json()).toEqual({ duplicate: true })
      expect(await a.links()).toMatchObject([{ attempt_id: a.id, scope_id: a.scope }])
      expect(await a.state()).toEqual({ suspended: true, generation: 2 })
    })

    it('quarantines conflicting cross-batch references before pending attribution', async () => {
      const email = 'conflict@example.test'
      const first = await attempt(email, 'dispatching')
      const second = await attempt(email)
      const event = message(first.reference, email, 'fbl_complaint')
      const post = endpoint(db)
      await post(batch(event))
      await db
        .updateTable('host_mail_attempts')
        .set({ outcome: 'accepted' })
        .where('id', '=', first.id)
        .execute()
      await post(
        batch({
          ...event,
          email_info: { ...event.email_info, client_reference: second.reference },
        }),
      )
      expect(await first.links()).toEqual([])
      expect(await second.links()).toEqual([])
      expect((await first.state()).suspended).toBe(false)
      expect((await second.state()).suspended).toBe(false)
      expect(await findMailSuppression(db, email, key)).toBe('mail_complaint')
    })

    it('never guesses an organization for an ambiguous, missing, wrong-mailbox or contradicted reference', async () => {
      const email = 'ambiguous@example.test'
      const wrong = 'other-recipient@example.test'
      const a = await attempt(email)
      const b = await attempt(email, 'known_not_sent')
      const ambiguous = message(a.reference, email, 'fbl_complaint')
      const result = await endpoint(db)(
        batch(
          ambiguous,
          { ...ambiguous, email_info: { ...ambiguous.email_info, client_reference: b.reference } },
          message('', email, 'fbl_complaint'),
          message(a.reference, wrong, 'fbl_complaint'),
          message(b.reference, email, 'fbl_complaint'),
        ),
      )
      expect(result.status).toBe(200)
      expect(await a.links()).toEqual([])
      expect(await b.links()).toMatchObject([{ scope_id: null, attempt_id: null }])
      expect((await a.state()).suspended).toBe(false)
      expect((await b.state()).suspended).toBe(false)
      const pending = await db
        .selectFrom('host_mail_feedback as f')
        .innerJoin('mail_feedback_events as e', 'e.provider_event_id', 'f.provider_event_id')
        .select('f.attempt_id')
        .where(
          'e.recipient_hash',
          'in',
          [email, wrong].map((address) => mailFeedbackRecipientHash(address, key)),
        )
        .execute()
      expect(pending).toEqual(Array(4).fill({ attempt_id: null }))
      expect(await findMailSuppression(db, wrong, key)).toBe('mail_complaint')
    })

    it('applies mailbox protection but never guesses attribution from malformed delivery IDs', async () => {
      const post = endpoint(db)
      const email = 'invalid-envelope@example.test'
      const a = await attempt(email)
      const hard = message(a.reference, email, 'hardbounce')
      const other = 'missing-agent@example.test'
      await post({ ...batch(message(a.reference, other, 'fbl_complaint')), mailagent_key: null })
      expect(await findMailSuppression(db, other, key)).toBe('mail_complaint')
      expect(await (await post({ ...batch(hard), webhook_request_id: null })).json()).toEqual({
        skipped: 1,
      })
      expect(await findMailSuppression(db, email, key)).toBe('mail_hard_bounce')
      const complaint = { ...message(a.reference, email, 'fbl_complaint'), request_id: '' }
      expect(await (await post(batch(complaint))).json()).toEqual({ skipped: 1 })
      expect(await findMailSuppression(db, email, key)).toBe('mail_complaint')
      expect(await a.links()).toEqual([])
      expect((await a.state()).suspended).toBe(false)
    })

    it('keeps erased suppression private and records skipped and malformed signed feedback without losing valid siblings', async () => {
      const email = 'erased@example.test'
      await db
        .insertInto('erased_mail_suppressions')
        .values({
          recipient_hash: mailFeedbackRecipientHash(email, key),
          reason: 'mail_soft_bounce',
        })
        .execute()
      const post = endpoint(db)
      const valid = message(randomUUID(), email, 'hardbounce')
      const payload = {
        ...batch(valid),
        event_message: [
          null,
          valid,
          { ...valid, event_data: [{ object: 'softbounce', details: [] }] },
        ],
      }
      const faults = () =>
        db
          .selectFrom('host_mail_journal')
          .select('id')
          .where('reason', '=', 'malformed_feedback')
          .execute()
      const before = (await faults()).length
      expect(await (await post(payload)).json()).toEqual({ skipped: 2 })
      expect(await (await post(payload)).json()).toEqual({ duplicate: true, skipped: 2 })
      expect(await (await post('{malformed')).json()).toEqual({ skipped: 1 })
      expect(await faults()).toHaveLength(before + 2)
      expect(await findMailSuppression(db, email, key)).toBe('mail_hard_bounce')
      expect(
        await db
          .selectFrom('mail_suppressions')
          .selectAll()
          .where('recipient', '=', email)
          .execute(),
      ).toEqual([])
    })
  },
)
