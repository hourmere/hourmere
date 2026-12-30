// Initialize schema extensions before service fixtures construct shared Zod schemas.
import '@hono/zod-openapi'
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto'
import { createServer as createHttpServer, type Server } from 'node:http'
import { createServer as createTcpServer } from 'node:net'
import { fileURLToPath } from 'node:url'
import { test as base, expect, type FrameLocator, type Locator, type Page } from '@playwright/test'
import { sql } from 'kysely'
import type { RunningServer } from '../../apps/server/src/server.ts'
import { createAuth, createAuthPool } from '../../packages/auth/src/index.ts'
import { writeBookingCalendar } from '../../packages/calendars/src/booking-events.ts'
import { writeBookingConference } from '../../packages/calendars/src/conferences.ts'
import { encryptCredential } from '../../packages/calendars/src/credentials.ts'
import { GOOGLE_CALENDAR_SYNC_SCOPES } from '../../packages/calendars/src/google.ts'
import { tokenAad } from '../../packages/calendars/src/index.ts'
import { fakeGoogle, TEST_CALENDAR_KEY } from '../../packages/calendars/src/testing.ts'
import type { EntitlementPlan } from '../../packages/core/src/entitlements.ts'
import { localeCodes } from '../../packages/core/src/language.ts'
import { createDb, createPool } from '../../packages/db/src/index.ts'
import { createTestDatabase } from '../../packages/db/src/testing.ts'
import { icsHasLocation, textHasUrl } from '../../packages/mail/src/booking-link-testing.ts'
import type { MailMessage } from '../../packages/mail/src/index.ts'
import { fakeSmtpServer } from '../../packages/mail/src/smtp-testing.ts'
import {
  dispatchConferenceNotifications,
  sendBookingNotification,
} from '../../packages/notifications/src/index.ts'
import { deliverMeetingPollEmail } from '../../packages/notifications/src/meeting-polls.ts'
import { deliverWaitlistEmail } from '../../packages/notifications/src/waitlist.ts'
import type { LocationOption } from '../../packages/scheduling/src/location-options.ts'
import { createOneTimeBookingLink } from '../../packages/scheduling/src/one-time-links.ts'
import {
  createRoutingForm,
  publishRoutingForm,
  updateRoutingForm,
} from '../../packages/scheduling/src/routing-form-service.ts'
import { validateSuccessRedirect } from '../../packages/scheduling/src/success-redirect.ts'
import { createFixtures, testContext } from '../../packages/scheduling/src/testing.ts'
import { scanWaitlists } from '../../packages/scheduling/src/waitlist-discovery.ts'
import { seedAnalyticsHistory } from './analytics-data.ts'
import { createAuditAssets } from './audit-assets.ts'
import {
  AUDIT_BOOKING_END,
  AUDIT_BOOKING_START,
  AUDIT_DESCRIPTION,
  AUDIT_HOST_NOTE,
  AUDIT_HOST_TIME_ZONE,
  AUDIT_NOW,
  AUDIT_OVERNIGHT_BOOKING_END,
  AUDIT_OVERNIGHT_BOOKING_START,
  AUDIT_TEAM_NAME,
  AUDIT_TITLE,
  type AuditFixtureState,
  auditText,
} from './audit-data.ts'
import { bookingEdge, seedBookingDomain } from './custom-domain-fixture.ts'
import { startFixtureServer } from './fixture-server.ts'
import { hostSeriesFixture } from './host-series-fixture.ts'
import { listenOwned, type OwnedListener } from './listeners.ts'
import { type PollAuditState, seedPollAuditData } from './meeting-poll-audit-data.ts'
import { type ScreenshotFixtureState, seedScreenshotData } from './screenshot-data.ts'
import { stripeFixture } from './stripe-fixture.ts'
import { teamBookingBulkFixture } from './team-booking-bulk-fixtures.ts'
import { seedWebhookDeliveryHistory } from './webhook-delivery-fixtures.ts'

export interface FixtureApp {
  url: string
  parentUrl: string
  personalPath: string
  teamDirectory: {
    privateValues: readonly string[]
    rename: (slug: string) => Promise<void>
    reusePreviousSlug: () => Promise<void>
    expirePreviousSlugReservation: () => Promise<void>
    enforceSso: () => Promise<void>
  } | null
  stripe?: ReturnType<typeof stripeFixture>
  setEmbedSnippet: (snippet: string, contentSecurityPolicy?: string) => void
  removeEmbedParent: () => Promise<void>
  configureMixedDirection: (content: {
    title: string
    description: string
    hostName: string
    question: { id: string; label: string; options: readonly string[] }
    notesQuestion: { id: string; label: string }
    locations: readonly LocationOption[]
  }) => Promise<string>
  configureGroupSeats: () => Promise<void>
  configureDurations: () => Promise<void>
  configureRecurrence: () => Promise<void>
  hostSeries: ReturnType<typeof hostSeriesFixture>
  seedCalendarReplies: () => Promise<{ bookingId: string; repliedAt: string }>
  configureSuccessRedirect: (allowEmbedParent: boolean) => Promise<void>
  configureWaitlist: (kind: 'personal' | 'team', enabled?: boolean) => Promise<string>
  waitlistIds: () => Promise<{ eventId: string; bookingId: string }>
  deliverWaitlistNotifications: () => Promise<void>
  openWaitlistMailLink: (page: Page, kind: 'booking' | 'remove') => Promise<void>
  waitlistContacts: () => Promise<{ status: string; cleared: boolean }[]>
  openWaitlistVerification: (page: Page) => Promise<void>
  waitlistState: () => Promise<{ states: string[]; acceptedEmails: number; messages: number }>
  auditState: () => Promise<AuditFixtureState>
  auditPollState: (state: PollAuditState) => ReturnType<typeof seedPollAuditData>
  seedWebhookHistory: (
    fixture: AuditFixtureState,
    space?: 'team',
  ) => ReturnType<typeof seedWebhookDeliveryHistory>
  meetingPollVerificationLink: (email: string) => Promise<URL>
  screenshotState: () => Promise<ScreenshotFixtureState>
  auditSignIn: (signedIn: boolean, locale?: string, space?: 'team') => Promise<void>
  auditOAuthQuery: () => Promise<string>
  teamPath: string
  collectivePath: string
  meetPath: string
  loseMirrorResponse: () => void
  multiMeetState: () => Promise<{
    organizerName: string
    mirrors: string[]
    ordinarySafe: boolean
    requests: number
    pinnedInvitation: boolean
    copies: number
  }>

  advanceMeet: (state: 'pending' | 'success' | 'failure' | 'lost') => Promise<void>
  meetState: () => Promise<{
    imports: number
    privateImports: boolean
    conferencePatches: number
    conferenceSafe: boolean
    deletes: number
    rows: number
    requests: number
    cancellations: number
    failures: number
    linkedRequests: boolean
    rootUidPreserved: boolean
    hostBookingPath: string
  }>
  roundRobinPath: string
  roundRobinState: (slug?: string) => Promise<{ sequence: string; assignedNames: string[] }>
  hostCounts: () => Promise<number[]>
  rows: () => Promise<{ source: string; status: string }[]>
  seedAnalyticsHistory: () => Promise<void>
  setTeamPlan: (plan: EntitlementPlan | null) => Promise<void>
  authorizeHost: (teamRole?: 'owner' | 'member') => Promise<void>
  authorizeTeamSession: (
    actor?: 'owner' | 'member' | 'other-team',
  ) => Promise<{ teamId: string; personalId: string; expire: () => Promise<void> }>
  teamBookingBulk: ReturnType<typeof teamBookingBulkFixture>
  restartWithDefaultSso: () => Promise<void>
  eventTypeTitles: () => Promise<string[]>
  bookingState: () => Promise<{
    total: number
    roots: number
    successors: number
    bookerLocales: (string | null)[]
    fingerprints: number
    originalFingerprintPreserved: boolean
  }>
  createReadApiKey: () => Promise<string>
}
export interface FixtureOptions {
  uiAudit: boolean
  pseudoAudit: boolean
  notificationEditor: boolean
  slotSnippets: boolean
  waitlistSmtp: boolean
}

export const TEAM_DIRECTORY_SLUG = `Public${'Directory'.repeat(6)}`
export const EMPTY_TEAM_DIRECTORY_SLUG = 'EmptyDirectory'
export const DISABLED_TEAM_DIRECTORY_SLUG = 'DisabledDirectory'

