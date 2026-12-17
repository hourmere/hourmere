import { randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { PurgeTarget } from './deletion-erasure.ts'
import {
  expireRetention,
  hasRetentionResidue,
  pinDeletionCredentials,
  retainDeletionBatch,
} from './deletion-retention.ts'
import { createDb, type Db } from './index.ts'
import {
  clearMailSuppression,
  findMailSuppression,
  listMailSuppressions,
  mailFeedbackRecipientHash,
  recordMailFeedback,
} from './mail-feedback.ts'
import { seedCheckoutHolds } from './payment-checkout-attempt-fixtures.ts'
import { createTestDatabase, type TestDatabase } from './testing.ts'

const serverUrl = process.env.DATABASE_URL
const secret = 'synthetic-recipient-key'
describe.skipIf(!serverUrl)('deletion retention', () => {
  let owned: TestDatabase
  let db: Db
  beforeAll(async () => {
    owned = await createTestDatabase(serverUrl as string)
    db = createDb(owned.pool)
  })
  afterAll(async () => {
    await owned?.drop()
  })

  async function request(
    organizationId: string,
    userId: string | null = null,
    email: string | null = null,
    phase = 'purging',
  ): Promise<PurgeTarget> {
    const generation = randomUUID()
    const scope = userId ? 'account' : 'organization'
    const actor = userId ?? randomUUID()
    await owned.pool.query(
      `INSERT INTO deletion_requests
      (generation,scope,subject_id,requested_by,state,requested_at,cancel_before,purge_before)
      VALUES ($1,$2,$3,$4,$5,now()-interval '672 hours',now(),now()+interval '48 hours')`,
      [generation, scope, userId ?? organizationId, actor, phase],
    )
    await owned.pool.query(
      `INSERT INTO deletion_barriers(scope,subject_id,generation)
      VALUES ('organization',$1,$2)`,
      [organizationId, generation],
    )
    if (userId)
      await owned.pool.query(
        `INSERT INTO deletion_barriers(scope,subject_id,generation)
      VALUES ('account',$1,$2)`,
        [userId, generation],
      )
    return { generation, scope, organizationId, userId, email }
  }

  async function retain(target: PurgeTarget) {
    let cursor: string | null = null
    let unresolved = 0
    for (let i = 0; i < 20; i++) {
      const step = await db.transaction().execute(async (trx) => {
        await sql`SELECT set_config('hourmere.deletion_generation',${target.generation},true)`.execute(
          trx,
        )
        return retainDeletionBatch(trx, target, cursor, 1, secret)
      })
      expect(step.count).toBeLessThanOrEqual(1)
      unresolved += step.unresolved
      if (step.done) return unresolved
      expect(step.cursor).not.toBe(cursor)
      cursor = step.cursor
    }
    throw new Error('No progress')
  }

  const residue = (target: PurgeTarget) =>
    db.transaction().execute((trx) => hasRetentionResidue(trx, target))

  it('keeps only the detached obligation and explicit accounting basis until success or expiry', async () => {
    const { pool } = owned
    const [first, second] = await seedCheckoutHolds(pool)
    const org = (await pool.query('SELECT organization_id FROM bookings WHERE id=$1', [first]))
      .rows[0].organization_id
    const target = await request(org)
    const attempt = randomUUID(),
      other = randomUUID(),
      refund = randomUUID()
    await pool.query(
      `INSERT INTO payment_checkout_attempts
      (id,booking_id,account_id,mode,amount_minor,currency,idempotency_key,started_at,session_id)
      VALUES ($1,$2,'acct_example','test',6200,'usd','checkout_first',now(),'cs_one'),
        ($3,$4,'acct_example','test',4900,'usd','checkout_other',now(),'cs_two')`,
      [attempt, first, other, second],
    )
    await pool.query(
      `UPDATE payment_checkout_attempts SET retention_basis='accounting',
      retention_expires_at=now()+interval '1 day' WHERE id=$1`,
      [other],
    )
    await pool.query(
      `UPDATE bookings SET status='expired',payment_refund_required=true,
      payment_reference='pi_one' WHERE id=$1`,
      [first],
    )
    await pool.query(
      `UPDATE bookings SET status='confirmed',payment_reference='pi_two' WHERE id=$1`,
      [second],
    )
    await pool.query(
      `INSERT INTO payment_refund_obligations
      (id,attempt_id,account_id,mode,payment_reference,amount_minor,currency,last_error)
      VALUES ($1,$2,'acct_example','test','pi_one',6200,'usd','private detail')`,
      [refund, attempt],
    )
    await pool.query(`INSERT INTO payment_stripe_events
      (event_id,finding,account_id,mode,session_id,payment_reference) VALUES
      ('evt_mismatch','paid_checkout_binding_mismatch','acct_example','test','cs_one','pi_extra'),
      ('evt_unrelated','paid_checkout_binding_mismatch','acct_other','test','cs_one','pi_other')`)
    expect(await residue(target)).toBe(true)
    expect(await retain(target)).toBe(2)
    expect(
      (await pool.query('SELECT * FROM payment_stripe_events ORDER BY event_id')).rows,
    ).toEqual([
      {
        event_id: 'evt_mismatch',
        finding: null,
        account_id: null,
        mode: null,
        session_id: null,
        payment_reference: null,
      },
      {
        event_id: 'evt_unrelated',
        finding: 'paid_checkout_binding_mismatch',
        account_id: 'acct_other',
        mode: 'test',
        session_id: 'cs_one',
        payment_reference: 'pi_other',
      },
    ])
    expect(
      (
        await pool.query(
          "SELECT retention_basis FROM payment_settlement_exceptions WHERE payment_reference='pi_extra'",
        )
      ).rows,
    ).toEqual([{ retention_basis: 'settlement' }])
    expect(await residue(target)).toBe(false)
    await expect(
      pool.query('DELETE FROM bookings WHERE organization_id=$1', [org]),
    ).resolves.toMatchObject({ rowCount: 2 })
    expect(
      (
        await pool.query(`SELECT id,booking_id,current_booking_id,retention_basis,
      isfinite(retention_expires_at) AS finite,detached_payment_reference FROM payment_checkout_attempts
      ORDER BY detached_payment_reference`)
      ).rows,
    ).toEqual([
      {
        id: attempt,
        booking_id: null,
        current_booking_id: null,
        retention_basis: 'settlement',
        finite: true,
        detached_payment_reference: 'pi_one',
      },
      {
        id: other,
        booking_id: null,
        current_booking_id: null,
        retention_basis: 'accounting',
        finite: true,
        detached_payment_reference: 'pi_two',
      },
    ])
    expect(
      (
        await pool.query(
          'SELECT id,attempt_id,amount_minor,currency,state,last_error FROM payment_refund_obligations',
        )
      ).rows,
    ).toEqual([
      {
        id: refund,
        attempt_id: attempt,
        amount_minor: 6200,
        currency: 'usd',
        state: 'requested',
        last_error: null,
      },
    ])
    expect(await expireRetention(db)).toBe(0)
    await pool.query(
      "UPDATE payment_refund_obligations SET state='succeeded',stripe_refund_id='re_bound' WHERE id=$1",
      [refund],
    )
    expect(await expireRetention(db)).toBe(1)
    expect((await pool.query('SELECT id FROM payment_checkout_attempts')).rows).toEqual([
      { id: other },
    ])
    await pool.query(
      'UPDATE payment_checkout_attempts SET retention_expires_at=now() WHERE id=$1',
      [other],
    )
    expect(await expireRetention(db)).toBe(1)
    expect(await expireRetention(db)).toBe(0)
  })

  it('does not recreate an unbound settlement on a rewind after erasing a resolved refund', async () => {
    const { pool } = owned
    const org = randomUUID(),
      booking = randomUUID(),
      attempt = randomUUID()
    await pool.query(
      `INSERT INTO auth.organization(id,name,slug,"createdAt") VALUES ($1,'Settled','settled',now())`,
      [org],
    )
    await pool.query(
      `INSERT INTO bookings(id,organization_id,start_at,end_at,title,source,status,payment_hold_expires_at,payment_reference)
      VALUES ($1,$2,now()+interval '3 hours',now()+interval '4 hours','Private','web','confirmed',now(),'pi_resolved')`,
      [booking, org],
    )
    await pool.query("UPDATE bookings SET status='cancelled',cancelled_at=now() WHERE id=$1", [
      booking,
    ])
    await pool.query(
      `INSERT INTO payment_checkout_attempts
      (id,booking_id,account_id,mode,amount_minor,currency,idempotency_key,started_at,session_id)
      VALUES ($1,$2,'acct_example','test',5200,'usd','checkout_resolved',now(),'cs_resolved')`,
      [attempt, booking],
    )
    await pool.query(
      `INSERT INTO payment_refund_obligations
      (attempt_id,account_id,mode,payment_reference,amount_minor,currency,state,stripe_refund_id)
      VALUES ($1,'acct_example','test','pi_resolved',5200,'usd','succeeded','re_resolved')`,
      [attempt],
    )
    const target = await request(org)
    expect(await retain(target)).toBe(0)
    expect(
      (await pool.query('SELECT FROM payment_checkout_attempts WHERE id=$1', [attempt])).rowCount,
    ).toBe(0)
    expect((await pool.query('SELECT FROM bookings WHERE id=$1', [booking])).rowCount).toBe(1)
    expect(await retain(target)).toBe(0)
    expect(
      (
        await pool.query(
          "SELECT FROM payment_settlement_exceptions WHERE payment_reference='pi_resolved'",
        )
      ).rowCount,
    ).toBe(0)
  })

  it('isolates an uncertain hold without authorizing a refund, even when replayed', async () => {
    const { pool } = owned
    const org = randomUUID(),
      booking = randomUUID()
    await pool.query(
      `INSERT INTO auth.organization(id,name,slug,"createdAt") VALUES ($1,'Paid','paid',now())`,
      [org],
    )
    await pool.query(
      `INSERT INTO bookings(id,organization_id,start_at,end_at,title,source,status,payment_hold_expires_at,payment_reference)
      VALUES ($1,$2,now()+interval '3 hours',now()+interval '4 hours','Private','web','confirmed',now(),'pi_unknown')`,
      [booking, org],
    )
    const target = await request(org)
    await pool.query(
      `INSERT INTO deletion_work(generation,kind,target_id) VALUES ($1,'payment_reconciliation',$2)`,
      [target.generation, booking],
    )
    expect(await retain(target)).toBe(1)
    const snapshot = async () =>
      (
        await pool.query(
          "SELECT * FROM payment_settlement_exceptions WHERE payment_reference='pi_unknown'",
        )
      ).rows
    const before = await snapshot()
    expect(before).toEqual([
      {
        payment_reference: 'pi_unknown',
        retention_basis: 'settlement',
        retention_expires_at: expect.any(Date),
      },
    ])
    expect(await retain(target)).toBe(0)
    expect(await snapshot()).toEqual(before)
    expect(
      (
        await pool.query(
          "SELECT FROM payment_refund_obligations WHERE payment_reference='pi_unknown'",
        )
      ).rowCount,
    ).toBe(0)
    await pool.query(
      "UPDATE payment_settlement_exceptions SET retention_expires_at=now() WHERE payment_reference='pi_unknown'",
    )
    expect(await expireRetention(db)).toBe(1)
    expect(await snapshot()).toEqual([])
  })

  it('redacts account, detail and team journal identifiers under the purge guard and preserves unrelated history', async () => {
    const org = randomUUID(),
      user = randomUUID(),
      survivor = randomUUID()
    const target = await request(org, user)
    const { pool } = owned
    const { rows } = await pool.query(
      `INSERT INTO audit_events
      (organization_id,actor_type,actor_id,credential_type,credential_id,action,target_type,target_id,request_id,details)
      VALUES ($1,'user',$2,'session','private','organization.updated','organization',$1::uuid::text,'a','{"oldSlug":"secret-slug","newSlug":"private-slug"}'),
        ($3,'user',$2,'session','private','booking.created','booking','booking-id','b','{}'),
        ($3,'anonymous',NULL,'none',NULL,'membership.left','user',$2,'c','{}'),
        ($3,'anonymous',NULL,'none',NULL,'membership.left','user','unrelated','d','{}')
      RETURNING id,occurred_at`,
      [org, user, survivor],
    )
    await expect(
      db.transaction().execute((trx) => retainDeletionBatch(trx, target, null, 1, secret)),
    ).rejects.toMatchObject({ constraint: 'audit_erasure' })
    expect(await residue(target)).toBe(true)
    await retain(target)
    expect(await residue(target)).toBe(false)
    const history = async () =>
      (
        await pool.query(`SELECT * FROM audit_events WHERE id=ANY($1::bigint[]) ORDER BY id`, [
          rows.map((r) => r.id),
        ])
      ).rows
    const after = await history()
    expect(after).toHaveLength(4)
    for (const index of [0, 1, 2])
      expect(after[index]).toMatchObject({
        ...rows[index],
        organization_id: index ? survivor : null,
        actor_type: 'anonymous',
        actor_id: null,
        credential_type: 'none',
        credential_id: null,
        request_id: null,
        target_type: 'erased',
        target_id: 'erased',
        details: {},
        erased_action: ['organization.updated', 'booking.created', 'membership.left'][index],
      })
    expect(after[3]).toMatchObject({
      organization_id: survivor,
      target_id: 'unrelated',
      request_id: 'd',
    })
    await expect(
      pool.query("UPDATE audit_events SET request_id='revived' WHERE id=$1", [rows[0].id]),
    ).rejects.toMatchObject({ constraint: 'audit_erasure' })
    await retain(target)
    expect(await history()).toEqual(after)
    await retain(await request(survivor))
    expect((await history()).every((row) => row.organization_id === null)).toBe(true)
  })

  it('uses the revoked key identifier to unlink the deleted actor in surviving teams', async () => {
    const user = randomUUID(),
      key = randomUUID(),
      survivor = randomUUID()
    const { pool } = owned
    await pool.query(
      `INSERT INTO auth.apikey(id,"referenceId","configId",key,"createdAt","updatedAt")
      VALUES ($1,$2,'default','synthetic',now(),now())`,
      [key, user.toUpperCase()],
    )
    const target = await request(randomUUID(), user, null, 'pending')
    await pool.query(
      `INSERT INTO audit_events(organization_id,actor_type,actor_id,credential_type,credential_id,action,target_type,target_id)
      VALUES($1,'api_key',$2,'api_key',$2,'booking.created','booking','test')`,
      [survivor, key],
    )
    await db.transaction().execute((trx) => pinDeletionCredentials(trx, 'account', user))
    await pool.query('DELETE FROM auth.apikey WHERE id=$1', [key])
    await pool.query("UPDATE deletion_requests SET state='purging' WHERE generation=$1", [
      target.generation,
    ])
    expect(await residue(target)).toBe(true)
    await retain(target)
    expect(await residue(target)).toBe(false)
    expect(
      (
        await pool.query(
          'SELECT actor_id,credential_id FROM audit_events WHERE organization_id=$1',
          [survivor],
        )
      ).rows,
    ).toEqual([{ actor_id: null, credential_id: null }])
  })

  it('preserves keyed suppression across sign-up, delayed feedback, and callback replay without an operator lookup', async () => {
    const email = 'erased@example.test',
      user = randomUUID()
    const target = await request(randomUUID(), user, email)
    const deliver = (type: 'hard_bounce' | 'complaint') =>
      recordMailFeedback(db, {
        requestId: type,
        secret,
        receivedAt: new Date(),
        events: [
          { providerEventId: type, type, recipient: email, occurredAt: new Date(), reason: null },
        ],
      })
    expect(await deliver('hard_bounce')).toBe(true)
    expect(await residue(target)).toBe(true)
    await retain(target)
    expect(await residue(target)).toBe(false)
    expect(await db.transaction().execute((trx) => clearMailSuppression(trx, email, secret))).toBe(
      false,
    )
    expect(await findMailSuppression(db, ' ERASED@EXAMPLE.TEST ', secret)).toBe('mail_hard_bounce')
    expect(await findMailSuppression(db, email, 'different-key')).toBeUndefined()
    expect(await deliver('hard_bounce')).toBe(false)
    expect(await deliver('complaint')).toBe(true)
    expect(await findMailSuppression(db, email, secret)).toBe('mail_complaint')
    expect(await listMailSuppressions(db, { limit: 20 })).toEqual([])
    expect((await owned.pool.query('SELECT * FROM erased_mail_suppressions')).rows).toEqual([
      { recipient_hash: mailFeedbackRecipientHash(email, secret), reason: 'mail_complaint' },
    ])
  })
})
