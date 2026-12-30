import { createHash } from 'node:crypto'
import type { Database, PurgeTarget } from '@hourmere/db'
import { signInEmailMatches } from '@hourmere/notifications'
import { sql, type Transaction } from 'kysely'
import {
  calendarReplySpoolEncryptionKey,
  readCalendarReplySpoolPayload,
} from './calendar-reply-spool-codec.ts'

// Backups can contain unsent, encrypted envelopes from before the barrier.
// Match the signed routing token, never a reply sender or an attendee mailbox.
export async function purgeOutboxBatch(
  trx: Transaction<Database>,
  target: PurgeTarget,
  phase: string,
  cursor: string | null,
  config: { secret: string; publicUrl: string },
) {
  const limit = 25
  if (phase === 'outbox') {
    const rows = target.email
      ? await trx
          .selectFrom('sign_in_emails')
          .select(['id', 'encrypted_payload'])
          .where(sql<boolean>`${cursor}::uuid IS NULL OR id > ${cursor}::uuid`)
          .orderBy('id')
          .limit(limit)
          .forUpdate()
          .execute()
      : []
    const ids = rows
      .filter(
        (r) => target.email && signInEmailMatches(config, r.id, r.encrypted_payload, target.email),
      )
      .map((r) => r.id)
    if (ids.length) {
      if (
        (
          await sql`SELECT FROM pg_namespace WHERE nspname='pgboss' AND to_regclass('pgboss.job') IS NOT NULL`.execute(
            trx,
          )
        ).rows.length
      ) {
        await sql`DELETE FROM pgboss.job WHERE name='sign-in-email' AND data->>'emailId'=ANY(${ids}::text[])`.execute(
          trx,
        )
        if (
          (
            await sql`SELECT FROM pgboss.job WHERE name='sign-in-email' AND data->>'emailId'=ANY(${ids}::text[]) LIMIT 1`.execute(
              trx,
            )
          ).rows.length
        )
          throw new Error('Incomplete sign-in queue deletion')
      }
      const removed = await trx
        .deleteFrom('sign_in_emails')
        .where('id', 'in', ids)
        .executeTakeFirst()
      if (removed.numDeletedRows !== BigInt(ids.length))
        throw new Error('Incomplete sign-in deletion')
    }
    return rows.length === limit
      ? { phase, cursor: rows.at(-1)?.id ?? null }
      : { phase: 'calendar', cursor: null }
  }
  const rows = target.organizationId
    ? await trx
        .selectFrom('calendar_reply_spool')
        .select(['delivery_key', 'encrypted_payload'])
        .where('delivery_key', '>', Buffer.from(cursor ?? '', 'hex'))
        .where('encrypted_payload', 'is not', null)
        .orderBy('delivery_key')
        .limit(limit)
        .forUpdate()
        .execute()
    : []
  const key = calendarReplySpoolEncryptionKey(config.secret)
  for (const row of rows) {
    if (!row.encrypted_payload) continue
    const delivery = readCalendarReplySpoolPayload(key, row.delivery_key, row.encrypted_payload)
    if (!delivery) throw new Error('Unreadable calendar envelope')
    const token = delivery.envelopeRecipient.toLowerCase().match(/\+([a-z2-7]{26})@/)?.[1]
    if (!token) continue
    const digest = createHash('sha256').update(token).digest('hex')
    const match = await trx
      .selectFrom('bookings')
      .select('id')
      .where('organization_id', '=', target.organizationId as string)
      .where('calendar_reply_token_digest', '=', digest)
      .executeTakeFirst()
    if (match)
      await trx
        .deleteFrom('calendar_reply_spool')
        .where('delivery_key', '=', row.delivery_key)
        .returning('delivery_key')
        .executeTakeFirstOrThrow()
  }
  return rows.length === limit
    ? { phase, cursor: rows.at(-1)?.delivery_key.toString('hex') ?? null }
    : { phase: 'retention', cursor: null }
}
