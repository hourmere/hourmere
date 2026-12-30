import { sql, type Transaction } from 'kysely'
import { recordHostMailEvent } from './host-mail-feedback.ts'
import {
  alertHostMail,
  evaluateHostMail,
  lockHostMailMonitor,
  recordHostMailFault,
} from './host-mail-operations.ts'
import type { Database, Db } from './index.ts'
import { mailRecipientHash } from './mail-recipient-hash.ts'

export type MailSuppressionReason = 'mail_hard_bounce' | 'mail_soft_bounce' | 'mail_complaint'

export interface MailFeedbackEvent {
  providerEventId: string
  type: 'hard_bounce' | 'soft_bounce' | 'complaint'
  recipient: string
  occurredAt: Date
  reason: string | null
  correlation?: Buffer | null
}

export interface MailSuppression {
  id: string
  recipient: string
  reason: MailSuppressionReason
  suppressedAt: Date
}

const SOFT_BOUNCE_THRESHOLD = 3
const DAY_MS = 86_400_000
const SOFT_BOUNCE_WINDOW_MS = 7 * DAY_MS
const FEEDBACK_RETENTION_MS = SOFT_BOUNCE_WINDOW_MS + 30 * DAY_MS

export function mailFeedbackRecipientHash(email: string, secret: string): Buffer {
  return mailRecipientHash(email, secret, 'mail-feedback')
}

export function lockMailRecipient(db: Db, recipientHash: string) {
  if (!db.isTransaction) throw new Error('Mail recipient locks require a transaction')
  return sql`SELECT pg_advisory_xact_lock(hashtextextended(${`hourmere.mail-suppression:${recipientHash}`}, 0))`.execute(
    db,
  )
}

function softBounces(db: Db, recipientHash: Buffer) {
  return db
    .selectFrom('mail_feedback_events')
    .where('recipient_hash', '=', recipientHash)
    .where('event_type', '=', sql.lit('soft_bounce'))
    .where('cleared', '=', sql.lit(false))
}

async function suppressMailRecipient(
  db: Db,
  recipient: string,
  recipientHash: Buffer,
  reason: MailSuppressionReason,
  suppressedAt: Date,
) {
  // A delayed provider callback must not put a purged mailbox back in the
  // operator list. We already own the same recipient lock as the purge.
  const existing = await sql`UPDATE erased_mail_suppressions SET reason =
    CASE WHEN reason='mail_complaint' OR ${reason}='mail_soft_bounce' THEN reason ELSE ${reason} END
    WHERE recipient_hash=${recipientHash} RETURNING 1`.execute(db)
  if (existing.rows.length) return
  await db
    .insertInto('mail_suppressions')
    .values({ recipient, reason, suppressed_at: suppressedAt })
    .onConflict((conflict) =>
      conflict
        .column('recipient')
        .doUpdateSet({ reason })
        .where(
          'mail_suppressions.reason',
          'in',
          reason === 'mail_complaint'
            ? ['mail_soft_bounce', 'mail_hard_bounce']
            : ['mail_soft_bounce'],
        ),
    )
    .execute()
}

/** False means the request or all its valid events had already been processed. */
export async function recordMailFeedback(
  db: Db,
  {
    requestId,
    events,
    receivedAt,
    secret,
    now,
    hostMail,
  }: {
    requestId: string
    events: readonly MailFeedbackEvent[]
    receivedAt: Date
    secret: string
    now?: () => number
    hostMail?: {
      agentTag: string
      faults: readonly ('provider_suspended' | 'proof_failed' | 'malformed_feedback')[]
    }
  },
): Promise<boolean> {
  let alerts: Awaited<ReturnType<typeof evaluateHostMail>> = []
  const recorded = await db.transaction().execute(async (tx) => {
    if (hostMail) await lockHostMailMonitor(tx)
    const request = await tx
      .insertInto('mail_feedback_requests')
      .values({ provider_request_id: requestId })
      .onConflict((conflict) => conflict.column('provider_request_id').doNothing())
      .returning('provider_request_id')
      .executeTakeFirst()
    if (!request) return false

    // Each recipient can appear in several simultaneous callback batches. Take the locks
    // in a common order before inserting events or evaluating any recipient's threshold.
    const normalizedEvents = events.map((event) => {
      const recipient = event.recipient.trim().toLowerCase()
      return { ...event, recipient, recipientHash: mailFeedbackRecipientHash(recipient, secret) }
    })
    const lockKeys = [
      ...new Set(normalizedEvents.map((e) => e.recipientHash.toString('hex'))),
    ].sort()
    for (const key of lockKeys) await lockMailRecipient(tx, key)

    let inserted = false
    const softRecipients = new Map<string, Buffer>()
    for (const event of normalizedEvents) {
      const { providerEventId, type, recipient, recipientHash, occurredAt, reason } = event
      const stored = await tx
        .insertInto('mail_feedback_events')
        .values({
          provider_event_id: providerEventId,
          event_type: type,
          recipient_hash: recipientHash,
          occurred_at: occurredAt,
          reason,
        })
        .onConflict((conflict) => conflict.column('provider_event_id').doNothing())
        .returning('provider_event_id')
        .executeTakeFirst()
      if (hostMail) await recordHostMailEvent(tx, event, !!stored)
      if (!stored) continue
      inserted = true

      if (type === 'soft_bounce') softRecipients.set(recipient, recipientHash)
      else
        await suppressMailRecipient(
          tx,
          recipient,
          recipientHash,
          type === 'complaint' ? 'mail_complaint' : 'mail_hard_bounce',
          receivedAt,
        )
    }

    // A callback that waited for a recipient lock can see newer callbacks' committed events.
    const end = now ? new Date(now()) : receivedAt
    const start = new Date(end.getTime() - SOFT_BOUNCE_WINDOW_MS)
    for (const [recipient, recipientHash] of softRecipients) {
      const recent = await softBounces(tx, recipientHash)
        .select('provider_event_id')
        .where('occurred_at', '>=', start)
        .where('occurred_at', '<=', end)
        .limit(SOFT_BOUNCE_THRESHOLD)
        .execute()
      if (recent.length === SOFT_BOUNCE_THRESHOLD)
        await suppressMailRecipient(tx, recipient, recipientHash, 'mail_soft_bounce', receivedAt)
    }
    if (hostMail) {
      for (const fault of hostMail.faults)
        await recordHostMailFault(tx, fault, Buffer.from(requestId, 'hex'))
      alerts = await evaluateHostMail(tx, hostMail.agentTag)
    }
    return events.length === 0 || inserted
  })
  if (hostMail) alertHostMail(alerts)
  return recorded
}

