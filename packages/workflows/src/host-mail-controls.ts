import { createHmac, randomBytes } from 'node:crypto'
import { alertHostMail, type Db, evaluateHostMailReport } from '@hourmere/db'
import { cloudEnabled } from '@hourmere/db/entitlements'
import { matchesInstallationKey } from '@hourmere/scheduling'
import { sql } from 'kysely'

type Purpose = 'unsubscribe' | 'report'

function digest(key: string, purpose: Purpose | 'ip' | 'token', value: string) {
  if (!key) throw new Error('Host mail control key unavailable')
  return createHmac('sha256', key).update(`host-mail/control/v1\0${purpose}\0${value}`).digest()
}

/** Only called inside the marker transaction, after charging the recipient claim.
 * A proven-unsent retry rotates both secrets without ever reopening a used action. */
export async function issueHostMailControls(
  trx: Db,
  {
    scopeId,
    claimId,
    key,
    publicUrl,
  }: {
    scopeId: string
    claimId: string
    key: string
    publicUrl: string
  },
) {
  const origin = new URL(publicUrl)
  if (
    !trx.isTransaction ||
    origin.protocol !== 'https:' ||
    (publicUrl !== origin.origin && publicUrl !== `${origin.origin}/`)
  )
    throw new Error('Invalid host mail control context')

  const secrets = {
    unsubscribe: randomBytes(32).toString('base64url'),
    report: randomBytes(32).toString('base64url'),
  }
  const rows = await trx
    .insertInto('host_mail_tokens')
    .values(
      (['unsubscribe', 'report'] as const).map((purpose) => ({
        scope_id: scopeId,
        claim_id: claimId,
        purpose,
        token_hash: digest(key, purpose, secrets[purpose]),
      })),
    )
    .onConflict((oc) =>
      oc
        .columns(['scope_id', 'claim_id', 'purpose'])
        .doUpdateSet((eb) => ({
          token_hash: eb.ref('excluded.token_hash'),
          issued_at: eb.ref('excluded.issued_at'),
        }))
        .where('host_mail_tokens.used_at', 'is', null),
    )
    .returning('purpose')
    .execute()
  if (rows.length !== 2) throw new Error('Host mail control already consumed')
  return {
    unsubscribe: `${origin.origin}/booking/host-mail/stop#${secrets.unsubscribe}`,
    report: `${origin.origin}/booking/host-mail/report#${secrets.report}`,
  }
}

// Reuse the short-lived, opaque transport counters with a distinct HMAC namespace.
// Debit IP first, so a throttled caller cannot allocate unbounded random token rows.
async function debit(trx: Db, hash: Buffer, limit: number) {
  const { rows } = await sql`
    INSERT INTO meeting_poll_request_limits AS budget (key_digest, hits, reset_at)
    VALUES (${hash}, 1, clock_timestamp() + interval '1 minute')
    ON CONFLICT (key_digest) DO UPDATE SET
      hits = CASE WHEN budget.reset_at <= clock_timestamp() THEN 1 ELSE budget.hits + 1 END,
      reset_at = CASE WHEN budget.reset_at <= clock_timestamp()
        THEN clock_timestamp() + interval '1 minute' ELSE budget.reset_at END
    WHERE budget.hits < ${limit} OR budget.reset_at <= clock_timestamp()
    RETURNING 1`.execute(trx)
  return rows.length > 0
}

export async function applyHostMailControl(
  db: Db,
  { key, ip, token, purpose }: { key: string; ip: string; token: string; purpose: Purpose },
): Promise<'received' | 'limited'> {
  const result = await db.transaction().execute(async (trx) => {
    if (cloudEnabled(trx) && !(await matchesInstallationKey(trx, key)))
      throw new Error('Host mail control key unavailable')
    if (!(await debit(trx, digest(key, 'ip', ip), 30))) return 'limited'
    if (!(await debit(trx, digest(key, 'token', token), 10))) return 'limited'
    await sql`DELETE FROM meeting_poll_request_limits WHERE key_digest IN (
      SELECT key_digest FROM meeting_poll_request_limits WHERE reset_at <= clock_timestamp()
      LIMIT 100 FOR UPDATE SKIP LOCKED
    )`.execute(trx)

    // Match the immutable charge, never an organization or address supplied by a caller.
    // Acquire organization then scope, in dispatch order. Even a suspended organization
    // must still accept both actions. Check token age and replay *after* any lock wait.
    const hash = digest(key, purpose, token)
    const match = await sql<{
      organization_id: string
      scope_id: string
      generation: number
      claim_id: string
      mailbox_hash: Buffer
    }>`SELECT c.organization_id, c.scope_id, s.generation, c.claim_id, c.mailbox_hash
       FROM host_mail_tokens t
       JOIN host_mail_charges c USING (scope_id,claim_id)
       JOIN auth.organization o ON o.id=c.organization_id
       JOIN host_mail_scopes s ON s.id=c.scope_id AND s.organization_id=o.id
       WHERE t.token_hash=${hash} AND t.purpose=${purpose}
       FOR KEY SHARE OF o FOR UPDATE OF s`.execute(trx)
    const charge = match.rows[0]
    if (!charge) return 'received'
    const { organization_id, mailbox_hash, claim_id, scope_id, generation } = charge
    const consumed = await sql`UPDATE host_mail_tokens SET used_at=statement_timestamp()
      WHERE token_hash=${hash} AND purpose=${purpose}
        AND scope_id=${scope_id} AND claim_id=${claim_id} AND used_at IS NULL
        AND issued_at <= statement_timestamp()
        AND issued_at > statement_timestamp() - interval '720 hours'
      RETURNING 1`.execute(trx)
    if (!consumed.rows.length) return 'received'

    await trx
      .insertInto('host_mail_blocks')
      .values({ organization_id, mailbox_hash })
      .onConflict((oc) => oc.doNothing())
      .execute()
    if (purpose === 'report')
      await trx.insertInto('host_mail_reports').values({ scope_id, claim_id }).execute()
    const entry = await trx
      .insertInto('host_mail_journal')
      .values({ scope_id, generation, evidence_id: claim_id, event: purpose, actor: 'recipient' })
      .returning('id')
      .executeTakeFirstOrThrow()
    return purpose === 'report'
      ? [{ reason: 'report', id: entry.id }, ...(await evaluateHostMailReport(trx, scope_id))]
      : 'received'
  })
  if (result === 'limited') return result
  // Alert only on a committed case. The opaque journal ID is the sole correlation tag.
  if (result !== 'received') alertHostMail(result)
  return 'received'
}
