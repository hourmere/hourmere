import type { Pool } from 'pg'
import { expect } from 'vitest'

export async function assertRetention(pool: Pool) {
  const suppress = `INSERT INTO erased_mail_suppressions (recipient_hash, reason) VALUES ($1,$2)`
  const hash = Buffer.alloc(32, 17)
  await pool.query(suppress, [hash, 'mail_hard_bounce'])
  for (const [digest, reason, code] of [
    [hash, 'mail_complaint', '23505'],
    [Buffer.alloc(31), 'mail_complaint', '23514'],
    [Buffer.alloc(32), null, '23502'],
    [Buffer.alloc(32), 'freeform', '23514'],
  ] as const)
    await expect(pool.query(suppress, [digest, reason])).rejects.toMatchObject({ code })

  const record = `INSERT INTO payment_settlement_exceptions
    (payment_reference, retention_basis, retention_expires_at) VALUES ($1,$2,$3)`
  await pool.query(record, ['pi_kept', 'settlement', new Date()])
  for (const [reference, basis, until, code] of [
    ['pi_kept', 'settlement', new Date(), '23505'],
    ['pi_other', null, new Date(), '23502'],
    ['pi_other', 'other', new Date(), '23514'],
    ['pi_other', 'settlement', null, '23502'],
    ['pi_other', 'settlement', 'infinity', '23514'],
  ] as const)
    await expect(pool.query(record, [reference, basis, until])).rejects.toMatchObject({ code })

  const detached = `INSERT INTO payment_checkout_attempts
    (id,account_id,mode,amount_minor,currency,idempotency_key,retention_basis,retention_expires_at)
    VALUES (gen_random_uuid(),'acct_test','test',4000,'usd',gen_random_uuid()::text,$1,$2)`
  for (const values of [
    [null, new Date()],
    ['other', new Date()],
    ['settlement', null],
    ['accounting', 'infinity'],
  ])
    await expect(pool.query(detached, [...values])).rejects.toMatchObject({
      code: '23514',
      constraint: 'checkout_retention',
    })
  await pool.query(detached, ['accounting', new Date()])
  expect(
    (
      await pool.query(
        "SELECT FROM pg_indexes WHERE schemaname='public' AND indexname='checkout_retention_expiry'",
      )
    ).rowCount,
  ).toBe(1)

  await expect(
    pool.query(`INSERT INTO audit_events
    (actor_type, credential_type, action, target_type, target_id, erased_action)
    VALUES ('anonymous','none','deletion.erased','erased','erased','booking.created')`),
  ).rejects.toMatchObject({
    code: '23514',
    constraint: 'audit_erasure',
  })
}
