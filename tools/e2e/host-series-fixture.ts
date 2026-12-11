import { createHash, randomUUID } from 'node:crypto'
import { sql } from 'kysely'
import type { Db } from '../../packages/db/src/index.ts'
import { createPublicTeamBookingSeries } from '../../packages/scheduling/src/recurring-creation.ts'
import { previewPublicTeamBookingSeries } from '../../packages/scheduling/src/recurring-preview.ts'
import type { createFixtures } from '../../packages/scheduling/src/testing.ts'

export const SERIES_EVENT_TITLE = 'Fixture weekly series'
export const SERIES_MEETINGS = {
  started: 'https://meet.google.com/abc-defg-hij',
  original: 'https://meet.google.com/abc-defg-klm',
  moved: 'https://meet.google.com/abc-defg-nop',
}

export function hostSeriesFixture(
  db: Db,
  fixtures: ReturnType<typeof createFixtures>,
  teamId: string,
  hostId: string,
) {
  async function ready(bookingId: string, url: string) {
    await db.transaction().execute(async (trx) => {
      await trx
        .updateTable('bookings')
        .set({ location: { kind: 'google_meet', autoCreate: true, url } })
        .where('id', '=', bookingId)
        .where('organization_id', '=', teamId)
        .executeTakeFirstOrThrow()
      await trx
        .updateTable('booking_conferences')
        .set({ state: 'ready', applied_revision: sql`revision`, error_code: null })
        .where('booking_id', '=', bookingId)
        .where('organization_id', '=', teamId)
        .returning('booking_id')
        .executeTakeFirstOrThrow()
    })
  }

  return {
    ready,
    async seed() {
      const slug = 'host-series'
      const eventId = await fixtures.eventType(teamId, null, {
        slug,
        title: SERIES_EVENT_TITLE,
        location: { kind: 'google_meet', autoCreate: true },
        hosts: [{ userId: hostId }],
      })
      await db
        .updateTable('event_types')
        .set({ recurrence: { timeZone: 'UTC', allowedPatterns: ['weekly'], maxOccurrences: 4 } })
        .where('id', '=', eventId)
        .execute()

      const yesterday = Temporal.Now.plainDateISO('UTC').subtract({ days: 1 })
      const date = yesterday.subtract({ days: Math.max(0, yesterday.dayOfWeek - 5) })
      const firstLocalStart = `${date}T10:00:00+00:00`
      const input = {
        handle: 'FixtureTeam',
        slug,
        firstLocalStart,
        rule: { pattern: 'weekly', count: 4 },
      }
      // Admit through the scheduling service at the historical creation time. The HTTP server
      // keeps its production admission default, with the fake provider's results seeded below.
      const recurringBookingsEnabled = true
      const ctx = {
        db,
        recurringBookingsEnabled,
        automaticMeet: true,
        now: () => Temporal.Instant.from(firstLocalStart).subtract({ hours: 24 }),
      }
      const expectedPreview = await previewPublicTeamBookingSeries(ctx, input)
      const { seriesId, occurrences } = await createPublicTeamBookingSeries(
        ctx,
        {
          ...input,
          expectedPreview,
          idempotencyKey: randomUUID(),
          invitee: {
            name: 'Fixture Series Invitee',
            email: 'series@hourmere.invalid',
            timeZone: 'UTC',
          },
        },
        {
          recurringBookingsEnabled,
          actorDigest: createHash('sha256').update('fixture-host-series').digest(),
        },
      )
      const [started, pending, failed, movable] = occurrences
      if (!started || !pending || !failed || !movable)
        throw new Error('Expected four series members')
      await ready(started.bookingId, SERIES_MEETINGS.started)
      await ready(movable.bookingId, SERIES_MEETINGS.original)
      await db
        .updateTable('booking_conferences')
        .set({ state: 'failed', error_code: 'conference_failed' })
        .where('booking_id', '=', failed.bookingId)
        .returning('booking_id')
        .executeTakeFirstOrThrow()
      return { seriesId, started, pending, failed, movable }
    },
  }
}
