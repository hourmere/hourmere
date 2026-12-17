import { type Database, type Db, importedBookingIds } from '@hourmere/db'
import { sql, type Transaction } from 'kysely'
import { cancelTeamBookingInTransaction, unavailablePaidManagementIds } from './bookings.ts'
import type { BookingNotifier } from './context.ts'
import { resolvedBookingHosts } from './hosts.ts'

/** A booking belongs to its current required hosts, never to a matching attendee address.
 * A handoff cancels the source and creates a replacement with a new set of hosts.
 * Legacy rows can lack a snapshot, including seats with shared host occupancy. */
function hostedBookings(db: Db, userId: string) {
  return db
    .selectFrom('bookings as b')
    .where('b.status', 'in', ['confirmed', 'pending_payment'])
    .where((eb) =>
      eb.or([
        sql<boolean>`${userId}::uuid = ANY(b.required_host_user_ids)`,
        eb(
          'b.id',
          'in',
          db
            .selectFrom(resolvedBookingHosts(db).as('h'))
            .select('h.booking_id')
            .where('h.user_id', '=', userId),
        ),
      ]),
    )
    .where((eb) =>
      eb.not(
        eb.exists(
          eb
            .selectFrom('personal_organizations as p')
            .select('p.user_id')
            .whereRef('p.organization_id', '=', 'b.organization_id')
            .where('p.user_id', '!=', userId),
        ),
      ),
    )
}

/** Include teams left before deletion. The caller repeats this after the organization locks. */
export async function deletionBookingOrganizations(db: Db, userId: string) {
  const rows = await hostedBookings(db, userId)
    .where((eb) =>
      eb.or([
        eb('b.start_at', '>', sql<Date>`clock_timestamp()`),
        eb('b.source', '=', 'import'),
        eb('b.status', '=', 'pending_payment'),
      ]),
    )
    .select('b.organization_id')
    .distinct()
    .execute()
  return rows.map((row) => row.organization_id)
}

interface AccountDeletion {
  userId: string
  personalOrganizationId: string | null
  generation: string
  requestedAt: Date
  notify: BookingNotifier
}

/** The caller owns the actor, affected organization and lifecycle locks through commit.
 * Snapshot all candidates before the first cancellation. Work rows outlive recovery. */
export async function cancelDeletionBookings(
  trx: Transaction<Database>,
  { userId, personalOrganizationId, generation, requestedAt, notify }: AccountDeletion,
) {
  await trx
    .selectFrom('deletion_requests')
    .select('generation')
    .where('generation', '=', generation)
    .where('scope', '=', 'account')
    .where('subject_id', '=', userId)
    .where('state', '=', 'pending')
    .forUpdate()
    .executeTakeFirstOrThrow()
  const now = Temporal.Instant.fromEpochMilliseconds(requestedAt.getTime())
  const personal = trx
    .selectFrom('bookings as b')
    .where('b.status', 'in', ['confirmed', 'pending_payment'])
    .innerJoin('personal_organizations as p', 'p.organization_id', 'b.organization_id')
    .where('p.user_id', '=', userId)
    .where('b.organization_id', '=', personalOrganizationId ?? sql<string>`NULL`)
    .select('b.id')
  const candidates = await trx
    .selectFrom('bookings as b')
    .select(['b.id', 'b.organization_id', 'b.series_occurrence_id', 'b.status'])
    .where('b.id', 'in', hostedBookings(trx, userId).select('b.id').union(personal))
    .where((eb) =>
      eb.or([
        eb('b.start_at', '>', requestedAt),
        eb('b.source', '=', 'import'),
        eb('b.status', '=', 'pending_payment'),
      ]),
    )
    .orderBy('b.organization_id')
    .orderBy('b.id')
    .execute()
  const imports = await importedBookingIds(
    trx,
    candidates.map((row) => row.id),
  )
  const work = (id: string, kind: string, completed = false) =>
    trx
      .insertInto('deletion_work')
      .values({
        generation,
        kind,
        target_id: id,
        completed_at: completed ? requestedAt : null,
      })
      .execute()
  for (const row of candidates) {
    if (imports.has(row.id)) {
      // Removing a local import must never cancel or email from the source system.
      await trx.deleteFrom('bookings').where('id', '=', row.id).execute()
      await work(row.id, 'import_removed', true)
      continue
    }
    if (row.status === 'pending_payment') {
      // Webhook confirmation and expiry serialize on this row, even without the org lock.
      // A verified late payment still follows the existing refund ledger.
      const current = await trx
        .selectFrom('bookings')
        .select(['status', 'start_at'])
        .where('id', '=', row.id)
        .forUpdate()
        .executeTakeFirstOrThrow()
      if (current.status === 'pending_payment') {
        await trx
          .updateTable('bookings')
          .set({ status: 'expired' })
          .where('id', '=', row.id)
          .execute()
        await work(row.id, 'hold_expired', true)
        continue
      }
      if (current.status !== 'confirmed' || current.start_at <= requestedAt) continue
    }
    if ((await unavailablePaidManagementIds(trx, [row.id])).has(row.id)) {
      // Payment identity is uncertain. Leave the booking untouched for reconciliation.
      await work(row.id, 'payment_reconciliation')
      continue
    }
    await work(row.id, 'booking_cancelled')
    await cancelTeamBookingInTransaction(
      trx,
      { userId, organizationId: row.organization_id },
      row.id,
      () => now,
      {
        seriesOccurrenceId: row.series_occurrence_id,
        // Only confirmed attendees are owed these private notices, not other poll voters.
        meetingPollLinked: false,
        notify: (db, event, at) => {
          if (event.type !== 'cancelled') throw new Error('Expected a booking cancellation')
          return notify(db, { ...event, deletionGeneration: generation }, at)
        },
      },
    )
  }
}
