import { interfaceLanguage } from '@hourmere/core/language'
import {
  type CalendarReplyTransition,
  type CaptureCalendarReplyTransition,
  type Db,
  mailRecipientHash,
} from '@hourmere/db'
import { scimSuspended } from '@hourmere/db/scim-suspension'
import { defineJob, type EnqueueOptions } from '@hourmere/jobs'
import { calendarReplyEmail, type Mailer } from '@hourmere/mail'
import { sql } from 'kysely'
import { z } from 'zod'
import {
  lockNotificationEmailBudget,
  type NotificationMailLimits,
  notificationEmailBudget,
} from './mail-limits.ts'

const name = 'calendar-reply-notice-v1'
const quietSeconds = 60
const payload = z.strictObject({
  organizationId: z.uuid(),
  bookingRootId: z.uuid(),
  bookingId: z.uuid(),
  attendeeId: z.uuid(),
  sequence: z.number().int().nonnegative(),
  partstat: z.enum(['ACCEPTED', 'DECLINED', 'TENTATIVE']),
  dtstamp: z.iso.datetime(),
})
type Notice = z.infer<typeof payload>

interface CalendarReplyNoticeQueue {
  enqueue(job: typeof name, notice: Notice, options: EnqueueOptions): Promise<string | null>
}

/** Attach to recordCalendarReply so the state and its outbox job commit together. */
export function captureCalendarReplyNotice(
  queue: CalendarReplyNoticeQueue,
  enabled = false,
): CaptureCalendarReplyTransition {
  return async (trx, { previousPartstat, dtstamp, ...scope }: CalendarReplyTransition) => {
    if (!enabled || (previousPartstat === null && scope.partstat !== 'DECLINED')) return
    if (!trx.isTransaction) throw new Error('Calendar reply notice requires a transaction')
    const { now } = await trx
      .selectNoFrom(sql<Date>`clock_timestamp()`.as('now'))
      .executeTakeFirstOrThrow()
    const queued = await queue.enqueue(
      name,
      { ...scope, dtstamp: dtstamp.toISOString() },
      {
        transaction: trx,
        singletonKey: scope.attendeeId,
        startAfter: new Date(now.getTime() + quietSeconds * 1_000),
      },
    )
    if (!queued) throw new Error('Calendar reply notice could not be queued')
  }
}

function currentRecipient(
  db: Db,
  notice: Notice,
  jobId: string,
  userId: string,
  scimResourcesEnabled: boolean,
) {
  return (
    db
      .selectFrom('booking_attendee_replies as reply')
      .innerJoin('bookings as booking', 'booking.id', 'reply.booking_id')
      .innerJoin('bookings as root', 'root.id', 'reply.booking_root_id')
      .innerJoin('booking_attendees as attendee', 'attendee.id', 'reply.attendee_id')
      .innerJoin('booking_hosts as host', 'host.booking_id', 'booking.id')
      .innerJoin('auth.user as user', 'user.id', 'host.user_id')
      .innerJoin('auth.member as member', (join) =>
        join
          .onRef('member.userId', '=', 'user.id')
          .onRef('member.organizationId', '=', 'booking.organization_id'),
      )
      .leftJoin('profiles as profile', 'profile.user_id', 'user.id')
      .select(['user.email', 'profile.locale', 'booking.title', 'attendee.name'])
      .where('reply.organization_id', '=', notice.organizationId)
      .where('reply.booking_id', '=', notice.bookingId)
      .where('reply.booking_root_id', '=', notice.bookingRootId)
      .where('reply.attendee_id', '=', notice.attendeeId)
      .where('reply.sequence', '=', notice.sequence)
      .where('reply.partstat', '=', notice.partstat)
      .where('reply.dtstamp', '>=', new Date(notice.dtstamp))
      .whereRef('booking.organization_id', '=', 'reply.organization_id')
      .whereRef('root.organization_id', '=', 'reply.organization_id')
      .where('root.rescheduled_from_id', 'is', null)
      .where('root.calendar_reply_eligible', '=', true)
      .where('booking.status', '=', 'confirmed')
      .where('booking.group_slot_id', 'is', null)
      .where('booking.source', '<>', 'import')
      .where('user.id', '=', userId)
      .where('user.emailVerified', '=', true)
      .where(({ not, ref }) =>
        not(scimSuspended(ref('booking.organization_id'), ref('user.id'), scimResourcesEnabled)),
      )
      .where(({ not, exists, selectFrom }) =>
        not(
          exists(
            selectFrom('bookings as successor')
              .select('successor.id')
              .whereRef('successor.rescheduled_from_id', '=', 'booking.id'),
          ),
        ),
      )
      // The transactional queue is the transition journal. Do not filter by job state:
      // a superseding transition can already be complete, failed, or suppressed.
      .where(sql<boolean>`EXISTS (
      SELECT 1 FROM pgboss.job AS current_job
      WHERE current_job.name = ${name} AND current_job.id = ${jobId}::uuid
        AND current_job.data = ${JSON.stringify(notice)}::jsonb
        AND current_job.created_on > clock_timestamp() - interval '24 hours'
    ) AND NOT EXISTS (
      SELECT 1 FROM pgboss.job AS newer
      WHERE newer.name = ${name} AND newer.singleton_key = ${notice.attendeeId}
        AND newer.data->>'bookingId' = ${notice.bookingId}
        AND newer.data->>'organizationId' = ${notice.organizationId}
        AND newer.data->>'dtstamp' > ${notice.dtstamp}
    )`)
      .executeTakeFirst()
  )
}

