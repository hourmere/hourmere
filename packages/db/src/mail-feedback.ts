import { sql } from 'kysely'
import type { Db } from './index.ts'

export type MailSuppressionReason = 'mail_hard_bounce' | 'mail_soft_bounce' | 'mail_complaint'

export interface MailFeedbackEvent {
  providerEventId: string
  type: 'hard_bounce' | 'soft_bounce' | 'complaint'
  recipient: string
  occurredAt: Date
  reason: string | null
}

export interface MailSuppression {
  id: string
  recipient: string
  reason: MailSuppressionReason
  suppressedAt: Date
}

const SOFT_BOUNCE_THRESHOLD = 3
const SOFT_BOUNCE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000

function lockMailRecipient(db: Db, recipient: string) {
  return sql`SELECT pg_advisory_xact_lock(hashtextextended(${`hourmere.mail-suppression:${recipient}`}, 0))`.execute(
    db,
  )
}

function softBounces(db: Db, recipient: string) {
  return db
    .selectFrom('mail_feedback_events')
    .where('recipient', '=', recipient)
    .where('event_type', '=', sql.lit('soft_bounce'))
    .where('cleared', '=', sql.lit(false))
}

async function suppressMailRecipient(
  db: Db,
  recipient: string,
  reason: MailSuppressionReason,
  suppressedAt: Date,
) {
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

/** False means the provider's delivery request had already been processed. */
export async function recordMailFeedback(
  db: Db,
  {
    requestId,
    events,
    receivedAt,
    now,
  }: {
    requestId: string
    events: readonly MailFeedbackEvent[]
    receivedAt: Date
    now?: () => number
  },
): Promise<boolean> {
  return db.transaction().execute(async (tx) => {
    const request = await tx
      .insertInto('mail_feedback_requests')
      .values({ provider_request_id: requestId })
      .onConflict((conflict) => conflict.column('provider_request_id').doNothing())
      .returning('provider_request_id')
      .executeTakeFirst()
    if (!request) return false

    // Each recipient can appear in several simultaneous callback batches. Take the locks
    // in a common order before inserting events or evaluating any recipient's threshold.
    const recipients = [...new Set(events.map(({ recipient }) => recipient))].sort()
    for (const recipient of recipients) await lockMailRecipient(tx, recipient)

    const softRecipients = new Set<string>()
    for (const event of events) {
      const { providerEventId, type, recipient, occurredAt, reason } = event
      const stored = await tx
        .insertInto('mail_feedback_events')
        .values({
          provider_event_id: providerEventId,
          event_type: type,
          recipient,
          occurred_at: occurredAt,
          reason,
        })
        .onConflict((conflict) => conflict.column('provider_event_id').doNothing())
        .returning('provider_event_id')
        .executeTakeFirst()
      if (!stored) continue

      if (type === 'soft_bounce') softRecipients.add(recipient)
      else
        await suppressMailRecipient(
          tx,
          recipient,
          type === 'complaint' ? 'mail_complaint' : 'mail_hard_bounce',
          receivedAt,
        )
    }

    // A callback that waited for a recipient lock can see newer callbacks' committed events.
    const end = now ? new Date(now()) : receivedAt
    const start = new Date(end.getTime() - SOFT_BOUNCE_WINDOW_MS)
    for (const recipient of softRecipients) {
      const recent = await softBounces(tx, recipient)
        .select('provider_event_id')
        .where('occurred_at', '>=', start)
        .where('occurred_at', '<=', end)
        .limit(SOFT_BOUNCE_THRESHOLD)
        .execute()
      if (recent.length === SOFT_BOUNCE_THRESHOLD)
        await suppressMailRecipient(tx, recipient, 'mail_soft_bounce', receivedAt)
    }
    return true
  })
}

export async function findMailSuppression(
  db: Db,
  recipient: string,
): Promise<MailSuppressionReason | undefined> {
  const current = await db
    .selectFrom('mail_suppressions')
    .select('reason')
    .where('recipient', '=', recipient.trim().toLowerCase())
    .executeTakeFirst()
  return current?.reason as MailSuppressionReason | undefined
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

export async function removeMailSuppression(db: Db, id: string): Promise<boolean> {
  return db.transaction().execute(async (tx) => {
    const current = await tx
      .selectFrom('mail_suppressions')
      .select('recipient')
      .where('id', '=', id)
      .executeTakeFirst()
    if (!current) return false

    await lockMailRecipient(tx, current.recipient)
    const removed = await tx
      .deleteFrom('mail_suppressions')
      .where('id', '=', id)
      .returning('id')
      .executeTakeFirst()
    if (!removed) return false

    await tx
      .updateTable('mail_feedback_events')
      .set({ cleared: true })
      .where('recipient', '=', current.recipient)
      .where('event_type', '=', sql.lit('soft_bounce'))
      .where('cleared', '=', sql.lit(false))
      .execute()
    return true
  })
}