export const test = base.extend<{
  app: FixtureApp
  attribution:
    | {
        deployment: 'cloud' | 'self-hosted'
        personal: EntitlementPlan | null
        team: EntitlementPlan
      }
    | undefined
  suppressFailureDom: undefined
  automaticMeet: boolean
  multiHostMeet: boolean
  uiAudit: boolean
  pseudoAudit: boolean
  notificationEditor: boolean
  slotSnippets: boolean
  ssoOptOut: boolean
  waitlistSmtp: boolean
  paidStripe: boolean
  teamPublicHome: boolean
  recurringBookingsEnabled: boolean
  calendarRepliesEnabled: boolean
  customBookingDomain: boolean
  cloudEmbeds: boolean
  teamBookingBulkEnabled: boolean
  teamBookingBulkSmtp: OwnedListener | undefined
}>({
  attribution: [undefined, { option: true }],
  automaticMeet: [false, { option: true }],
  multiHostMeet: [false, { option: true }],
  uiAudit: [false, { option: true }],
  pseudoAudit: [false, { option: true }],
  notificationEditor: [false, { option: true }],
  slotSnippets: [false, { option: true }],
  ssoOptOut: [false, { option: true }],
  waitlistSmtp: [false, { option: true }],
  paidStripe: [false, { option: true }],
  teamPublicHome: [false, { option: true }],
  recurringBookingsEnabled: [false, { option: true }],
  calendarRepliesEnabled: [false, { option: true }],
  customBookingDomain: [false, { option: true }],
  cloudEmbeds: [false, { option: true }],
  teamBookingBulkEnabled: [false, { option: true }],
  teamBookingBulkSmtp: async ({ teamBookingBulkEnabled }, use) => {
    const smtp = teamBookingBulkEnabled ? await listenOwned(fakeSmtpServer().server) : undefined
    try {
      await use(smtp)
    } finally {
      await smtp?.close()
    }
  },
  suppressFailureDom: [
    async ({ context }, use, testInfo) => {
      // Depending on context runs this teardown before its artifact finalization.
      void context
      try {
        await use(undefined)
      } finally {
        // Pinned Playwright attaches locator snapshots before its fallback-capture switch.
        // Keep the assertion, message and stack; discard only its private DOM diagnostic.
        for (const error of testInfo.errors) Reflect.deleteProperty(error, 'errorContext')
      }
    },
    { auto: true },
  ],
  app: async (
    {
      context,
      attribution,
      automaticMeet,
      multiHostMeet,
      uiAudit,
      pseudoAudit,
      notificationEditor,
      slotSnippets,
      ssoOptOut,
      waitlistSmtp,
      paidStripe,
      teamPublicHome,
      recurringBookingsEnabled,
      calendarRepliesEnabled,
      customBookingDomain,
      cloudEmbeds,
      teamBookingBulkSmtp,
    },
    use,
  ) => {
    const bootstrap = process.env.HOURMERE_E2E_BOOTSTRAP_URL
    if (!bootstrap)
      throw new Error(
        'Set HOURMERE_E2E_BOOTSTRAP_URL for helper-owned throwaway databases; no DATABASE_URL fallback is used',
      )
    const owned = await createTestDatabase(bootstrap)
    let app: RunningServer | undefined, parent: Server | undefined
    let authPool: ReturnType<typeof createAuthPool> | undefined
    let appListener: OwnedListener | undefined, parentListener: OwnedListener | undefined
    try {
      appListener = await listenOwned(createTcpServer({ allowHalfOpen: true }))
      const url = appListener.url,
        db = createDb(owned.pool),
        f = createFixtures(db),
        host = await f.host({ handle: 'fixture-host', name: 'Fixture Host', timeZone: 'UTC' })
      await f.schedule(host.userId, { timeZone: 'UTC' })
      const edge = customBookingDomain ? bookingEdge(url) : undefined
      if (edge) await seedBookingDomain(db, host.organizationId)
      const stripe = paidStripe ? stripeFixture(url, db) : undefined
      const provider = fakeGoogle(),
        sent: MailMessage[] = []
      let meetResponse: 'pending' | 'success' | 'failure' | 'lost' = 'pending'
      const join = 'https://meet.google.com/abc-defg-hij'
      const conferenceRequests = new Map<string, { requestId: string; polls: number }>()
      let loseMirror = false
      provider.controls.eventHook = async (target, init) => {
        const values = provider.controls.storedEvents,
          calendar = decodeURIComponent(target.pathname.split('/')[4] as string)
        const describeConferenceEvent = (value: Record<string, unknown>, poll = false) => {
          const request = conferenceRequests.get(String(value.id))
          if (!request) return value
          if (poll) request.polls++
          const status = request.polls > 0 && meetResponse !== 'lost' ? meetResponse : 'pending'
          return {
            ...value,
            conferenceData: {
              createRequest: { requestId: request.requestId, status: { statusCode: status } },
              ...(status === 'success'
                ? {
                    conferenceSolution: { key: { type: 'hangoutsMeet' } },
                    entryPoints: [{ entryPointType: 'video', uri: join }],
                  }
                : {}),
            },
          }
        }
        if (init.method === 'POST') {
          const input = JSON.parse(String(init.body)),
            value = {
              ...input,
              id: multiHostMeet ? `fixture-${calendar}` : 'fixture-meet-event',
              etag: '"v1"',
              fixtureCalendar: calendar,
              // Reproduce Google: an import createRequest is accepted but stays
              // pending forever. Only a later conference PATCH starts progress.
              ...(input.conferenceData
                ? {
                    conferenceData: {
                      createRequest: {
                        ...input.conferenceData.createRequest,
                        status: { statusCode: 'pending' },
                      },
                    },
                  }
                : {}),
            }
          values.set(value.id, value)
          const ordinaryCopy = input.location === join
          if ((!ordinaryCopy && meetResponse === 'lost') || (ordinaryCopy && loseMirror))
            throw new TypeError('Synthetic lost provider response')
          return Response.json(value)
        }
        const id = target.pathname.split('/').at(-1) as string
        if (init.method === 'PATCH') {
          const previous = values.get(id)
          if (!previous) return Response.json({}, { status: 404 })
          if (new Headers(init.headers).get('if-match') !== previous.etag)
            return Response.json({}, { status: 412 })
          const input = JSON.parse(String(init.body))
          if (input.conferenceData) {
            const requestId = input.conferenceData.createRequest.requestId
            const previousRequest = conferenceRequests.get(id)
            if (!previousRequest || previousRequest.requestId !== requestId)
              conferenceRequests.set(id, { requestId, polls: 0 })
          }
          const value = describeConferenceEvent({
            ...previous,
            ...input,
            id,
            etag: `"v${provider.calls.filter((call) => call.init.method === 'PATCH').length + 1}"`,
          })
          values.set(id, value)
          return Response.json(value)
        }
        if (target.searchParams.has('iCalUID'))
          return Response.json({
            items: [...values.values()]
              .filter(
                (v) =>
                  v.iCalUID === target.searchParams.get('iCalUID') &&
                  v.fixtureCalendar === calendar,
              )
              .map((value) => describeConferenceEvent(value, true)),
          })
        const value = values.get(id)
        return value
          ? Response.json(describeConferenceEvent(value, true))
          : Response.json({}, { status: 404 })
      }
      if (automaticMeet) {
        const account = 'fixture-google-account'
        const connection = await db
          .insertInto('calendar_connections')
          .values({
            user_id: host.userId,
            provider: 'google',
            external_account_id: account,
            credentials: encryptCredential(
              Buffer.from(TEST_CALENDAR_KEY, 'base64'),
              tokenAad(host.userId, account),
              JSON.stringify({
                accessToken: 'synthetic-access',
                refreshToken: 'synthetic-refresh',
                expiresAt: Date.now() + 86_400_000,
              }),
            ),
            scopes: [...GOOGLE_CALENDAR_SYNC_SCOPES],
          })
          .returning('id')
          .executeTakeFirstOrThrow()
        const calendar = await db
          .insertInto('calendars')
          .values({
            connection_id: connection.id,
            external_id: 'fixture-meet-calendar',
            name: 'Synthetic Meet calendar',
            access_role: 'owner',
            supports_google_meet: true,
            check_conflicts: false,
          })
          .returning('id')
          .executeTakeFirstOrThrow()
        await db
          .updateTable('profiles')
          .set({ destination_calendar_id: calendar.id })
          .where('user_id', '=', host.userId)
          .execute()
        await f.eventType(host.organizationId, host.userId, {
          title: 'Fixture Meet call',
          slug: 'meet',
          location: { kind: 'google_meet', autoCreate: true },
          minimumNoticeMinutes: 30,
        })
      }
      const personalEvent = await f.eventType(host.organizationId, host.userId, {
        title: 'Fixture call',
        slug: 'call',
        allowGuests: false,
        minimumNoticeMinutes: 30,
        ...(stripe && { location: { kind: 'link', url: 'https://video.example.test/fixture' } }),
      })
      if (stripe)
        await db
          .updateTable('event_types')
          .set({
            payment: { currency: 'usd', prices: [{ durationMinutes: 30, amountMinor: 4242 }] },
          })
          .where('id', '=', personalEvent)
          .execute()
      const team = await f.organization('FixtureTeam')
      if (cloudEmbeds || attribution)
        await db
          .insertInto('organization_entitlements')
          .values([
            {
              organization_id: host.organizationId,
              plan: attribution ? attribution.personal : 'free',
            },
            { organization_id: team, plan: attribution?.team ?? 'team' },
          ])
          .execute()
      await f.member(host.userId, team, 'owner')
      if (attribution) {
        // A team-owned event can also be listed under the host's personal handle.
        await f.eventType(team, host.userId, { title: 'Shared call', slug: 'shared' })
      }
      await f.eventType(team, null, {
        title: 'Team fixture call',
        slug: 'call',
        allowGuests: false,
        minimumNoticeMinutes: 30,
        hosts: [{ userId: host.userId }],
      })
      const secondHost = await f.host({
        handle: null,
        name: 'Second Required Host',
        timeZone: 'UTC',
      })
      await f.schedule(secondHost.userId, { timeZone: 'UTC' })
      // Free and Pro allow just the owner. Extra hosts would block the attribution page itself.
      const singleSeat = attribution?.deployment === 'cloud' && attribution.team !== 'team'
      if (!singleSeat) await f.member(secondHost.userId, team)
      const thirdHost =
        multiHostMeet && !singleSeat
          ? await f.host({ handle: null, name: 'Third Unconnected Host', timeZone: 'UTC' })
          : undefined
      if (thirdHost) {
        await f.schedule(thirdHost.userId, { timeZone: 'UTC' })
        await f.member(thirdHost.userId, team)
      }
      if (multiHostMeet) {
        await db
          .insertInto('profiles')
          .values({ user_id: secondHost.userId, handle: 'fixture-second', time_zone: 'UTC' })
          .execute()
        if (!automaticMeet) throw Error('Multi-host fixture requires Meet')
        const account = 'fixture-second-google',
          connection = await db
            .insertInto('calendar_connections')
            .values({
              user_id: secondHost.userId,
              provider: 'google',
              external_account_id: account,
              credentials: encryptCredential(
                Buffer.from(TEST_CALENDAR_KEY, 'base64'),
                tokenAad(secondHost.userId, account),
                JSON.stringify({
                  accessToken: 'synthetic-second',
                  refreshToken: 'synthetic-refresh',
                  expiresAt: Date.now() + 86400000,
                }),
              ),
              scopes: [...GOOGLE_CALENDAR_SYNC_SCOPES],
            })
            .returning('id')
            .executeTakeFirstOrThrow()
        const calendar = await db
          .insertInto('calendars')
          .values({
            connection_id: connection.id,
            external_id: 'fixture-second-calendar',
            name: 'Second synthetic',
            access_role: 'owner',
            supports_google_meet: true,
            check_conflicts: false,
          })
          .returning('id')
          .executeTakeFirstOrThrow()
        await db
          .updateTable('profiles')
          .set({ destination_calendar_id: calendar.id })
          .where('user_id', '=', secondHost.userId)
          .execute()
      }
      let roundId: string | undefined
      if (!singleSeat) {
        const collectiveId = await f.eventType(team, null, {
          title: 'Collective fixture call',
          slug: 'collective',
          ...(multiHostMeet ? { location: { kind: 'google_meet', autoCreate: true } } : {}),
          minimumNoticeMinutes: 30,
          hosts: [
            { userId: host.userId },
            { userId: secondHost.userId },
            ...(thirdHost ? [{ userId: thirdHost.userId }] : []),
          ],
        })
        await db
          .updateTable('event_types')
          .set({
            scheduling_type: 'collective',
            ...(multiHostMeet ? { conference_organizer_user_id: secondHost.userId } : {}),
          })
          .where('id', '=', collectiveId)
          .execute()
        roundId = await f.eventType(team, null, {
          title: 'Round-robin fixture call',
          ...(multiHostMeet ? { location: { kind: 'google_meet', autoCreate: true } } : {}),
          slug: 'round',
          minimumNoticeMinutes: 30,
          hosts: [{ userId: host.userId }, { userId: secondHost.userId }],
        })
        await db
          .updateTable('event_types')
          .set({ scheduling_type: 'round_robin' })
          .where('id', '=', roundId)
          .execute()
        await db
          .insertInto('round_robin_state')
          .values({ event_type_id: roundId, enabled: true })
          .execute()
      }
      const directoryIds: string[] = []
      let teamDirectory: FixtureApp['teamDirectory'] = null
      if (teamPublicHome) {
        const directory = await f.organization(TEAM_DIRECTORY_SLUG)
        const emptyDirectory = await f.organization(EMPTY_TEAM_DIRECTORY_SLUG)
        const disabledDirectory = await f.organization(DISABLED_TEAM_DIRECTORY_SLUG)
        directoryIds.push(directory, emptyDirectory)
        await db
          .updateTable('auth.organization')
          .set({ name: AUDIT_TEAM_NAME })
          .where('id', '=', directory)
          .execute()
        await f.member(host.userId, directory, 'owner')
        const publicEvent = await f.eventType(directory, null, {
          slug: 'public-event',
          title: AUDIT_TITLE,
          description: AUDIT_DESCRIPTION,
          hosts: [{ userId: host.userId }],
        })
        const roundRobin = await f.eventType(directory, null, {
          slug: 'public-round-robin',
          title: 'Public round-robin fixture event',
          hosts: [{ userId: host.userId }],
        })
        await db
          .updateTable('event_types')
          .set({ position: 1, scheduling_type: 'round_robin' })
          .where('id', '=', roundRobin)
          .execute()
        await db
          .insertInto('round_robin_state')
          .values({ event_type_id: roundRobin, enabled: true })
          .execute()
        const hiddenEvent = (slug: string, title: string) =>
          f.eventType(directory, null, { slug, title, hosts: [{ userId: host.userId }] })
        const [unlisted, linkEvent, routeTarget] = await Promise.all([
          hiddenEvent('unlisted-event', 'Unlisted fixture event'),
          hiddenEvent('one-time-event', 'One-time fixture event'),
          hiddenEvent('route-target', 'Hidden routing fixture event'),
        ])
        await db
          .updateTable('event_types')
          .set({ is_hidden: true })
          .where('id', 'in', [unlisted, linkEvent, routeTarget])
          .execute()
        const inactive = await f.eventType(directory, null, {
          slug: 'inactive-event',
          title: 'Inactive fixture event',
          isActive: false,
          hosts: [{ userId: host.userId }],
        })
        const deleted = await f.eventType(directory, null, {
          slug: 'deleted-event',
          title: 'Deleted fixture event',
          deletedAt: new Date().toISOString(),
          hosts: [{ userId: host.userId }],
        })
        const user = await db
          .selectFrom('auth.user')
          .select(['id', 'name', 'email'])
          .where('id', '=', host.userId)
          .executeTakeFirstOrThrow()
        const membership = await db
          .selectFrom('auth.member')
          .select('id')
          .where('organizationId', '=', directory)
          .where('userId', '=', user.id)
          .executeTakeFirstOrThrow()
        const ctx = testContext(db, {
          kind: 'session',
          sessionId: randomUUID(),
          organization: {
            id: directory,
            name: AUDIT_TEAM_NAME,
            slug: TEAM_DIRECTORY_SLUG,
            personal: false,
          },
          user,
        })
        const prefillEmail = 'team-one-time-prefill@hourmere.invalid'
        const oneTime = await createOneTimeBookingLink(ctx, {
          eventTypeId: linkEvent,
          prefill: { email: prefillEmail },
        })
        const form = await createRoutingForm(ctx, {
          slug: 'private-target-form',
          title: 'Routing fixture form',
          fallback: { kind: 'event', eventTypeId: routeTarget, mappings: [] },
        })
        const publication = await publishRoutingForm(ctx, form.id, { expectedRevision: 1 })
        await updateRoutingForm(ctx, form.id, {
          expectedRevision: publication.form.draftRevision,
          enabled: true,
        })
        teamDirectory = {
          privateValues: [
            directory,
            user.id,
            user.email,
            membership.id,
            publicEvent,
            roundRobin,
            unlisted,
            linkEvent,
            routeTarget,
            inactive,
            deleted,
            oneTime.id,
            oneTime.token,
            prefillEmail,
            form.id,
            publication.version.id,
          ],
          rename: async (slug) => {
            await db
              .updateTable('auth.organization')
              .set({ slug })
              .where('id', '=', directory)
              .execute()
          },
          reusePreviousSlug: async () => {
            await db
              .updateTable('auth.organization')
              .set({ slug: TEAM_DIRECTORY_SLUG.toLowerCase() })
              .where('id', '=', disabledDirectory)
              .execute()
          },
          expirePreviousSlugReservation: async () => {
            await db
              .updateTable('team_slug_reservations')
              .set({ expires_at: sql<Date>`clock_timestamp() - interval '1 second'` })
              .where('slug', '=', TEAM_DIRECTORY_SLUG.toLowerCase())
              .where('organization_id', '=', directory)
              .returning('slug')
              .executeTakeFirstOrThrow()
          },
          enforceSso: async () => {
            await db
              .insertInto('sso_policies')
              .values({ organization_id: directory, require_sso: true })
              .execute()
          },
        }
        await f.member(host.userId, disabledDirectory, 'owner')
        await f.eventType(disabledDirectory, null, {
          slug: 'direct-event',
          title: 'Direct fixture event',
          hosts: [{ userId: host.userId }],
        })
      }
      let embedSnippet = ''
      let embedContentSecurityPolicy: string | undefined
      parent = createHttpServer((request, response) => {
        if (request.url === '/generated-embed') {
          response.setHeader('Content-Type', 'text/html; charset=utf-8')
          response.setHeader('Cache-Control', 'no-store')
          if (embedContentSecurityPolicy)
            response.setHeader('Content-Security-Policy', embedContentSecurityPolicy)
          response.end(
            `<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Generated embed acceptance</title><body>${embedSnippet}</body></html>`,
          )
          return
        }
        if (
          uiAudit &&
          process.env.CI &&
          new URL(request.url ?? '/', 'http://localhost').pathname === '/axe-canary'
        ) {
          response.setHeader('Content-Type', 'text/html; charset=utf-8')
          response.end(
            '<!doctype html><html lang="en"><head><title>Axe pipeline canary</title></head><body><main><h1>Axe pipeline canary</h1><button class="axe-canary-button"></button><img class="axe-canary-image" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=="></main></body></html>',
          )
          return
        }
        const parentRequest = new URL(request.url ?? '/', 'http://localhost')
        const requestedLanguage = parentRequest.searchParams.get('language')
        const language = localeCodes.find((code) => code === requestedLanguage)
        const languageAttribute = language ? ` data-hourmere-language="${language}"` : ''
        response.setHeader('Cache-Control', 'no-store')
        if (request.url === '/parent.js') {
          response.setHeader('Content-Type', 'application/javascript')
          response.end(
            `window.fixtureMessages=[];window.addEventListener('message',e=>{if(e.origin===${JSON.stringify(url)})window.fixtureMessages.push(e.data)});`,
          )
          return
        }
        const bookingPath =
          parentRequest.pathname === '/collective'
            ? '/team/FixtureTeam/collective'
            : parentRequest.pathname === '/round'
              ? '/team/FixtureTeam/round'
              : '/fixture-host/call'
        response.setHeader('Content-Type', 'text/html; charset=utf-8')
        response.end(
          `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><title>Fixture website</title><button type="button" data-hourmere-popup${languageAttribute} data-hourmere-url="${url}${bookingPath}">Book a meeting</button><div data-hourmere-inline${languageAttribute} data-hourmere-url="${url}${bookingPath}"></div><script src="/parent.js" defer></script><script src="${url}/hourmere-embed.js" defer></script>`,
        )
      })
      parentListener = await listenOwned(parent)
      const parentUrl = parentListener.url
      // Admit the fixture parent for attribution tests only. Origin-management tests start empty.
      if (attribution?.deployment === 'cloud') {
        await db
          .insertInto('organization_embed_origins')
          .values([
            { organization_id: team, origins: [parentUrl] },
            ...(attribution.personal
              ? [{ organization_id: host.organizationId, origins: [parentUrl] }]
              : []),
          ])
          .execute()
      }
      const authSecret = randomBytes(32).toString('base64')
      const fixtureAuth = () => {
        const signup = { mode: 'closed', allowedDomains: [] } as const
        authPool ??= createAuthPool(owned.url, signup)
        return createAuth({
          pool: authPool,
          db,
          baseURL: url,
          secret: authSecret,
          signup,
          mailer: {
            send: async () => {
              throw new Error('No mail delivery in browser fixtures')
            },
          },
        })
      }
      const cloud = cloudEmbeds || attribution?.deployment === 'cloud'
      const serverEnvironment = {
        DATABASE_URL: owned.url,
        BETTER_AUTH_SECRET: authSecret,
        SIGNUP: cloud ? 'open' : 'closed',
        HOURMERE_ROLE: teamBookingBulkSmtp ? 'all' : 'web',
        ...stripe?.env,
        ...(edge && {
          CUSTOM_DOMAINS_ENABLED: 'true',
          CUSTOM_DOMAINS_TARGET: 'domains.operator.org',
          TRUSTED_PROXIES: '127.0.0.1',
        }),
        // SMTP availability enables waitlist admission. This web-only fixture never
        // runs delivery workers; explicit waitlist delivery uses the in-memory sink.
        ...(waitlistSmtp && {
          SMTP_URL: 'smtp://127.0.0.1:1',
          MAIL_FROM: 'Hourmere Fixture <fixture@hourmere.invalid>',
        }),
        ...(calendarRepliesEnabled && {
          CALENDAR_REPLIES_ENABLED: 'true',
          CALENDAR_REPLY_DOMAIN: 'replies.example.test',
          CALENDAR_REPLY_INGRESS_SECRET: randomBytes(32).toString('hex'),
          CALENDAR_REPLY_TRUSTED_AUTHSERV_ID: 'mx.example.test',
          SMTP_URL: 'smtp://127.0.0.1:1',
          MAIL_FROM: 'Hourmere Fixture <fixture@hourmere.invalid>',
        }),
        ...(teamBookingBulkSmtp && {
          TEAM_BOOKING_BULK_CANCELLATION_ENABLED: 'true',
          SMTP_URL: `smtp://127.0.0.1:${teamBookingBulkSmtp.port}`,
          MAIL_FROM: 'Hourmere Fixture <fixture@hourmere.invalid>',
        }),
        ...(cloud && {
          HOURMERE_DEPLOYMENT: 'cloud',
          CLOUD_DEFAULT_PLAN: 'free',
          FOLLOW_UP_HOST_NOTES_ENABLED: 'false',
        }),
        EMBED_ALLOWED_ORIGINS: cloudEmbeds ? `${parentUrl},${url}` : parentUrl,
        ...(attribution && {
          HOURMERE_DEPLOYMENT: attribution.deployment,
          PRIVACY_POLICY_URL: 'https://operator.example.test/privacy',
          TERMS_URL: 'https://operator.example.test/terms',
        }),
        ...(uiAudit && { MCP_OAUTH_ENABLED: 'true' }),
        ...(notificationEditor && { FOLLOW_UP_HOST_NOTES_ENABLED: 'true' }),
        ...(slotSnippets && { SLOT_SNIPPETS_ENABLED: 'true' }),
        ...(teamPublicHome && { TEAM_PUBLIC_HOME_ORGANIZATION_IDS: directoryIds.join(',') }),
        ...(automaticMeet && {
          GOOGLE_MEET_ENABLED: 'true',
          GOOGLE_CALENDAR_CLIENT_ID: 'synthetic-client',
          GOOGLE_CALENDAR_CLIENT_SECRET: 'synthetic-secret',
          CALENDAR_ENCRYPTION_KEY: TEST_CALENDAR_KEY,
        }),
        WEB_DIST:
          process.env.HOURMERE_E2E_WEB_DIST ??
          fileURLToPath(new URL('../../apps/web/dist', import.meta.url)),
      }
      const startApp = (listener: OwnedListener, optOut: boolean) =>
        startFixtureServer(
          edge ? { ...listener, url: edge.main } : listener,
          {
            ...serverEnvironment,
            ...(optOut && { SSO_OIDC_ENABLED: 'false', SSO_SAML_ENABLED: 'false' }),
          },
          undefined,
          {
            ...(recurringBookingsEnabled && { recurringBookingsEnabled }),
            ...(stripe && { stripeTransport: stripe.transport }),
            // Repeated page mounts share one loopback bucket across all apps in a worker.
            ...(uiAudit && { organizationListRateLimitMaxForTests: 20_000 }),
          },
        )
      app = await startApp(appListener, ssoOptOut)
      let externalRequests = 0
      let authorization: string | undefined
      const auditAssets =
        uiAudit && ['layout', 'a11y', 'pseudo-layout'].includes(process.env.HOURMERE_UI_SUITE ?? '')
          ? createAuditAssets(url)
          : undefined
      await context.route('**/*', async (route) => {
        const requestUrl = new URL(route.request().url())
        if (edge && (await edge.serve(route, requestUrl))) return
        if (auditAssets && (await auditAssets(route, requestUrl))) return
        const origin = requestUrl.origin
        if (origin === url || origin === parentUrl)
          await route.continue({
            ...(authorization &&
              origin === url &&
              requestUrl.pathname.startsWith('/api/v1/') &&
              !requestUrl.pathname.startsWith('/api/v1/public/') &&
              !requestUrl.pathname.startsWith('/api/v1/bookings/manage') && {
                headers: { ...route.request().headers(), authorization },
              }),
          })
        else {
          externalRequests++
          await route.abort('blockedbyclient')
        }
      })
      const firstFingerprints = new Map<string, Buffer>()
      let auditState: AuditFixtureState | undefined
      let screenshotState: ScreenshotFixtureState | undefined
      let auditCookie: string | undefined
      let auditSessionId: string | undefined
      let auditOAuthQuery: string | undefined
      let waitlistEventId: string | undefined
      await use({
        url,
        parentUrl,
        removeEmbedParent: async () => {
          if (!cloudEmbeds || !appListener || !app) throw new Error('Expected Cloud embed fixture')
          await app.close()
          serverEnvironment.EMBED_ALLOWED_ORIGINS = url
          app = await startApp(appListener, ssoOptOut)
        },
        personalPath: '/fixture-host/call',
        hostSeries: hostSeriesFixture(db, f, team, host.userId),
        seedCalendarReplies: async () => {
          const repliedAt = new Date().toISOString()
          const start = Temporal.Instant.from(repliedAt).add({ hours: 24 })
          const bookingId = await f.booking(
            host.organizationId,
            [host.userId],
            start.toString(),
            start.add({ minutes: 30 }).toString(),
            { attendee: null },
          )
          await db.transaction().execute(async (trx) => {
            await trx
              .updateTable('bookings')
              .set({
                calendar_reply_eligible: true,
                calendar_reply_token_digest: randomBytes(32).toString('hex'),
              })
              .where('id', '=', bookingId)
              .execute()
            const attendees = [
              ['Fixture RSVP Booker', 'booker@hourmere.invalid', true, 'ACCEPTED'],
              ['Fixture Guest One', 'first-guest@hourmere.invalid', false, 'DECLINED'],
              ['Fixture Guest Two', 'second-guest@hourmere.invalid', false, 'TENTATIVE'],
              ['Fixture Guest Three', 'third-guest@hourmere.invalid', false, null],
            ] as const
            for (const [name, email, isBooker, partstat] of attendees) {
              const { id } = await trx
                .insertInto('booking_attendees')
                .values({
                  booking_id: bookingId,
                  name,
                  email,
                  time_zone: 'UTC',
                  is_booker: isBooker,
                })
                .returning('id')
                .executeTakeFirstOrThrow()
              if (partstat) {
                await trx
                  .insertInto('booking_attendee_replies')
                  .values({
                    organization_id: host.organizationId,
                    booking_root_id: bookingId,
                    booking_id: bookingId,
                    attendee_id: id,
                    sequence: 0,
                    partstat,
                    dtstamp: repliedAt,
                    received_at: repliedAt,
                  })
                  .execute()
              }
            }
          })
          return { bookingId, repliedAt }
        },
        configureRecurrence: async () => {
          await db
            .updateTable('event_types')
            .set({
              recurrence: { timeZone: 'UTC', allowedPatterns: ['weekly'], maxOccurrences: 4 },
            })
            .where('id', 'in', roundId ? [personalEvent, roundId] : [personalEvent])
            .execute()
        },
        teamBookingBulk: teamBookingBulkFixture(db, f, team, host.userId, secondHost.userId),
        teamDirectory,
        createReadApiKey: async () => {
          const key = await fixtureAuth().api.createApiKey({
            body: {
              userId: secondHost.userId,
              metadata: { scope: 'read', organizationId: secondHost.organizationId },
            },
          })
          return key.key
        },
        ...(stripe && { stripe }),
        configureMixedDirection: async ({
          title,
          description,
          hostName,
          question,
          notesQuestion,
          locations,
        }) => {
          await db
            .updateTable('auth.user')
            .set({ name: hostName })
            .where('id', '=', host.userId)
            .execute()
          const event = await db
            .updateTable('event_types')
            .set({
              title,
              description,
              questions: JSON.stringify([
                { ...question, type: 'select', required: true },
                { ...notesQuestion, type: 'long_text', required: true },
              ]),
              locations: JSON.stringify(locations),
            })
            .where('organization_id', '=', host.organizationId)
            .where('slug', '=', 'call')
            .returning('id')
            .executeTakeFirstOrThrow()
          return event.id
        },
        seedWebhookHistory: (fixture, space) => seedWebhookDeliveryHistory(db, fixture, space),
        auditPollState: async (state) => {
          // Poll backing events must not change the existing host/list audit states.
          const pollHost = await f.host()
          const eventTypeId = await f.eventType(pollHost.organizationId, pollHost.userId, {
            title: AUDIT_TITLE,
          })
          return seedPollAuditData(db, pollHost, eventTypeId, authSecret, state)
        },
        meetingPollVerificationLink: async (email) => {
          const delivery = await db
            .selectFrom('meeting_poll_deliveries as delivery')
            .innerJoin('meeting_poll_voters as voter', 'voter.id', 'delivery.voter_id')
            .select('delivery.id')
            .where('voter.email', '=', email)
            .where('delivery.kind', '=', 'verification')
            .where('delivery.state', '=', 'pending')
            .executeTakeFirstOrThrow()
          await deliverMeetingPollEmail(
            {
              db,
              secret: authSecret,
              meetingPollSecret: authSecret,
              publicUrl: url,
              smtpConfigured: true,
              mailer: { send: async (message) => void sent.push(message) },
            },
            { id: delivery.id },
          )
          const link = sent
            .filter((message) => message.to === email)
            .flatMap((message) => message.text.split('\n'))
            .find((line) => line.startsWith(`${url}/poll/voter#`))
          if (!link) throw new Error('Expected a poll verification link in the fixture mail sink')
          return new URL(link)
        },
        setEmbedSnippet: (snippet, contentSecurityPolicy) => {
          embedSnippet = snippet
          embedContentSecurityPolicy = contentSecurityPolicy
        },
        configureGroupSeats: async () => {
          await db
            .updateTable('event_types')
            .set({ booking_mode: 'group', group_capacity: 2 })
            .where('organization_id', '=', host.organizationId)
            .where('slug', '=', 'call')
            .execute()
        },
        configureDurations: async () => {
          await db
            .updateTable('event_types')
            .set({ allowed_durations_minutes: [15, 30, 60] })
            .where('organization_id', 'in', [host.organizationId, team])
            .where('slug', '=', 'call')
            .execute()
        },
        configureSuccessRedirect: async (allowEmbedParent) => {
          const settings = validateSuccessRedirect({
            url: 'https://continuation.example/thanks?x=%zz&flag&a;b',
            parameters: ['start'],
            allowEmbedParent,
          })
          await db
            .updateTable('event_types')
            .set({ success_redirect: JSON.stringify(settings) })
            .where('organization_id', '=', host.organizationId)
            .where('slug', '=', 'call')
            .execute()
        },
        configureWaitlist: async (kind, enabled = true) => {
          const organizationId = kind === 'team' ? team : host.organizationId
          const event = await db
            .selectFrom('event_types')
            .select('id')
            .where('organization_id', '=', organizationId)
            .where('slug', '=', 'call')
            .executeTakeFirstOrThrow()
          waitlistEventId = event.id
          const schedule = await db
            .selectFrom('schedules')
            .select('id')
            .where('user_id', '=', host.userId)
            .where('is_default', '=', true)
            .executeTakeFirstOrThrow()
          // One real working interval, occupied by an ordinary booking. Every
          // visible range is empty after the normal availability calculation.
          const day = Temporal.Now.plainDateISO('UTC').add({ days: 2 })
          await db
            .updateTable('schedules')
            .set({ weekly_hours: '{}' })
            .where('id', '=', schedule.id)
            .execute()
          await db
            .insertInto('schedule_overrides')
            .values({
              schedule_id: schedule.id,
              date: day.toString(),
              intervals: JSON.stringify([{ start: '09:00', end: '09:30' }]),
            })
            .execute()
          await f.booking(organizationId, [host.userId], `${day}T09:00:00Z`, `${day}T09:30:00Z`, {
            eventTypeId: event.id,
            attendee: null,
          })
          await db
            .updateTable('event_types')
            .set({ waitlist_enabled: enabled })
            .where('id', '=', event.id)
            .execute()
          return day.toString()
        },
        openWaitlistVerification: async (page) => {
          if (!waitlistEventId) throw new Error('Waitlist fixture is not configured')
          const outboxes = await db
            .selectFrom('waitlist_verification_outbox as o')
            .innerJoin('waitlist_entries as e', 'e.id', 'o.entry_id')
            .select('o.id')
            .where('e.event_type_id', '=', waitlistEventId)
            .where('o.state', '=', 'pending')
            .execute()
          for (const outbox of outboxes)
            await deliverWaitlistEmail(
              {
                db,
                secret: authSecret,
                publicUrl: url,
                smtpConfigured: true,
                mailer: {
                  send: async (message) => {
                    sent.push(message)
                  },
                },
              },
              { kind: 'verification', id: outbox.id },
            )
          const line = sent
            .flatMap((message) => message.text.split('\n'))
            .find((value) => value.startsWith(`${url}/booking/waitlist/verify#`))
          if (!line) throw new Error('Verification email was not accepted by the fixture mail sink')
          const link = new URL(line)
          // Pass the private fragment through page memory before the production
          // confirmation script executes. The navigation URL and network stay
          // capability-free, including Playwright's failure call logs.
          await page.addInitScript(
            ({ path, fragment }) => {
              if (location.pathname === path) history.replaceState(null, '', path + fragment)
            },
            { path: '/booking/waitlist/verify', fragment: link.hash },
          )
          await page.goto(`${url}/booking/waitlist/verify`)
        },
        waitlistIds: async () => {
          if (!waitlistEventId) throw new Error('Waitlist fixture is not configured')
          const booking = await db
            .selectFrom('bookings')
            .select('id')
            .where('event_type_id', '=', waitlistEventId)
            .executeTakeFirstOrThrow()
          return { eventId: waitlistEventId, bookingId: booking.id }
        },
        deliverWaitlistNotifications: async () => {
          if (!waitlistEventId) throw new Error('Waitlist fixture is not configured')
          const deps = { db, secret: authSecret, publicUrl: url }
          await scanWaitlists(deps)
          const outboxes = await db
            .selectFrom('waitlist_verification_outbox as o')
            .innerJoin('waitlist_entries as e', 'e.id', 'o.entry_id')
            .select('o.id')
            .where('e.event_type_id', '=', waitlistEventId)
            .execute()
          for (const outbox of outboxes)
            await deliverWaitlistEmail(
              {
                ...deps,
                smtpConfigured: true,
                mailer: {
                  send: async (message) => {
                    sent.push(message)
                  },
                },
              },
              { kind: 'verification', id: outbox.id },
            )
          const candidates = await db
            .selectFrom('waitlist_candidates')
            .select('id')
            .where('event_type_id', '=', waitlistEventId)
            .execute()
          for (const candidate of candidates)
            await deliverWaitlistEmail(
              {
                ...deps,
                smtpConfigured: true,
                mailer: {
                  send: async (message) => {
                    sent.push(message)
                  },
                },
              },
              { kind: 'notification', id: candidate.id },
            )
        },
        openWaitlistMailLink: async (page, kind) => {
          const line = sent
            .flatMap((message) => message.text.split('\n'))
            .find((value) =>
              kind === 'remove'
                ? value.startsWith(`${url}/booking/waitlist/remove#`)
                : value.startsWith(`${url}/fixture-host/call/waitlist/`),
            )
          if (!line) throw new Error('Expected waitlist link missing from fixture mail sink')
          const link = new URL(line)
          if (kind === 'remove') {
            await page.addInitScript(
              ({ path, fragment }) => {
                if (location.pathname === path) history.replaceState(null, '', path + fragment)
              },
              { path: link.pathname, fragment: link.hash },
            )
            await page.goto(url + link.pathname)
          } else {
            try {
              await page.goto(line)
            } catch {
              throw new Error('Could not open the synthetic waitlist booking link')
            }
          }
        },
        waitlistContacts: async () => {
          if (!waitlistEventId) throw new Error('Waitlist fixture is not configured')
          const entries = await db
            .selectFrom('waitlist_entries')
            .select([
              'status',
              'email',
              'name',
              'window_start',
              'window_end',
              'time_zone',
              'locale',
            ])
            .where('event_type_id', '=', waitlistEventId)
            .orderBy('created_at')
            .execute()
          return entries.map((entry) => ({
            status: entry.status,
            cleared:
              entry.email === null &&
              entry.name === null &&
              entry.window_start === null &&
              entry.window_end === null &&
              entry.time_zone === null &&
              entry.locale === null,
          }))
        },
        waitlistState: async () => {
          if (!waitlistEventId) throw new Error('Waitlist fixture is not configured')
          const entries = await db
            .selectFrom('waitlist_entries')
            .select('status')
            .where('event_type_id', '=', waitlistEventId)
            .orderBy('id')
            .execute()
          const outboxes = await db
            .selectFrom('waitlist_verification_outbox as o')
            .innerJoin('waitlist_entries as e', 'e.id', 'o.entry_id')
            .select('o.state')
            .where('e.event_type_id', '=', waitlistEventId)
            .execute()
          return {
            states: entries.map((entry) => entry.status),
            acceptedEmails: outboxes.filter((outbox) => outbox.state === 'accepted').length,
            messages: sent.length,
          }
        },
        screenshotState: async () => {
          if (auditState || automaticMeet)
            throw new Error(
              'Product screenshots require a fresh fixture without audit or Meet data',
            )
          screenshotState ??= await seedScreenshotData(db, f, host)
          return screenshotState
        },
        auditState: async () => {
          if (auditState) return auditState
          const text = auditText(pseudoAudit)
          const location = text.meetingUrl
            ? { kind: 'link', url: text.meetingUrl }
            : { kind: 'in_person', address: 'Synthetic meeting room' }
          // Every public audit state exercises a real scoped logo and theme palette.
          // The registry runs these fixtures in both light and dark modes.
          const auditLogo = Buffer.from(
            'iVBORw0KGgoAAAANSUhEUgAAAGAAAAAgCAYAAADtwH1UAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAiklEQVRoge2VQQEEQQyD1hAKT8NozsngUR4xAE36/XgrT2PwBf+pB5gAEjAbQg3AB9EEcTP9ABIwG0INwAfRBHEz/QASMBtCDcAH0QRxM/0AEjAbQg3AB9EEcTP9ABIwG0INwAfRBHEz/QASMBtCDcAH0QRxM/0AEjAbQg3AB9EEcTP9ABIwG4KZP+/gcYfEh5rLAAAAAElFTkSuQmCC',
            'base64',
          )
          const auditLogoHash = createHash('sha256').update(auditLogo).digest('hex')
          for (const organizationId of [host.organizationId, team]) {
            await db
              .insertInto('organization_brand_logos')
              .values({
                organization_id: organizationId,
                hash: auditLogoHash,
                data: auditLogo,
              })
              .execute()
            await db
              .insertInto('organization_branding')
              .values({
                organization_id: organizationId,
                brand_logo: auditLogoHash,
                brand_primary_color: organizationId === team ? '#006B54' : '#7B2D8D',
              })
              .execute()
          }
          const eventTypeId = await f.eventType(host.organizationId, host.userId, {
            slug: 'layout-audit',
            title: text.title,
            description: text.description,
            minimumNoticeMinutes: 30,
            location,
          })
          // Opt in only for editor measurements; other audit pages keep their
          // existing notification data and operator settings.
          if (notificationEditor)
            await db
              .updateTable('event_types')
              .set({
                notifications: JSON.stringify({
                  reminders: [
                    {
                      id: 'audit-reminder',
                      offsetMinutes: 1440,
                      recipients: { invitee: true, guests: true, host: true },
                    },
                  ],
                  followUps: [
                    {
                      id: 'audit-follow-up',
                      offsetMinutes: 60,
                      recipients: { invitee: true, guests: true, host: true },
                      hostNote: AUDIT_HOST_NOTE,
                    },
                  ],
                }),
              })
              .where('id', '=', eventTypeId)
              .execute()
          await f.eventType(team, null, {
            slug: 'layout-audit',
            title: text.title,
            description: text.description,
            minimumNoticeMinutes: 30,
            location,
            hosts: [{ userId: host.userId }],
          })
          const schedule = await db
            .selectFrom('schedules')
            .select('id')
            .where('user_id', '=', host.userId)
            .where('is_default', '=', true)
            .executeTakeFirstOrThrow()
          await db
            .updateTable('schedules')
            .set({ name: 'Synthetic working hours' })
            .where('id', '=', schedule.id)
            .execute()
          await db
            .updateTable('auth.user')
            .set({ email: text.hostEmail, ...(pseudoAudit && { name: text.hostName }) })
            .where('id', '=', host.userId)
            .execute()
          await db
            .updateTable('auth.organization')
            .set({ name: 'Synthetic organization' })
            .where('id', '=', host.organizationId)
            .execute()
          await db
            .updateTable('auth.organization')
            .set({ name: text.teamName })
            .where('id', '=', team)
            .execute()
          await db
            .updateTable('profiles')
            .set({ time_zone: AUDIT_HOST_TIME_ZONE })
            .where('user_id', '=', host.userId)
            .execute()
          // Exercise the selected destination's zone notice with a long display name.
          // Conflict sync stays off; the web-only fixture never runs provider workers.
          const auditConnection = await db
            .insertInto('calendar_connections')
            .values({
              user_id: host.userId,
              provider: 'google',
              external_account_id: 'synthetic-audit-calendar-account',
              account_email: 'synthetic-calendar@hourmere.invalid',
              credentials: Buffer.from('synthetic-unused-calendar-credential'),
              scopes: [...GOOGLE_CALENDAR_SYNC_SCOPES],
            })
            .returning('id')
            .executeTakeFirstOrThrow()
          const auditCalendar = await db
            .insertInto('calendars')
            .values({
              connection_id: auditConnection.id,
              external_id: 'synthetic-audit-calendar',
              name: 'Synthetic cross-zone calendar',
              access_role: 'owner',
              time_zone: 'America/Argentina/Buenos_Aires',
              check_conflicts: false,
            })
            .returning('id')
            .executeTakeFirstOrThrow()
          await db
            .updateTable('profiles')
            .set({ destination_calendar_id: auditCalendar.id })
            .where('user_id', '=', host.userId)
            .execute()
          const bookingId = await f.booking(
            host.organizationId,
            [host.userId],
            AUDIT_BOOKING_START,
            AUDIT_BOOKING_END,
            {
              eventTypeId,
              attendee: { name: text.attendeeName, email: text.attendeeEmail },
            },
          )
          const manageToken = randomBytes(32).toString('base64url')
          await db
            .updateTable('bookings')
            .set({
              title: text.title,
              created_at: AUDIT_NOW,
              manage_token_hash: createHash('sha256').update(manageToken).digest(),
              ...(text.meetingUrl && { location: JSON.stringify(location) }),
            })
            .where('id', '=', bookingId)
            .execute()
          const overnightBookingId = await f.booking(
            host.organizationId,
            [host.userId],
            AUDIT_OVERNIGHT_BOOKING_START,
            AUDIT_OVERNIGHT_BOOKING_END,
            {
              eventTypeId,
              attendee: {
                name: 'Synthetic overnight invitee',
                email: 'synthetic.overnight@hourmere.invalid',
              },
            },
          )
          await db
            .updateTable('bookings')
            .set({ title: text.title, created_at: AUDIT_NOW })
            .where('id', '=', overnightBookingId)
            .execute()
          const teamEventTypeId = await f.eventType(team, null, {
            slug: 'admin-layout-audit',
            title: text.title,
            hosts: [{ userId: secondHost.userId }],
          })
          const teamBookingId = await f.booking(
            team,
            [secondHost.userId],
            AUDIT_BOOKING_START,
            AUDIT_BOOKING_END,
            {
              eventTypeId: teamEventTypeId,
              attendee: { name: text.teamAttendeeName, email: text.attendeeEmail },
            },
          )
          await db
            .insertInto('booking_attendees')
            .values({
              booking_id: teamBookingId,
              name: text.guestName,
              email: 'synthetic.team.guest@hourmere.invalid',
              time_zone: 'America/Argentina/Buenos_Aires',
              is_booker: false,
            })
            .execute()
          auditState = {
            longText: pseudoAudit,
            text,
            userId: host.userId,
            organizationId: host.organizationId,
            teamOrganizationId: team,
            eventTypeId,
            scheduleId: schedule.id,
            bookingId,
            teamBookingId,
            manageToken,
            bookingPath: '/fixture-host/layout-audit',
            teamBookingPath: '/team/FixtureTeam/layout-audit',
          }
          return auditState
        },
        auditSignIn: async (signedIn, locale = 'en', space) => {
          // Audit pages exercise the same browser-session endpoints as people do.
          // No API-key header remains when switching back to a public/sign-in state.
          authorization = undefined
          if (!signedIn) {
            await context.clearCookies({ name: 'better-auth.session_token' })
            return
          }
          // Signed-in routes prefer the account language over the browser language.
          await db
            .updateTable('profiles')
            .set({ locale: locale === 'zh-CN' ? 'zh-CN' : 'en' })
            .where('user_id', '=', host.userId)
            .execute()
          if (!auditCookie) {
            const token = randomBytes(24).toString('base64url')
            const session = await db
              .insertInto('auth.session')
              .values({
                userId: host.userId,
                activeOrganizationId: space === 'team' ? team : host.organizationId,
                token,
                updatedAt: new Date(),
                expiresAt: new Date(
                  Math.max(Date.now(), uiAudit || screenshotState ? Date.parse(AUDIT_NOW) : 0) +
                    86_400_000,
                ),
              })
              .returning('id')
              .executeTakeFirstOrThrow()
            auditSessionId = session.id
            auditCookie = encodeURIComponent(
              `${token}.${createHmac('sha256', authSecret).update(token).digest('base64')}`,
            )
          }
          if (auditSessionId)
            await db
              .updateTable('auth.session')
              .set({ activeOrganizationId: space === 'team' ? team : host.organizationId })
              .where('id', '=', auditSessionId)
              .execute()
          await context.addCookies([
            {
              name: 'better-auth.session_token',
              value: auditCookie,
              url,
              httpOnly: true,
              sameSite: 'Lax',
            },
          ])
        },
        auditOAuthQuery: async () => {
          if (auditOAuthQuery) return auditOAuthQuery
          if (!uiAudit) throw new Error('OAuth audit requires the UI audit fixture')
          // Each test owns its database, but Better Auth's registration limiter is
          // process-wide. Seed public client metadata rather than spending the
          // five-per-minute DCR budget for every viewport in the same worker.
          const clientId = 'synthetic-ui-audit-client'
          await db
            .insertInto('auth.oauthClient')
            .values({
              clientId,
              name: 'Synthetic audit connector',
              redirectUris: JSON.stringify(['https://hourmere.invalid/callback']),
              grantTypes: JSON.stringify(['authorization_code', 'refresh_token']),
              responseTypes: JSON.stringify(['code']),
              scopes: JSON.stringify(['mcp:tools', 'offline_access']),
              tokenEndpointAuthMethod: 'none',
              applicationType: 'web',
              requirePKCE: true,
              createdAt: new Date(),
              updatedAt: new Date(),
            })
            .execute()
          await db
            .insertInto('auth.oauthClientResource')
            .values({ clientId, resourceId: `${url}/mcp`, createdAt: new Date() })
            .execute()
          const query = new URLSearchParams({
            client_id: clientId,
            redirect_uri: 'https://hourmere.invalid/callback',
            response_type: 'code',
            scope: 'mcp:tools offline_access',
            resource: `${url}/mcp`,
            code_challenge: 'A'.repeat(43),
            code_challenge_method: 'S256',
            state: 'synthetic-ui-audit',
          })
          const continued = await fetch(`${url}/api/auth/oauth2/authorize?${query}`, {
            redirect: 'manual',
          })
          // fetch requests receive JSON; browser navigations receive a 302.
          const continuation = continued.status === 200 ? await continued.json() : undefined
          const location =
            continued.headers.get('location') ?? continuation?.url ?? continuation?.redirect_uri
          if (![200, 302].includes(continued.status) || typeof location !== 'string')
            throw new Error('Could not prepare synthetic connector')
          const selection = new URL(location, url)
          if (selection.origin !== url || selection.pathname !== '/oauth/authorize')
            throw new Error('Unexpected synthetic connector continuation')
          auditOAuthQuery = selection.search
          return auditOAuthQuery
        },
        teamPath: '/team/FixtureTeam/call',
        collectivePath: '/team/FixtureTeam/collective',
        meetPath: '/fixture-host/meet',
        loseMirrorResponse: () => {
          loseMirror = true
        },
        multiMeetState: async () => {
          const c = await db
            .selectFrom('booking_conferences as c')
            .innerJoin('auth.user as u', 'u.id', 'c.organizer_user_id')
            .innerJoin('calendars as cal', 'cal.id', 'c.calendar_id')
            .select([
              'c.root_booking_id',
              'u.name',
              'c.invitation_organizer_email',
              'cal.external_id',
            ])
            .executeTakeFirstOrThrow()
          const mirrors = await db
            .selectFrom('booking_conference_mirrors')
            .select('state')
            .where('root_booking_id', '=', c.root_booking_id)
            .execute()
          const requests = sent.filter((m) =>
            m.attachments?.some((a) => String(a.content).includes('METHOD:REQUEST')),
          )
          const ordinary = provider.calls.filter(
            (call) =>
              ['POST', 'PATCH'].includes(call.init.method ?? '') &&
              decodeURIComponent(call.url.pathname.split('/')[4] ?? '') !== c.external_id,
          )
          return {
            organizerName: c.name,
            mirrors: mirrors.map((m) => m.state).sort(),
            copies: provider.controls.storedEvents.size,
            requests: requests.length,
            ordinarySafe: ordinary.every((call) => {
              const body = JSON.parse(String(call.init.body))
              return !body.conferenceData && !body.attendees && body.location === join
            }),
            pinnedInvitation: requests.every((m) =>
              m.attachments?.every(
                (a) =>
                  String(a.content).includes(
                    `ORGANIZER;CN="${c.name}":mailto:${c.invitation_organizer_email}`,
                  ) && !String(a.content).includes(`ATTENDEE;CN="${c.name}"`),
              ),
            ),
          }
        },
        advanceMeet: async (state) => {
          if (!automaticMeet) throw new Error('Meet fixture is not enabled')
          meetResponse = state
          await db
            .updateTable('booking_conferences')
            .set({ next_attempt_at: new Date() })
            .where('state', '=', 'pending')
            .execute()
          const intents = await db
            .selectFrom('booking_conferences')
            .select(['root_booking_id', 'booking_id'])
            .execute()
          const mail = {
            db,
            publicUrl: url,
            secret: authSecret,
            mailer: {
              send: async (message: MailMessage) => {
                sent.push(message)
              },
            },
          }
          for (const intent of intents) {
            // The fake provider needs one read after the conference PATCH. Drive
            // that transition without a wall-clock wait when readiness is requested.
            for (let attempt = 0; attempt < 2; attempt++) {
              await writeBookingConference(
                { db, google: { client: provider.client, encryptionKey: TEST_CALENDAR_KEY } },
                intent.root_booking_id,
              )
              const current = await db
                .selectFrom('booking_conferences')
                .select('state')
                .where('root_booking_id', '=', intent.root_booking_id)
                .executeTakeFirstOrThrow()
              if (current.state !== 'pending' || state === 'pending' || state === 'lost') break
              await db
                .updateTable('booking_conferences')
                .set({ next_attempt_at: new Date() })
                .where('root_booking_id', '=', intent.root_booking_id)
                .execute()
            }
            await writeBookingCalendar(
              { db, google: { client: provider.client, encryptionKey: TEST_CALENDAR_KEY } },
              intent.root_booking_id,
            )
            const row = await db
              .selectFrom('bookings')
              .select('status')
              .where('id', '=', intent.booking_id)
              .executeTakeFirstOrThrow()
            if (row.status === 'cancelled')
              await sendBookingNotification(mail, intent.booking_id, 'cancelled')
          }
          await dispatchConferenceNotifications(mail)
        },
        meetState: async () => {
          const intents = await db
            .selectFrom('booking_conferences')
            .select(['root_booking_id', 'booking_id', 'request_id', 'external_event_id'])
            .execute()
          const requests = sent.filter((message) =>
            message.attachments?.some((attachment) =>
              String(attachment.content).includes('METHOD:REQUEST'),
            ),
          )
          const eventUids = [...provider.controls.storedEvents.values()].map(
            (event) => event.iCalUID,
          )
          const imports = provider.calls.filter(
            (call) => call.init.method === 'POST' && call.url.pathname.endsWith('/import'),
          )
          const conferences = provider.calls.filter(
            (call) =>
              call.init.method === 'PATCH' && JSON.parse(String(call.init.body)).conferenceData,
          )
          return {
            imports: imports.length,
            privateImports: imports.every((call) => {
              const body = JSON.parse(String(call.init.body))
              return (
                call.url.search === '' &&
                !Object.hasOwn(body, 'attendees') &&
                !Object.hasOwn(body, 'conferenceData')
              )
            }),
            conferencePatches: conferences.length,
            conferenceSafe: conferences.every((call) => {
              const body = JSON.parse(String(call.init.body)),
                request = body.conferenceData.createRequest
              return (
                Object.keys(body).join() === 'conferenceData' &&
                Object.keys(body.conferenceData).join() === 'createRequest' &&
                Object.keys(request).sort().join() === 'conferenceSolutionKey,requestId' &&
                Object.keys(request.conferenceSolutionKey).join() === 'type' &&
                request.conferenceSolutionKey.type === 'hangoutsMeet' &&
                intents.some(
                  (intent) =>
                    request.requestId === intent.request_id &&
                    call.url.pathname.endsWith(`/events/${intent.external_event_id}`),
                ) &&
                call.url.search === '?sendUpdates=none&conferenceDataVersion=1' &&
                Boolean(new Headers(call.init.headers).get('if-match'))
              )
            }),
            deletes: provider.calls.filter((call) => call.init.method === 'DELETE').length,
            rows: intents.length,
            requests: requests.length,
            cancellations: sent.filter((message) =>
              message.attachments?.some((attachment) =>
                String(attachment.content).includes('METHOD:CANCEL'),
              ),
            ).length,
            failures: sent.filter((message) =>
              ['Meeting link needs attention:', '会议链接需要处理：'].some((prefix) =>
                message.subject.startsWith(prefix),
              ),
            ).length,
            linkedRequests: requests.every(
              (message) =>
                textHasUrl(message.text, join) &&
                message.attachments?.every((attachment) =>
                  icsHasLocation(attachment.content, join),
                ),
            ),
            rootUidPreserved:
              eventUids.length >= 1 &&
              eventUids.every((uid) => uid === `${intents[0]?.root_booking_id}@hourmere`),
            hostBookingPath: `/app/bookings/${intents[0]?.booking_id}`,
          }
        },
        roundRobinPath: '/team/FixtureTeam/round',
        roundRobinState: async (slug = 'round') => {
          const state = await db
            .selectFrom('round_robin_state as r')
            .innerJoin('event_types as e', 'e.id', 'r.event_type_id')
            .select('r.next_sequence')
            .where('e.organization_id', '=', team)
            .where('e.slug', '=', slug)
            .executeTakeFirstOrThrow()
          const assigned = await db
            .selectFrom('bookings as b')
            .innerJoin('event_types as e', 'e.id', 'b.event_type_id')
            .innerJoin('booking_hosts as h', 'h.booking_id', 'b.id')
            .innerJoin('auth.user as u', 'u.id', 'h.user_id')
            .select('u.name')
            .where('e.organization_id', '=', team)
            .where('e.slug', '=', slug)
            .orderBy('b.created_at')
            .orderBy('b.id')
            .execute()
          return { sequence: state.next_sequence, assignedNames: assigned.map((h) => h.name) }
        },
        hostCounts: async () => {
          const bookings = await db
            .selectFrom('bookings')
            .select('id')
            .orderBy('created_at')
            .execute()
          return Promise.all(
            bookings.map(
              async (booking) =>
                (
                  await db
                    .selectFrom('booking_hosts')
                    .select('user_id')
                    .where('booking_id', '=', booking.id)
                    .execute()
                ).length,
            ),
          )
        },
        authorizeTeamSession: async (actor = 'owner') => {
          authorization = undefined
          const account =
            actor === 'other-team'
              ? await f.host({ name: 'Other team owner' })
              : actor === 'member'
                ? secondHost
                : host
          const teamId = actor === 'other-team' ? await f.organization('other-fixture-team') : team
          if (actor === 'other-team') await f.member(account.userId, teamId, 'owner')
          const token = randomBytes(24).toString('base64url')
          const session = await db
            .insertInto('auth.session')
            .values({
              userId: account.userId,
              activeOrganizationId: teamId,
              token,
              updatedAt: new Date(),
              expiresAt: new Date(Date.now() + 86_400_000),
            })
            .returning('id')
            .executeTakeFirstOrThrow()
          await context.addCookies([
            {
              name: 'better-auth.session_token',
              value: encodeURIComponent(
                `${token}.${createHmac('sha256', authSecret).update(token).digest('base64')}`,
              ),
              url,
              httpOnly: true,
              sameSite: 'Lax',
            },
          ])
          return {
            teamId,
            personalId: account.organizationId,
            expire: async () => {
              await db
                .updateTable('auth.session')
                .set({ expiresAt: new Date(0) })
                .where('id', '=', session.id)
                .execute()
            },
          }
        },
        restartWithDefaultSso: async () => {
          if (!appListener || !app) throw new Error('The fixture server has not started')
          await app.close()
          app = await startApp(appListener, false)
        },
        eventTypeTitles: async () =>
          (await db.selectFrom('event_types').select('title').orderBy('title').execute()).map(
            (row) => row.title,
          ),
        seedAnalyticsHistory: () => seedAnalyticsHistory(db, host, personalEvent),
        setTeamPlan: async (plan) => {
          await db
            .updateTable('organization_entitlements')
            .set({ plan, revision: sql<number>`revision + 1` })
            .where('organization_id', '=', team)
            .returning('revision')
            .executeTakeFirstOrThrow()
        },
        authorizeHost: async (teamRole) => {
          if (teamRole)
            await db
              .updateTable('auth.member')
              .set({ role: teamRole })
              .where('organizationId', '=', team)
              .where('userId', '=', host.userId)
              .execute()
          const key = await fixtureAuth().api.createApiKey({
            body: {
              userId: host.userId,
              name: 'synthetic-browser-fixture',
              ...(teamRole && { metadata: { organizationId: team } }),
            },
          })
          // Keep the synthetic credential in this process; only owned product API calls receive it.
          authorization = `Bearer ${key.key}`
        },
        bookingState: async () => {
          const rows = await db
            .selectFrom('bookings')
            .select(['id', 'rescheduled_from_id', 'idempotency_fingerprint'])
            .execute()
          let originalFingerprintPreserved = true
          for (const row of rows) {
            if (!row.idempotency_fingerprint) continue
            const first = firstFingerprints.get(row.id)
            if (first) originalFingerprintPreserved &&= first.equals(row.idempotency_fingerprint)
            else firstFingerprints.set(row.id, Buffer.from(row.idempotency_fingerprint))
          }
          const attendees = await db
            .selectFrom('booking_attendees')
            .select('locale')
            .where('is_booker', '=', true)
            .execute()
          return {
            total: rows.length,
            roots: rows.filter((row) => row.rescheduled_from_id === null).length,
            successors: rows.filter((row) => row.rescheduled_from_id !== null).length,
            fingerprints: rows.filter((row) => row.idempotency_fingerprint !== null).length,
            originalFingerprintPreserved,
            bookerLocales: attendees.map((row) => row.locale),
          }
        },
        rows: () =>
          db.selectFrom('bookings').select(['source', 'status']).orderBy('created_at').execute(),
      })
      // Pages may still be loading. Stop forwarding before the server closes, or a slow
      // runner reports the interrupted request as a failure of a test that already passed.
      for (const target of [...context.pages(), context])
        await target.unrouteAll({ behavior: 'ignoreErrors' })
      await context.route('**/*', (route) => route.abort().catch(() => undefined))
      expect(externalRequests, 'No external browser request is permitted').toBe(0)
    } finally {
      try {
        try {
          await parentListener?.close()
        } finally {
          try {
            await app?.close()
          } finally {
            await appListener?.close()
          }
        }
      } finally {
        try {
          await authPool?.end()
        } finally {
          await owned.drop()
          const verification = createPool(owned.url)
          try {
            let absent = false
            try {
              await verification.query('SELECT 1')
            } catch (error) {
              absent = (error as { code?: string }).code === '3D000'
            }
            expect(absent, 'The helper-owned database must no longer exist').toBe(true)
          } finally {
            await verification.end()
          }
          await appListener?.assertClosed()
          await parentListener?.assertClosed()
        }
      }
      console.log('Fixture cleanup verified: database absent and owned listeners closed')
    }
  },
})
export { expect }

