import { createHash, randomUUID } from 'node:crypto'
import type { Insertable } from 'kysely'
import type { Database, Db } from '../../packages/db/src/index.ts'

export const analyticsRange = {
  startDate: '2026-02-01',
  endDate: '2026-05-01',
  timeZone: 'Europe/Berlin',
}

export async function seedAnalyticsHistory(
  db: Db,
  host: { organizationId: string; userId: string },
  eventTypeId: string,
) {
  const { startDate, timeZone } = analyticsRange
  const firstDay = Temporal.PlainDate.from(startDate)
  const bookings: (Insertable<Database['bookings']> & { id: string })[] = []
  function recordBooking(
    created: Temporal.Instant,
    starts: Temporal.Instant,
    action: 'confirmed' | 'rescheduled' | 'cancelled' = 'confirmed',
  ) {
    const changed = created.add({ minutes: 45 }).toString()
    const id = randomUUID()
    const base = {
      organization_id: host.organizationId,
      event_type_id: eventTypeId,
      required_host_user_ids: [host.userId],
      title: 'Fixture call',
      source: 'web',
    }
    bookings.push({
      ...base,
      id,
      start_at: starts.toString(),
      end_at: starts.add({ minutes: 15 }).toString(),
      created_at: created.toString(),
      status: action === 'confirmed' ? 'confirmed' : 'cancelled',
      cancelled_at: action === 'confirmed' ? null : changed,
      manage_token_hash: createHash('sha256').update(id).digest(),
    })
    if (action === 'rescheduled') {
      const successor = randomUUID()
      bookings.push({
        ...base,
        id: successor,
        start_at: starts.add({ minutes: 15 }).toString(),
        end_at: starts.add({ minutes: 30 }).toString(),
        created_at: changed,
        rescheduled_from_id: id,
        manage_token_hash: createHash('sha256').update(successor).digest(),
      })
    }
  }

  for (let offset = 0; offset < 90; offset++) {
    const day = firstDay.add({ days: offset })
    // A busy weekday stretch, with isolated bookings before and after it.
    let count = 0
    if (offset >= 28 && offset < 54 && day.dayOfWeek <= 5) count = 7 + (offset % 8)
    else if (offset === 89) count = 2
    else if (offset === 0 || (day.dayOfWeek === 2 && offset % 3 === 0)) count = 1
    const operation = day.toZonedDateTime({ timeZone, plainTime: '09:00' }).toInstant()
    const meeting = day
      .add({ days: 3 })
      .toZonedDateTime({ timeZone, plainTime: '09:00' })
      .toInstant()
    for (let index = 0; index < count; index++) {
      const action = index % 5 === 1 ? 'rescheduled' : index % 5 === 3 ? 'cancelled' : 'confirmed'
      const minutes = index * 30
      recordBooking(operation.add({ minutes }), meeting.add({ minutes }), action)
    }
  }

  // Berlin's spring clock change makes these four UTC instants fall on three local days.
  const boundary = [
    '2026-03-28T22:59:00Z',
    '2026-03-28T23:00:00Z',
    '2026-03-29T21:59:00Z',
    '2026-03-29T22:00:00Z',
  ]
  for (const [index, instant] of boundary.entries()) {
    recordBooking(
      Temporal.Instant.from(instant),
      Temporal.Instant.from('2026-04-03T15:00:00Z').add({ hours: index }),
    )
  }

  await db.transaction().execute(async (trx) => {
    await trx.insertInto('bookings').values(bookings).execute()
    await trx
      .insertInto('booking_hosts')
      .values(bookings.map(({ id }) => ({ booking_id: id, user_id: host.userId })))
      .execute()
    await trx
      .insertInto('booking_attendees')
      .values(
        bookings.map(({ id }, index) => ({
          booking_id: id,
          name: 'Synthetic invitee',
          email: `analytics-${index}@hourmere.invalid`,
          time_zone: timeZone,
          is_booker: true,
        })),
      )
      .execute()
  })
}
