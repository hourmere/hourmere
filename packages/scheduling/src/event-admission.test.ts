import { randomUUID } from 'node:crypto'
import type { EntitlementOverrides, EntitlementPlan } from '@hourmere/core/entitlements'
import { createDb, type Db } from '@hourmere/db'
import { configureEntitlements, enableCloudEntitlements } from '@hourmere/db/entitlements'
import { createTestDatabase, type TestDatabase } from '@hourmere/db/testing'
import { sql } from 'kysely'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  getPublicEventType,
  getPublicTeam,
  getPublicTeamEventType,
  listPublicTeamSlots,
} from './availability.ts'
import {
  cancelManagedBooking,
  createPublicBooking,
  createPublicTeamBooking,
  rescheduleManagedBooking,
} from './bookings.ts'
import {
  activateRoundRobin,
  createEventType,
  duplicateEventType,
  getEventType,
  setEventTypeWaitlist,
  updateEventType,
} from './event-types.ts'
import { finalizeMeetingPoll } from './meeting-poll-finalize.ts'
import { createFinalizeFixture } from './meeting-poll-finalize-fixture.ts'
import {
  createOneTimeBookingLink,
  resolveOneTimeBookingLink,
  revokeOneTimeBookingLink,
} from './one-time-links.ts'
import { generateOpenTimeSnippet } from './open-time-snippets.ts'
import { createFixtures, createTestTeam, createTestUser, testContext } from './testing.ts'
import { joinWaitlist } from './waitlist.ts'

const now = () => Temporal.Instant.from('2030-11-03T12:00:00Z')
const start = Temporal.Instant.from('2030-11-04T09:00:00Z')
const invitee = { name: 'Visitor', email: 'visitor@example.com', timeZone: 'UTC' }
const base = { slug: 'consultation', title: 'Consultation', durationMinutes: 30 }
const serverUrl = process.env.DATABASE_URL

