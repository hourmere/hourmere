import {
  CALENDAR_REPLY_DEDUPE_PURGE_BATCH,
  type Db,
  findMailSuppression,
  type MailSuppressionReason,
  mailRecipientHash,
  purgeExpiredCalendarReplyDedupe,
  purgeHostMailEvidence,
  purgeMailFeedbackEvents,
} from '@hourmere/db'
import { defineJob } from '@hourmere/jobs'
import { sql } from 'kysely'
import { z } from 'zod'

export interface MailSuppressionSettings {
  mailSuppressionEnabled?: boolean | undefined
}

export function mailSuppressionReason(
  db: Db,
  settings: MailSuppressionSettings & { secret?: string | undefined },
  email: string,
) {
  return settings.mailSuppressionEnabled
    ? findMailSuppression(db, email, settings.secret)
    : undefined
}

export interface NotificationMailLimits extends MailSuppressionSettings {
  /** Recipient windows, independently keyed per mail purpose; hosts do not consume them. */
  mailRecipientMaxPerHour?: number | undefined
  mailRecipientMaxPerDay?: number | undefined
  /** All booking, sign-in and invitation mail. Zero disables the instance limit. */
  mailMaxPerHour?: number | undefined
}

export interface SignInMailLimits {
  /** Sign-in mail only; separate from booking recipient budgets. */
  signInMailMaxPerHour?: number | undefined
  signInMailMaxPerDay?: number | undefined
  /** Sign-in mail shares the host reserve above the instance cap. */
  mailMaxPerHour?: number | undefined
}

export type SuppressionReason =
  | 'recipient_hourly_limit'
  | 'recipient_daily_limit'
  | 'instance_hourly_limit'
  | MailSuppressionReason

export function notificationRecipientHash(email: string, secret: string): Buffer {
  return mailRecipientHash(email, secret, 'booking')
}

export function signInRecipientHash(email: string, secret: string): Buffer {
  return mailRecipientHash(email, secret, 'sign-in')
}

export function invitationRecipientHash(email: string, secret: string): Buffer {
  return mailRecipientHash(email, secret, 'invitation')
}

/** Workflow mail has fixed recipient caps independent of core booking mail. */
export function workflowRecipientHash(email: string, secret: string): Buffer {
  return mailRecipientHash(email, secret, 'workflow')
}

/** SSO mailbox proof mail: its own recipient budget, separate from sign-in links. */
export function mailboxProofRecipientHash(email: string, secret: string): Buffer {
  return mailRecipientHash(email, secret, 'mailbox-proof')
}

/** Whole emails only: a cap of one has no fractional host allowance. */
export function notificationSuppressionReason(
  limits: NotificationMailLimits,
  counts: { instanceHour: number; recipientHour: number; recipientDay: number },
  inviteeFacing: boolean,
): SuppressionReason | undefined {
  const global = limits.mailMaxPerHour ?? 100
  if (global > 0 && counts.instanceHour >= (inviteeFacing ? global : Math.floor(global * 1.2)))
    return 'instance_hourly_limit'
  if (inviteeFacing) {
    if (counts.recipientHour >= (limits.mailRecipientMaxPerHour ?? 5))
      return 'recipient_hourly_limit'
    if (counts.recipientDay >= (limits.mailRecipientMaxPerDay ?? 20)) return 'recipient_daily_limit'
  }
}

/**
 * Use after identity locks, before the final lifecycle read. The existing recipient
 * transaction holds this fence through SMTP and its receipt commit/rollback, so workers
 * cannot spend the same last slot. It is database-local and holds no booking row lock.
 */
export async function lockNotificationEmailBudget(db: Db) {
  await sql`SELECT pg_advisory_xact_lock(1852798057, 1835100524)`.execute(db)
}