export function purgeMailFeedbackEvents(db: Db, now: Date, cloud = false) {
  return (
    db
      .deleteFrom('mail_feedback_events')
      .where('occurred_at', '<', new Date(now.getTime() - FEEDBACK_RETENTION_MS))
      // A late callback keeps its evidence window from receipt. Only the
      // bounded Cloud cleanup may retire that link and release the event.
      .$if(cloud, (q) =>
        q.where(
          'provider_event_id',
          'not in',
          db.selectFrom('host_mail_feedback').select('provider_event_id'),
        ),
      )
      .executeTakeFirst()
  )
}

export async function findMailSuppression(
  db: Db,
  recipient: string,
  secret?: string,
): Promise<MailSuppressionReason | undefined> {
  const normalized = recipient.trim().toLowerCase()
  // A single snapshot cannot miss a concurrent move from plaintext to digest.
  const digest = secret ? mailFeedbackRecipientHash(normalized, secret) : null
  const result = await sql<{ reason: MailSuppressionReason }>`
    SELECT reason FROM erased_mail_suppressions WHERE recipient_hash=${digest}
    UNION ALL SELECT reason FROM mail_suppressions WHERE recipient=${normalized}
    LIMIT 1`.execute(db)
  return result.rows[0]?.reason
}

export async function listMailSuppressions(
  db: Db,
  { limit, after }: { limit: number; after?: string | undefined },
): Promise<MailSuppression[]> {
  let page = db.selectFrom('mail_suppressions').selectAll().orderBy('id').limit(limit)
  if (after !== undefined) page = page.where('id', '>', after)
  const rows = await page.execute()
  return rows.map(({ id, recipient, reason, suppressed_at }) => ({
    id,
    recipient,
    reason: reason as MailSuppressionReason,
    suppressedAt: suppressed_at,
  }))
}

async function clearRecipientSuppression(
  tx: Transaction<Database>,
  recipient: string,
  secret: string,
  id?: string,
): Promise<boolean> {
  const recipientHash = mailFeedbackRecipientHash(recipient, secret)
  await lockMailRecipient(tx, recipientHash.toString('hex'))
  let removal = tx.deleteFrom('mail_suppressions').where('recipient', '=', recipient)
  if (id !== undefined) removal = removal.where('id', '=', id)
  const removed = await removal.returning('id').executeTakeFirst()
  if (!removed) return false

  await tx
    .updateTable('mail_feedback_events')
    .set({ cleared: true })
    .where('recipient_hash', '=', recipientHash)
    .where('event_type', '=', sql.lit('soft_bounce'))
    .where('cleared', '=', sql.lit(false))
    .execute()
  return true
}

export function clearMailSuppression(tx: Transaction<Database>, recipient: string, secret: string) {
  return clearRecipientSuppression(tx, recipient.trim().toLowerCase(), secret)
}

export async function removeMailSuppression(db: Db, id: string, secret: string): Promise<boolean> {
  return db.transaction().execute(async (tx) => {
    const current = await tx
      .selectFrom('mail_suppressions')
      .select('recipient')
      .where('id', '=', id)
      .executeTakeFirst()
    if (!current) return false

    return clearRecipientSuppression(tx, current.recipient, secret, id)
  })
}
