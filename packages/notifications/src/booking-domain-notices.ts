import { interfaceLanguage } from '@hourmere/core/language'
import { type BookingDomains, type Database, type Db, mailRecipientHash } from '@hourmere/db'
import { scimSuspended } from '@hourmere/db/scim-suspension'
import { defineJob, type EnqueueOptions } from '@hourmere/jobs'
import { mailMessage } from '@hourmere/mail/catalogue'
import { type Selectable, sql, type Transaction } from 'kysely'
import { z } from 'zod'
import type { NotificationDeps } from './index.ts'
import { lockNotificationEmailBudget, notificationEmailBudget } from './mail-limits.ts'

const name = 'booking-domain-owner-email'
const payload = z.strictObject({
  organizationId: z.uuid(),
  claimId: z.uuid(),
  generation: z.uuid(),
  userId: z.uuid(),
  reason: z.enum(['expiring', 'suspended']),
})
type Notice = z.infer<typeof payload>

export interface BookingDomainNoticeQueue {
  enqueue(job: typeof name, notice: Notice, options: EnqueueOptions): Promise<string | null>
}

function owners(db: Db, organizationId: string) {
  return db
    .selectFrom('auth.member as member')
    .innerJoin('auth.user as account', 'account.id', 'member.userId')
    .leftJoin(
      'personal_organizations as personal',
      'personal.organization_id',
      'member.organizationId',
    )
    .where('member.organizationId', '=', organizationId)
    .where('account.emailVerified', '=', true)
    .where(({ or, eb, ref }) =>
      or([eb('personal.user_id', 'is', null), eb('personal.user_id', '=', ref('account.id'))]),
    )
    .where(sql<boolean>`EXISTS (
      SELECT FROM unnest(string_to_array(member.role, ',')) AS roles(token)
      WHERE btrim(token) = 'owner'
    )`)
    .where(({ not, ref }) => not(scimSuspended(organizationId, ref('account.id'), true)))
}

function identity({ claimId, generation, reason, userId }: Notice) {
  return [claimId, generation, reason, userId].join(':')
}

/** Called on the first check in the warning window or the transition to suspended.
 * The transition, including its last-check watermark, and all jobs commit together. */
export async function notifyBookingDomainOwner(
  trx: Transaction<Database>,
  claim: Selectable<BookingDomains>,
  reason: Notice['reason'],
  queue: BookingDomainNoticeQueue,
) {
  const { organization_id: organizationId, id: claimId, generation } = claim
  if (!organizationId) return
  const recipients = await owners(trx, organizationId).select('member.userId').execute()
  for (const { userId } of recipients) {
    const notice = { organizationId, claimId, generation, userId, reason }
    // An exclusive queue returns null when this same intent is already pending.
    await queue.enqueue(name, notice, { transaction: trx, singletonKey: identity(notice) })
  }
}

function recipient(db: Db, notice: Notice) {
  let query = owners(db, notice.organizationId)
    .innerJoin('booking_domains as claim', 'claim.organization_id', 'member.organizationId')
    .leftJoin('profiles as profile', 'profile.user_id', 'account.id')
    .select(['account.email', 'profile.locale', 'claim.generation_expires_at'])
    .where('member.userId', '=', notice.userId)
    .where('claim.id', '=', notice.claimId)
    .where('claim.generation', '=', notice.generation)
  if (notice.reason === 'suspended') query = query.where('claim.state', '=', 'suspended')
  else
    query = query
      .where('claim.state', 'in', ['verified', 'active'])
      .where('claim.proof_expires_at', '>', sql<Date>`clock_timestamp()`)
      .where(
        'claim.generation_expires_at',
        '<=',
        sql<Date>`clock_timestamp() + interval '720 hours'`,
      )
  return query.executeTakeFirst()
}

export function bookingDomainNoticeJob(deps: NotificationDeps | undefined) {
  return defineJob({
    name,
    payload,
    policy: 'exclusive',
    // Keep the retry window shorter than the shared two-day mail receipt retention.
    retentionSeconds: 24 * 3600,
    handler: async (notice, { signal }) => {
      if (!deps || deps.mailer.deliveryAvailable === false) return
      const receipt = mailRecipientHash(identity(notice), deps.secret, 'booking-domain-notice')
      try {
        await deps.db.transaction().execute(async (trx) => {
          // As with calendar replies, serialize send receipts without holding a
          // membership, organization or claim lock across SMTP.
          await lockNotificationEmailBudget(trx)
          if (
            await trx
              .selectFrom('notification_email_sends')
              .select('sent_at')
              .where('recipient_hash', '=', receipt)
              .executeTakeFirst()
          )
            return
          const owner = await recipient(trx, notice)
          if (!owner) return
          const { now } = await trx
            .selectNoFrom(sql<Date>`clock_timestamp()`.as('now'))
            .executeTakeFirstOrThrow()
          if (await notificationEmailBudget(trx, deps, receipt, false, now, owner.email)) return
          const current = await recipient(trx, notice)
          if (!current || current.email !== owner.email) return
          const language = interfaceLanguage(current.locale) ?? 'en'
          signal.throwIfAborted()
          await deps.mailer.send(
            {
              sensitive: true,
              to: current.email,
              messageId: `<booking-domain-${receipt.toString('hex')}@hourmere>`,
              subject: mailMessage(language, `bookingDomain.${notice.reason}.subject`),
              text: mailMessage(language, `bookingDomain.${notice.reason}.message`, {
                expires: current.generation_expires_at?.toISOString() ?? '',
                link: new URL('/app/settings#booking-domain-heading', deps.publicUrl).href,
              }),
            },
            { signal },
          )
          await trx
            .insertInto('notification_email_sends')
            .values({ recipient_hash: receipt, sent_at: sql<Date>`clock_timestamp()` })
            .execute()
        })
      } catch {
        throw new Error('Booking domain owner email could not be sent')
      }
    },
  })
}