export async function notificationEmailBudget(
  db: Db,
  limits: NotificationMailLimits & { secret?: string | undefined },
  hash: Buffer,
  inviteeFacing: boolean,
  now: Date,
  email?: string,
) {
  const suppression =
    email === undefined ? undefined : await mailSuppressionReason(db, limits, email)
  if (suppression) return suppression
  const hour = new Date(now.getTime() - 3_600_000)
  const day = new Date(now.getTime() - 86_400_000)
  const global = await db
    .selectFrom('notification_email_sends')
    .select((eb) => eb.fn.countAll<string>().as('count'))
    .where('sent_at', '>', hour)
    .executeTakeFirstOrThrow()
  let recipientHour = 0
  let recipientDay = 0
  if (inviteeFacing) {
    const recipient = await db
      .selectFrom('notification_email_sends')
      .select((eb) => [
        eb.fn.countAll<string>().as('day'),
        eb.fn.countAll<string>().filterWhere('sent_at', '>', hour).as('hour'),
      ])
      .where('recipient_hash', '=', hash)
      .where('sent_at', '>', day)
      .executeTakeFirstOrThrow()
    recipientHour = Number(recipient.hour)
    recipientDay = Number(recipient.day)
  }
  return notificationSuppressionReason(
    limits,
    { instanceHour: Number(global.count), recipientHour, recipientDay },
    inviteeFacing,
  )
}

/** Same lock/ledger as booking mail, with a separate recipient budget and host reserve. */
export async function signInEmailBudget(db: Db, limits: SignInMailLimits, hash: Buffer, now: Date) {
  const cap = limits.mailMaxPerHour ?? 100
  return notificationEmailBudget(
    db,
    {
      mailMaxPerHour: cap === 0 ? 0 : Math.floor(cap * 1.2),
      mailRecipientMaxPerHour: limits.signInMailMaxPerHour ?? 5,
      mailRecipientMaxPerDay: limits.signInMailMaxPerDay ?? 20,
    },
    hash,
    true,
    now,
  )
}

const CLEANUP_RETENTION_MS = 2 * 86_400_000
const SERIES_ADMISSION_CLEANUP_BATCH = 500
const CALENDAR_REPLY_SPOOL_CLEANUP_BATCH = 500

export async function purgeNotificationEmailSends(db: Db, now = new Date()) {
  const cutoff = new Date(now.getTime() - CLEANUP_RETENTION_MS)
  await db
    .deleteFrom('invitation_email_requests')
    .where('requested_at', '<', cutoff)
    .executeTakeFirst()
  return db.deleteFrom('notification_email_sends').where('sent_at', '<', cutoff).executeTakeFirst()
}

async function purgeBookingSeriesAdmissions(db: Db, now: Date) {
  await db
    .deleteFrom('booking_series_admissions')
    .where(
      'id',
      'in',
      db
        .selectFrom('booking_series_admissions')
        .select('id')
        .where('admitted_at', '<', new Date(now.getTime() - CLEANUP_RETENTION_MS))
        .orderBy('admitted_at')
        .orderBy('id')
        .limit(SERIES_ADMISSION_CLEANUP_BATCH)
        .forUpdate()
        .skipLocked(),
    )
    .executeTakeFirst()
}

async function purgeCalendarReplySpool(db: Db, signal: AbortSignal) {
  let deleted: bigint
  do {
    signal.throwIfAborted()
    const result = await db
      .deleteFrom('calendar_reply_spool')
      .where(
        'delivery_key',
        'in',
        db
          .selectFrom('calendar_reply_spool')
          .select('delivery_key')
          .where('expires_at', '<=', sql<Date>`now()`)
          .orderBy('expires_at')
          .limit(CALENDAR_REPLY_SPOOL_CLEANUP_BATCH)
          .forUpdate()
          .skipLocked(),
      )
      .executeTakeFirst()
    deleted = result.numDeletedRows
  } while (deleted === BigInt(CALENDAR_REPLY_SPOOL_CLEANUP_BATCH))
}

export function notificationEmailCleanupJob(deps: {
  db: Db
  cloud?: boolean
  now?: (() => Temporal.Instant) | undefined
}) {
  return defineJob({
    name: 'notification-email-cleanup',
    payload: z.strictObject({}),
    policy: 'exclusive',
    concurrency: 1,
    schedule: { cron: '17 * * * *', payload: {} },
    handler: async (_, { signal }) => {
      const now = new Date((deps.now?.() ?? Temporal.Now.instant()).epochMilliseconds)
      await purgeNotificationEmailSends(deps.db, now)
      await purgeBookingSeriesAdmissions(deps.db, now)
      if (deps.cloud) await purgeHostMailEvidence(deps.db)
      await purgeMailFeedbackEvents(deps.db, now, deps.cloud)
      await purgeCalendarReplySpool(deps.db, signal)
      let deleted: number
      do {
        signal.throwIfAborted()
        deleted = await purgeExpiredCalendarReplyDedupe(deps.db, now)
      } while (deleted === CALENDAR_REPLY_DEDUPE_PURGE_BATCH)
    },
  })
}