/**
 * Waits until `target` keeps a stable bounding box in the top-level viewport. Playwright's
 * own stability check measures an element inside its frame,
 * so it cannot see an embedded booking page's iframe move within the host page. On narrow
 * screens, choosing a day smoothly scrolls its times into view, which scrolls the host page
 * (or the popup's scrollable content) when the booking page is embedded. A click during that
 * scroll can press one element and release over another: no click reaches the time, yet
 * Playwright reports success. Call it between choosing a day and clicking a time.
 */
export async function waitUntilAtRest(target: Locator) {
  await target.waitFor()
  let reference: Awaited<ReturnType<Locator['boundingBox']>> = null
  let unchanged = 0
  await expect
    .poll(
      async () => {
        const box = await target.boundingBox()
        // Compare to the start of the quiet period so small movements cannot accumulate.
        if (
          box &&
          reference &&
          Math.abs(box.x - reference.x) < 0.5 &&
          Math.abs(box.y - reference.y) < 0.5 &&
          Math.abs(box.width - reference.width) < 0.5 &&
          Math.abs(box.height - reference.height) < 0.5
        ) {
          unchanged += 1
        } else {
          reference = box
          unchanged = 0
        }
        return unchanged
      },
      // Three samples span at least 100 ms without waiting for page animation callbacks.
      { message: 'The target should be at rest in the top-level viewport', intervals: [50] },
    )
    .toBeGreaterThanOrEqual(2)
}
export async function pickSlot(scope: Page | Locator | FrameLocator, page: Page) {
  for (let month = 0; month < 4; month++) {
    await expect(scope.locator('.calendar-month')).toBeVisible()
    await expect(scope.locator('.calendar-grid[aria-busy="true"]')).toHaveCount(0)
    const days = scope.locator('button.day-available')
    const cutoff = Temporal.Now.plainDateISO('UTC').add({ days: 2 }).toString()
    for (let index = 0; index < (await days.count()); index++) {
      const day = days.nth(index),
        date = await day.getAttribute('data-day')
      if (date && date >= cutoff) {
        await day.click()
        const slot = scope.locator('.slots button').first()
        await waitUntilAtRest(slot)
        await slot.click()
        return
      }
    }
    const slots = page.waitForResponse((r) => r.url().includes('/slots') && r.status() === 200)
    await scope.getByRole('button', { name: /^(Next month|下个月)$/ }).click()
    await slots
  }
  throw new Error('No fixture availability within four months')
}
export async function fillInvitee(scope: Page | Locator | FrameLocator) {
  await scope.getByLabel(/^(Your name|你的姓名)$/, { exact: true }).fill('Fixture Invitee')
  await scope.getByLabel(/^(Email|邮箱)$/, { exact: true }).fill('fixture-invitee@hourmere.invalid')
}
