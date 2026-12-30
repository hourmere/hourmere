import { randomUUID } from 'node:crypto'
import { bookingDispatchBlocked, createDb, type Db } from '@hourmere/db'
import { createTestDatabase, type TestDatabase } from '@hourmere/db/testing'
import type { MailMessage } from '@hourmere/mail'
import { bookingNotificationJob, bookingNotifier } from '@hourmere/notifications'
import {
  cancelTeamDeletionBookings,
  getPublicBranding,
  getPublicTeam,
  getPublicTeamEventType,
} from '@hourmere/scheduling'
import { createFixtures, createTestTeam, createTestUser } from '@hourmere/scheduling/testing'
import { sql } from 'kysely'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { lockOrganization } from '../../../packages/scheduling/src/hosts.ts'
import { unpublishTeam } from './team-deletion-unpublish.ts'

describe.skipIf(!process.env.DATABASE_URL)('team deletion scheduling boundary', () => {
  let owned: TestDatabase
  let db: Db
  beforeAll(async () => {
    owned = await createTestDatabase(process.env.DATABASE_URL as string)
    db = createDb(owned.pool)
  })
  afterAll(async () => {
    await owned?.drop()
  })

  async function begin(trx: Db, organizationId: string, userId: string) {
    await trx
      .selectFrom('auth.organization')
      .select('id')
      .where('id', '=', organizationId)
      .forUpdate()
      .executeTakeFirstOrThrow()
    const request = await trx
      .insertInto('deletion_requests')
      .values({
        scope: 'organization',
        subject_id: organizationId,
        requested_by: userId,
        requested_at: sql`now()`,
        cancel_before: sql`now()+interval '672 hours'`,
        purge_before: sql`now()+interval '720 hours'`,
      })
      .returningAll()
      .executeTakeFirstOrThrow()
    await trx
      .insertInto('deletion_barriers')
      .values({
        scope: 'organization',
        subject_id: organizationId,
        generation: request.generation,
      })
      .execute()
    return request
  }

  it('checks the team barrier in a fresh snapshot after waiting for the organization lock', async () => {
    const owner = await createTestUser(db)
    const team = await createTestTeam(db, [{ user: owner, role: 'owner' }])
    let contender: Promise<unknown> | undefined
    await db.transaction().execute(async (trx) => {
      await begin(trx, team.id, owner.id)
      contender = db
        .transaction()
        .execute(async (writer) => {
          await lockOrganization(writer, team.id)
          return 'authorized'
        })
        .catch((error: unknown) => error)
      await vi.waitFor(async () => {
        await sql`SELECT pg_stat_clear_snapshot()`.execute(trx)
        const waiting = await sql`SELECT FROM pg_stat_activity
          WHERE datname=current_database() AND pg_backend_pid()=ANY(pg_blocking_pids(pid))`.execute(
          trx,
        )
        expect(waiting.rows.length).toBe(1)
      })
    })
    expect(await contender).toMatchObject({ kind: 'not_found', code: 'event_type_not_found' })
  })

  async function integrations(organizationId: string) {
    await db.transaction().execute(async (trx) => {
      const { id } = await trx
        .insertInto('workflow_definitions')
        .values({ organization_id: organizationId, enabled: true })
        .returning('id')
        .executeTakeFirstOrThrow()
      await trx
        .insertInto('workflow_revisions')
        .values({
          organization_id: organizationId,
          workflow_id: id,
          revision: 1,
          definition: JSON.stringify({
            name: 'Reminder',
            scope: { type: 'all_event_types' },
            trigger: { type: 'before_start', offsetMinutes: 30 },
            conditions: [],
            actions: [{ type: 'email' }],
          }),
        })
        .execute()
      await trx
        .insertInto('webhooks')
        .values({
          organization_id: organizationId,
          url: 'https://webhook.example.test/',
          secret_ciphertext: Buffer.from('synthetic'),
          events: ['booking.created', 'booking.cancelled'],
        })
        .execute()
    })
  }

  it('unpublishes only the team and privately cancels future meetings even when the owner is not a host', async () => {
    const f = createFixtures(db)
    const owner = await createTestUser(db),
      host = await createTestUser(db)
    const team = await createTestTeam(db, [
      { user: owner, role: 'owner' },
      { user: host, role: 'member' },
    ])
    const other = await createTestTeam(db, [
      { user: owner, role: 'owner' },
      { user: host, role: 'member' },
    ])
    const personal = host.principal.organization.id
    const calendar = await f.meetDestination(host.id)
    await integrations(team.id)
    await integrations(other.id)
    await db
      .insertInto('organization_branding')
      .values({ organization_id: team.id, brand_primary_color: '#123456' })
      .execute()
    const e = await f.eventType(team.id, null, { slug: 'demo', hosts: [{ userId: host.id }] })
    const otherEvent = await f.eventType(other.id, null, { hosts: [{ userId: owner.id }] })
    const personalEvent = await f.eventType(personal, host.id)
    const ctx = { db, now: () => Temporal.Now.instant(), teamPublicHomeOrganizationIds: [team.id] }
    const handle = team.as(owner).organization.slug
    const page = () => getPublicTeam(ctx, { handle })
    const event = () => getPublicTeamEventType(ctx, { handle, slug: 'demo' })
    expect((await page()).eventTypes).toHaveLength(1)
    expect((await event()).slug).toBe('demo')
    expect(await getPublicBranding(db, team.id)).toBeDefined()
    const email = 'booker@example.test',
      guest = 'guest@example.test'
    const booking = await f.booking(team.id, [host.id], '2050-03-01T10:00Z', '2050-03-01T11:00Z', {
      attendee: { name: 'Booker', email },
      eventTypeId: e,
    })
    await db
      .insertInto('booking_attendees')
      .values({
        booking_id: booking,
        name: 'Guest',
        email: guest,
        time_zone: 'UTC',
        is_booker: false,
      })
      .execute()
    const imported = await f.booking(team.id, [host.id], '2050-03-02T10:00Z', '2050-03-02T11:00Z', {
      source: 'import',
    })
    const past = await f.booking(team.id, [host.id], '2020-03-02T10:00Z', '2020-03-02T11:00Z')
    const outside = await f.booking(other.id, [owner.id], '2050-03-03T10:00Z', '2050-03-03T11:00Z')
    const own = await f.booking(personal, [host.id], '2050-03-04T10:00Z', '2050-03-04T11:00Z')
    const queued: unknown[] = []
    const notify = bookingNotifier({
      enqueue: async (_name, data, options) => {
        expect(options?.transaction).toBeDefined()
        queued.push(data)
        return randomUUID()
      },
    })
    const generation = await db.transaction().execute(async (trx) => {
      const { generation, requested_at: requestedAt } = await begin(trx, team.id, owner.id)
      await unpublishTeam(trx, team.id, generation, requestedAt)
      await cancelTeamDeletionBookings(trx, {
        organizationId: team.id,
        userId: owner.id,
        generation,
        requestedAt,
        notify,
      })
      return generation
    })
    expect(queued).toEqual([
      { bookingId: booking, kind: 'cancelled', deletionGeneration: generation },
    ])
    await expect(page()).rejects.toMatchObject({ code: 'team_not_found' })
    await expect(event()).rejects.toMatchObject({ code: 'event_type_not_found' })
    expect(await getPublicBranding(db, team.id)).toBeUndefined()
    expect(await bookingDispatchBlocked(db, booking)).toBe(true)
    await db.deleteFrom('deletion_barriers').where('generation', '=', generation).execute()
    await db
      .updateTable('deletion_requests')
      .set({ state: 'cancelled' })
      .where('generation', '=', generation)
      .execute()
    await expect(page()).rejects.toMatchObject({ code: 'team_not_found' })
    await expect(event()).rejects.toMatchObject({ code: 'event_type_not_found' })
    expect(await getPublicBranding(db, team.id)).toBeUndefined()
    expect(await bookingDispatchBlocked(db, booking)).toBe(true)
    expect(await bookingDispatchBlocked(db, own)).toBe(false)
    expect(await bookingDispatchBlocked(db, outside)).toBe(false)
    const bookings = await db
      .selectFrom('bookings')
      .select(['id', 'status'])
      .where('id', 'in', [past, booking, imported, outside, own])
      .execute()
    expect(Object.fromEntries(bookings.map((row) => [row.id, row.status]))).toEqual({
      [booking]: 'cancelled',
      [past]: 'confirmed',
      [outside]: 'confirmed',
      [own]: 'confirmed',
    })
    expect(
      await db.selectFrom('calendars').select('id').where('id', '=', calendar).execute(),
    ).toEqual([{ id: calendar }])
    expect(
      (
        await db
          .selectFrom('event_types')
          .select('id')
          .where('id', 'in', [e, otherEvent, personalEvent])
          .where('is_active', '=', true)
          .execute()
      )
        .map((row) => row.id)
        .sort(),
    ).toEqual([otherEvent, personalEvent].sort())
    expect(
      await db
        .selectFrom('webhooks')
        .select('organization_id')
        .where('is_active', '=', true)
        .execute(),
    ).toEqual([{ organization_id: other.id }])
    expect(
      await db
        .selectFrom('workflow_definitions')
        .select('organization_id')
        .where('enabled', '=', true)
        .execute(),
    ).toEqual([{ organization_id: other.id }])
    const messages: MailMessage[] = []
    const job = bookingNotificationJob({
      db,
      publicUrl: 'https://example.test',
      secret: randomUUID(),
      mailer: {
        senderEmail: 'calendar@example.test',
        async send(message) {
          messages.push(message)
        },
      },
    })
    for (let i = 0; i < 2; i++)
      await job.handler(job.payload.parse(queued[0]), {
        id: randomUUID(),
        attempt: 1,
        signal: new AbortController().signal,
      })
    expect(messages.map((m) => m.to).sort()).toEqual([email, guest])
    for (const message of messages) {
      expect(message.attachments?.[0]?.content).toContain('METHOD:CANCEL')
      expect(JSON.stringify(message)).not.toContain(message.to === email ? guest : email)
      expect(JSON.stringify(message)).not.toMatch(/deletion|deleted|#token=/i)
    }
    await db.updateTable('event_types').set({ is_active: true }).where('id', '=', e).execute()
    expect((await page()).eventTypes).toHaveLength(1)
    expect(await getPublicBranding(db, team.id)).toBeDefined()
  })
})