describe.skipIf(!serverUrl)('scheduling under the resource owner’s entitlements', () => {
  let owned: TestDatabase
  let db: Db
  beforeAll(async () => {
    owned = await createTestDatabase(serverUrl as string)
    db = createDb(owned.pool)
    enableCloudEntitlements(db)
  })
  afterAll(async () => {
    await owned?.drop()
  })

  async function assign(
    organizationId: string,
    overrides: EntitlementOverrides = {},
    plan: EntitlementPlan = 'team',
  ) {
    await db
      .insertInto('organization_entitlements')
      .values({
        organization_id: organizationId,
        plan,
        overrides: JSON.stringify(overrides),
      })
      .onConflict((conflict) =>
        conflict.column('organization_id').doUpdateSet({
          plan,
          overrides: JSON.stringify(overrides),
          revision: sql`organization_entitlements.revision + 1`,
        }),
      )
      .execute()
  }

  async function team() {
    const owner = await createTestUser(db)
    const member = await createTestUser(db)
    const org = await createTestTeam(db, [
      { user: owner, role: 'owner' },
      { user: member, role: 'member' },
    ])
    const ctx = testContext(db, org.as(owner), now)
    await createFixtures(db).schedule(owner.id)
    return {
      owner,
      member,
      org,
      ctx,
      address: { handle: ctx.principal.organization.slug, slug: base.slug },
    }
  }

  it('keeps unassigned and self-hosted behavior, controls duplicate and reactivation, and hides downgraded links from visitors', async () => {
    const { owner, member, org, ctx, address } = await team()
    const event = await createEventType(ctx, {
      ...base,
      schedulingType: 'round_robin',
      hosts: [{ userId: owner.id }],
    })
    await activateRoundRobin(ctx, event.id)
    const page = await getPublicTeamEventType(ctx, address)
    await assign(org.id, { 'team.roundRobin': false })
    await expect(duplicateEventType(ctx, event.id)).rejects.toMatchObject({
      key: 'team.roundRobin',
    })
    await expect(activateRoundRobin(ctx, event.id)).rejects.toMatchObject({
      key: 'team.roundRobin',
    })
    await expect(
      updateEventType(testContext(db, org.as(member)), event.id, { title: 'Edit' }),
    ).rejects.toMatchObject({ code: 'insufficient_role' })
    await expect(getPublicTeamEventType(ctx, address)).rejects.toMatchObject({
      code: 'event_type_not_found',
    })
    await expect(
      listPublicTeamSlots(ctx, { ...address, start, end: start.add({ hours: 1 }) }),
    ).rejects.toMatchObject({ code: 'event_type_not_found' })
    await expect(
      createPublicTeamBooking(ctx, { ...address, start, invitee }),
    ).rejects.toMatchObject({ code: 'event_type_not_found' })
    expect(await getEventType(ctx, event.id)).toMatchObject({ id: event.id })
    configureEntitlements(db)
    try {
      expect(await getPublicTeamEventType(ctx, address)).toEqual(page)
    } finally {
      enableCloudEntitlements(db)
    }
    await assign(org.id, {}, 'free')
    await expect(updateEventType(ctx, event.id, { isActive: false })).resolves.toMatchObject({
      isActive: false,
    })
    await expect(updateEventType(ctx, event.id, { isActive: true })).rejects.toMatchObject({
      key: 'team.roundRobin',
    })
    await expect(
      createEventType(ctx, {
        ...base,
        slug: 'collective',
        schedulingType: 'collective',
        hosts: [{ userId: owner.id }, { userId: member.id }],
      }),
    ).rejects.toMatchObject({ key: 'team.collective' })
  })

  it('freezes productive team use above seats, preserving committed booking replays and private cancellation', async () => {
    const { org, ctx, address } = await team()
    const event = await createEventType(ctx, base)
    const input = { ...address, start, invitee, idempotencyKey: randomUUID() }
    const created = await createPublicTeamBooking(ctx, input)
    await assign(org.id, {}, 'pro')
    await expect(updateEventType(ctx, event.id, { title: 'Over seats' })).rejects.toMatchObject({
      key: 'team.members',
    })
    await expect(createPublicTeamBooking(ctx, input)).resolves.toMatchObject({
      replayed: true,
      booking: { id: created.booking.id },
    })
    await expect(
      createPublicTeamBooking(ctx, { ...input, idempotencyKey: randomUUID() }),
    ).rejects.toMatchObject({ code: 'event_type_not_found' })
    await expect(
      cancelManagedBooking(ctx, created.manageToken as string, {}),
    ).resolves.toMatchObject({ status: 'cancelled' })
  })

  it('rejects new links at the reduced active limit, serializing writers and keeping revocation available', async () => {
    const { org, ctx } = await team()
    const event = await createEventType(ctx, base)
    const session = {
      ...ctx,
      principal: { ...ctx.principal, kind: 'session' as const, sessionId: randomUUID() },
    }
    await assign(org.id, { 'links.active': 1 })
    const create = () => createOneTimeBookingLink(session, { eventTypeId: event.id })
    const outcomes = await Promise.allSettled([create(), create()])
    const success = outcomes.find((outcome) => outcome.status === 'fulfilled')
    if (!success) throw new Error('Expected a successful link')
    expect(outcomes.find((outcome) => outcome.status === 'rejected')?.reason).toMatchObject({
      key: 'links.active',
    })
    await assign(org.id, { 'booking.oneTimeLinks': false })
    await expect(create()).rejects.toMatchObject({ key: 'booking.oneTimeLinks' })
    await expect(resolveOneTimeBookingLink(ctx, success.value.token)).rejects.toMatchObject({
      code: 'one_time_link_not_found',
    })
    await revokeOneTimeBookingLink(session, success.value.id)
    expect(
      await db
        .selectFrom('one_time_booking_links')
        .select('state')
        .where('id', '=', success.value.id)
        .executeTakeFirst(),
    ).toEqual({ state: 'revoked' })
  })

  it('applies productive feature restrictions only after saved event access and instance checks', async () => {
    const { org, ctx, address } = await team()
    const event = await createEventType(ctx, base)
    await assign(org.id, {
      'booking.recurring': false,
      'booking.waitlist': false,
      'booking.group': false,
      'booking.slotSnippets': false,
      'team.publicHome': false,
    })
    const recurrence = { timeZone: 'UTC', allowedPatterns: ['weekly' as const] }
    await expect(updateEventType(ctx, event.id, { recurrence })).rejects.toMatchObject({
      code: 'recurrence_not_supported',
    })
    await expect(
      updateEventType({ ...ctx, recurringBookingsEnabled: true }, event.id, { recurrence }),
    ).rejects.toMatchObject({ key: 'booking.recurring' })
    await expect(setEventTypeWaitlist(ctx, event.id, { enabled: true })).rejects.toMatchObject({
      key: 'booking.waitlist',
    })
    await expect(
      createEventType(ctx, {
        ...base,
        slug: 'group',
        bookingMode: 'group',
        groupCapacity: 3,
        allowGuests: false,
      }),
    ).rejects.toMatchObject({ key: 'booking.group' })
    await expect(
      getPublicTeam({ ...ctx, teamPublicHomeOrganizationIds: [org.id] }, address),
    ).rejects.toMatchObject({ code: 'team_not_found' })
    const snippet = (slotSnippetsEnabled: boolean) =>
      generateOpenTimeSnippet(
        ctx,
        { eventTypeId: event.id, from: start.toString(), to: start.add({ hours: 1 }).toString() },
        { publicUrl: 'https://example.test', slotSnippetsEnabled },
      )
    await expect(snippet(false)).rejects.toMatchObject({ code: 'slot_snippets_disabled' })
    await expect(snippet(true)).rejects.toMatchObject({ key: 'booking.slotSnippets' })
  })

  it('keeps the waitlist and reschedule quotas private and allows bookings unrelated to an optional feature', async () => {
    const f = createFixtures(db)
    const host = await f.host()
    const ctx = { db, now, smtpConfigured: true }
    const address = { handle: host.handle, slug: base.slug }
    const id = await f.eventType(host.organizationId, host.userId, base)
    await db
      .updateTable('event_types')
      .set({ waitlist_enabled: true })
      .where('id', '=', id)
      .execute()
    await assign(host.organizationId, { 'waitlist.livePerEvent': 0 })
    await expect(
      joinWaitlist(
        {
          ...ctx,
          secret: 'synthetic-waitlist-test-secret',
          publicUrl: 'https://example.test',
          trustedIp: '192.0.2.1',
        },
        {
          ...address,
          ...invitee,
          consent: true,
          preferredWindow: {
            start: start.toString(),
            end: start.add({ hours: 24 }).toString(),
            timeZone: 'UTC',
          },
        },
      ),
    ).rejects.toMatchObject({ code: 'waitlist_full' })
    await assign(host.organizationId, {
      'booking.waitlist': false,
      'booking.inviteeReschedules': 0,
    })
    expect(await getPublicEventType(ctx, address)).not.toHaveProperty('waitlist')
    await f.schedule(host.userId)
    const created = await createPublicBooking(ctx, { ...address, start, invitee })
    await expect(
      rescheduleManagedBooking(ctx, created.manageToken as string, {
        start: start.add({ hours: 1 }),
      }),
    ).rejects.toMatchObject({ code: 'booking_reschedule_limit' })
  })

  it('rechecks a live poll at finalization without leaking plan details to a non-manager', async () => {
    const fixture = await createFinalizeFixture(db)
    const input = await fixture.input([await fixture.addVoter()])
    await assign(fixture.organizationId, { 'booking.polls': false })
    await expect(finalizeMeetingPoll(fixture.memberCtx, input)).rejects.toMatchObject({
      code: 'team_management_access_denied',
    })
    await expect(finalizeMeetingPoll(fixture.ctx, input)).rejects.toMatchObject({
      key: 'booking.polls',
    })
    await assign(fixture.organizationId)
    const result = await finalizeMeetingPoll(fixture.ctx, input)
    await assign(fixture.organizationId, { 'booking.polls': false })
    await expect(finalizeMeetingPoll(fixture.ctx, input)).resolves.toMatchObject({
      replayed: true,
      booking: { id: result.booking.id },
    })
  })
})