export function calendarReplyNoticeJob({
  db,
  enabled,
  mailer,
  limits,
  secret,
  scimResourcesEnabled = false,
}: {
  db: Db
  enabled?: boolean | undefined
  mailer?: Mailer | undefined
  limits: NotificationMailLimits
  secret: string
  scimResourcesEnabled?: boolean | undefined
}) {
  return defineJob({
    name,
    payload,
    policy: 'singleton',
    retentionSeconds: 24 * 60 * 60,
    // Keep completed transitions longer than an earlier job can remain runnable.
    deleteAfterSeconds: 48 * 60 * 60,
    handler: async (notice, { id, signal }) => {
      if (!enabled || !mailer || mailer.deliveryAvailable === false) return
      try {
        const hosts = await db
          .selectFrom('booking_hosts')
          .select('user_id')
          .where('booking_id', '=', notice.bookingId)
          .orderBy('user_id')
          .execute()
        for (const { user_id } of hosts) {
          signal.throwIfAborted()
          await db.transaction().execute(async (trx) => {
            // The shared budget fence also serializes checks and writes of successful
            // delivery receipts. No membership or booking rows are locked over SMTP.
            await lockNotificationEmailBudget(trx)
            const recipient = await currentRecipient(trx, notice, id, user_id, scimResourcesEnabled)
            if (!recipient) return
            const receipt = mailRecipientHash(
              [
                notice.organizationId,
                notice.bookingId,
                notice.attendeeId,
                notice.dtstamp,
                user_id,
              ].join(':'),
              secret,
              'calendar-reply-notice',
            )
            if (
              await trx
                .selectFrom('notification_email_sends')
                .select('sent_at')
                .where('recipient_hash', '=', receipt)
                .executeTakeFirst()
            )
              return
            const { now } = await trx
              .selectNoFrom(sql<Date>`clock_timestamp()`.as('now'))
              .executeTakeFirstOrThrow()
            if (await notificationEmailBudget(trx, limits, receipt, false, now, recipient.email))
              return
            const current = await currentRecipient(trx, notice, id, user_id, scimResourcesEnabled)
            if (!current || current.email !== recipient.email) return
            signal.throwIfAborted()
            await mailer.send(
              calendarReplyEmail({
                to: current.email,
                language: interfaceLanguage(current.locale) ?? 'en',
                attendee: current.name,
                booking: current.title,
                partstat: notice.partstat,
                messageId: `<calendar-reply-${receipt.toString('hex')}@hourmere>`,
              }),
              { signal },
            )
            await trx
              .insertInto('notification_email_sends')
              .values({ recipient_hash: receipt, sent_at: sql<Date>`clock_timestamp()` })
              .execute()
          })
        }
      } catch {
        throw new Error('Calendar reply notice could not be sent')
      }
    },
  })
}
