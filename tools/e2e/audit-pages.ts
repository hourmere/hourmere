import type { Page, Route } from '@playwright/test'
import type { components } from '../../apps/web/src/api/schema.d.ts'
import { accountMenuButton, accountMenuPanel } from './account-menu.ts'
import { openAdminNavigation } from './admin-menu.ts'
import {
  AUDIT_NOW,
  type AuditFixtureState,
  visualMaskSelector,
  visualMaskText,
} from './audit-data.ts'
import type { FixtureApp } from './fixtures.ts'
import {
  type HostPollAuditPageId,
  hostPollAuditPages,
  isHostPollAuditPage,
  leavePendingHostPollAudit,
  openHostPollAuditPage,
} from './host-meeting-poll-audit.ts'
import { type AuditErrorDetail, safeAuditErrorMessage } from './reports.ts'
import {
  isRoutingFormAuditPage,
  leavePendingRoutingFormAudit,
  openRoutingFormAuditPage,
  type RoutingFormAuditPageId,
  routingFormAuditPages,
} from './routing-form-audit.ts'
import {
  isRoutingFormManagerAuditPage,
  leaveRoutingFormManagerAudit,
  openRoutingFormManagerAuditPage,
  type RoutingFormManagerAuditPageId,
  routingFormManagerAuditPages,
  usesTeamRoutingFormManagerAuditSpace,
} from './routing-form-manager-audit.ts'
import {
  isScimMappingAuditPage,
  leavePendingScimMappingAudit,
  openScimMappingAuditPage,
  type ScimMappingAuditPageId,
  scimMappingAuditPages,
} from './scim-mapping-audit.ts'
import {
  isSsoDelegationAuditPage,
  openSsoDelegationAuditPage,
  type SsoDelegationAuditPageId,
  ssoDelegationAuditPages,
} from './sso-delegation-audit.ts'
import {
  isSsoMemberAuditPage,
  isSsoMemberSettingsAuditPage,
  leaveSsoMemberAudit,
  openSsoMemberAuditPage,
  type SsoMemberAuditPageId,
  ssoMemberAuditPages,
} from './sso-member-audit.ts'
import {
  isSsoRecoveryAuditPage,
  leaveSsoRecoveryAudit,
  openSsoRecoveryAuditPage,
  type SsoRecoveryAuditPageId,
  ssoRecoveryAuditPages,
} from './sso-recovery-audit.ts'
import {
  isSsoSetupAuditPage,
  leavePendingSsoSetupAudit,
  openSsoSetupAuditPage,
  type SsoSetupAuditPageId,
  ssoSetupAuditPages,
} from './sso-setup-audit.ts'
import {
  isWebhookAuditPage,
  openWebhookAuditPage,
  type WebhookAuditPageId,
  webhookAuditPages,
} from './webhook-audit.ts'
import {
  isWorkflowAuditPage,
  leavePendingWorkflowAudit,
  openWorkflowAuditPage,
  type WorkflowAuditPageId,
  workflowAuditPages,
} from './workflow-audit.ts'

import {
  isWorkflowEditorAuditPage,
  leavePendingWorkflowEditorAudit,
  openWorkflowEditorAuditPage,
  type WorkflowEditorAuditPageId,
  workflowEditorAuditPages,
} from './workflow-editor-audit.ts'
import {
  isWorkflowRunHistoryAuditPage,
  leavePendingWorkflowRunHistoryAudit,
  openWorkflowRunHistoryAuditPage,
  type WorkflowRunHistoryAuditPageId,
  workflowRunHistoryAuditPages,
} from './workflow-run-history-audit.ts'

const pollAuditPages = [
  { id: 'poll-unavailable', title: 'Unavailable meeting poll' },
  { id: 'poll-enroll', title: 'Meeting poll enrollment' },
  { id: 'poll-check-email', title: 'Meeting poll check email' },
  { id: 'poll-verify', title: 'Meeting poll verification' },
  { id: 'poll-ballot', title: 'Meeting poll ballot' },
  { id: 'poll-saved', title: 'Meeting poll saved ballot' },
  { id: 'poll-withdrawn', title: 'Meeting poll withdrawn ballot' },
  { id: 'poll-closed', title: 'Meeting poll read-only closure' },
  { id: 'poll-recover', title: 'Meeting poll access recovery' },
  { id: 'poll-opt-out', title: 'Meeting poll reminder opt-out' },
  { id: 'poll-opted-out', title: 'Meeting poll reminder opt-out confirmation' },
] as const

type PollAuditPageId = (typeof pollAuditPages)[number]['id']
function isPollAuditPage(id: string): id is PollAuditPageId {
  return pollAuditPages.some((entry) => entry.id === id)
}

export const auditPages = [
  ...pollAuditPages,
  ...hostPollAuditPages,
  ...routingFormAuditPages,
  ...routingFormManagerAuditPages,
  ...workflowAuditPages,
  ...workflowEditorAuditPages,
  ...workflowRunHistoryAuditPages,
  ...ssoSetupAuditPages,
  ...ssoDelegationAuditPages,
  ...ssoMemberAuditPages,
  ...ssoRecoveryAuditPages,
  ...scimMappingAuditPages,
  ...webhookAuditPages,
  { id: 'host', title: 'Public host' },
  { id: 'booking', title: 'Public booking' },
  { id: 'booking-form', title: 'Booking form' },
  { id: 'booking-confirmation', title: 'Booking confirmation' },
  { id: 'booking-time-zone', title: 'Booking time-zone panel' },
  { id: 'embedded-booking', title: 'Embedded booking' },
  { id: 'team-booking', title: 'Team booking' },
  { id: 'manage', title: 'Manage booking' },
  { id: 'manage-routing-answers', title: 'Invitee routing answers' },
  { id: 'manage-reschedule', title: 'Manage reschedule' },
  { id: 'sign-in', title: 'Sign in' },
  { id: 'oauth-consent', title: 'OAuth consent' },
  { id: 'event-types', title: 'Event types' },
  { id: 'admin-account-menu', title: 'Open account menu' },
  { id: 'event-type-editor', title: 'Event-type editor' },
  { id: 'event-type-editor-expanded', title: 'Event-type editor with all settings expanded' },
  { id: 'availability-editor', title: 'Availability editor' },
  { id: 'bookings', title: 'Bookings list' },
  { id: 'bookings-routing-export', title: 'Booking CSV export with routing answers' },
  { id: 'booking-detail', title: 'Booking detail' },
  { id: 'booking-detail-routing-answers', title: 'Host routing and booking answers' },
  { id: 'team-bookings', title: 'Team administrator bookings' },
  { id: 'team-booking-detail', title: 'Team administrator booking detail' },
  { id: 'analytics', title: 'Analytics' },
  { id: 'calendars', title: 'Calendars' },
  { id: 'conferences', title: 'Conferences' },
  { id: 'api-keys', title: 'API keys' },
  { id: 'admin-integrations', title: 'Integration navigation with API keys selected' },
  { id: 'connected-apps', title: 'Connected apps' },
  { id: 'settings', title: 'Settings' },
  { id: 'not-found', title: 'Not found' },
] as const

export type AuditPageId = (typeof auditPages)[number]['id']
export type AuditLocale = 'en-US' | 'zh-CN' | 'en-GB'
export function auditLocales(id: AuditPageId): readonly AuditLocale[] {
  return id === 'booking' ? ['en-US', 'zh-CN', 'en-GB'] : ['en-US', 'zh-CN']
}

const publicPages = new Set<AuditPageId>([
  'host',
  'booking',
  'booking-form',
  'booking-confirmation',
  'booking-time-zone',
  'embedded-booking',
  'team-booking',
  'manage',
  'manage-routing-answers',
  'manage-reschedule',
  'sign-in',
  'not-found',
])

export function prepareAuditLocale(selected: AuditLocale) {
  Object.defineProperty(navigator, 'language', { configurable: true, get: () => selected })
  Object.defineProperty(navigator, 'languages', { configurable: true, get: () => [selected] })
  // An explicit "en" preference overrides the browser's regional date formatting.
  // Start from browser preferences so en-GB retains Monday-first and 24-hour time.
  localStorage.removeItem('hourmere-language')
  // biome-ignore lint/suspicious/noDocumentCookie: clear the product's synchronous preference cookie before application initialization
  document.cookie = 'hourmere-language=; Path=/; SameSite=Lax; Max-Age=0'
}

const localeScripts = new WeakMap<
  Page,
  { locale: AuditLocale; script: Awaited<ReturnType<Page['addInitScript']>> }
>()

async function setAuditLocale(page: Page, locale: AuditLocale) {
  const previous = localeScripts.get(page)
  if (previous?.locale === locale) return
  if (previous) await previous.script.dispose()
  const script = await page.addInitScript(prepareAuditLocale, locale)
  localeScripts.set(page, { locale, script })
}

export function verifyAuditPath(actualUrl: string, expectedPath: string) {
  if (new URL(actualUrl).pathname !== expectedPath)
    throw new Error('Synthetic audit state opened an unexpected route')
}

async function verifyAuditContent(page: Page, id: AuditPageId, fixture: AuditFixtureState) {
  const { text } = fixture
  switch (id) {
    case 'host':
      if (fixture.longText)
        await page.getByRole('heading', { name: text.hostName, exact: true }).waitFor()
      await page.locator('.event-card-title').filter({ hasText: text.title }).waitFor()
      break
    case 'booking':
    case 'team-booking':
    case 'booking-detail':
      await page.getByRole('heading', { name: text.title, exact: true }).waitFor()
      break
    case 'booking-form':
      await page.locator('.details-step form input[type="email"]').waitFor()
      break
    case 'booking-confirmation':
      await page
        .locator('.confirmation .booking-details')
        .getByText(text.title, { exact: true })
        .waitFor()
      if (text.meetingUrl)
        await page.locator('.confirmation').locator(`a[href="${text.meetingUrl}"]`).waitFor()
      break
    case 'booking-time-zone':
      await page.locator('.tz-panel [role="listbox"]:visible').waitFor()
      break
    case 'embedded-booking':
      await page.locator('.public-embedded .event-title').filter({ hasText: text.title }).waitFor()
      break
    case 'oauth-consent':
      await page.getByRole('button', { name: /^(Allow access|允许访问)$/ }).waitFor()
      await page.getByText('Synthetic audit connector', { exact: true }).waitFor()
      break
    case 'manage':
      await page.locator('.booking-details').getByText(text.title, { exact: true }).waitFor()
      break
    case 'manage-routing-answers':
      await page
        .getByRole('heading', { name: /^(Your routing form answers|你的分流表单答案)$/ })
        .waitFor()
      break
    case 'booking-detail-routing-answers':
      await page
        .getByRole('heading', { name: /^(Original routing answers|原始分流表单答案)$/ })
        .waitFor()
      await page.getByRole('heading', { name: /^(Final booking answers|最终预约答案)$/ }).waitFor()
      break
    case 'manage-reschedule':
      await page
        .locator('.reschedule-summary .event-title')
        .filter({ hasText: text.title })
        .waitFor()
      break
    case 'event-types':
    case 'admin-account-menu':
      await page.getByText(text.title, { exact: true }).waitFor()
      break
    case 'event-type-editor':
    case 'event-type-editor-expanded':
    case 'availability-editor': {
      const selector = id !== 'availability-editor' ? 'input#title' : 'input#name'
      const value = id !== 'availability-editor' ? text.title : 'Synthetic working hours'
      await page.waitForFunction(
        ({ selector, value }) =>
          document.querySelector<HTMLInputElement>(selector)?.value === value,
        { selector, value },
      )
      break
    }
    case 'bookings':
      await page.getByText(text.attendeeEmail, { exact: true }).waitFor()
      break
    case 'bookings-routing-export': {
      const panel = page.locator('.booking-export')
      const label = /^(Include routing form answers|包含分流表单答案)$/
      await panel.locator('summary').press('Enter')
      await panel.getByRole('checkbox', { name: label, checked: false }).press('Space')
      await panel.getByRole('checkbox', { name: label, checked: true }).waitFor()
      break
    }
    case 'team-bookings':
      await page.locator('.team-bookings-list').getByText(text.title, { exact: true }).waitFor()
      // Only a phone shows it; elsewhere the sidebar names the team.
      await page
        .locator('.page-context')
        .getByText(text.teamName, { exact: true })
        .waitFor({ state: 'attached' })
      break
    case 'team-booking-detail':
      await page.locator('.team-booking-detail li').filter({ hasText: text.guestName }).waitFor()
      break
    case 'analytics':
      await page.locator('#activity-summary').waitFor()
      break
    case 'calendars':
      await page
        .getByRole('heading', { name: 'Synthetic cross-zone calendar', exact: true })
        .waitFor()
      await page
        .locator('.calendar-list .alert-info')
        .filter({ hasText: 'America/Argentina/Buenos Aires' })
        .waitFor()
      break
    case 'conferences':
      await page
        .getByText(
          /^(No Zoom accounts connected\.|尚未连接 Zoom 账号。)$|You can’t connect Zoom here|这里暂时不能连接 Zoom/,
        )
        .waitFor()
      break
    case 'api-keys':
    case 'admin-integrations':
      await page.getByText(/^(You have no API keys yet\.|你尚无 API 密钥。)$/).waitFor()
      break
    case 'connected-apps':
      await page.getByText(/^(No connected apps\.|没有已连接的应用。)$/).waitFor()
      break
    case 'settings':
      await page
        .locator('section[aria-labelledby="account-heading"]')
        .getByText(text.hostEmail, { exact: true })
        .waitFor()
      break
    case 'sign-in':
      await page.locator('form input[type="email"]').waitFor()
      break
    case 'not-found':
      await page
        .getByRole('heading', { name: /^(Page not found|找不到页面)$/, exact: true })
        .waitFor()
      break
  }
}

export class AuditPageNavigationError extends Error {
  readonly diagnostic: AuditErrorDetail

  constructor(id: AuditPageId, step: string, error: unknown) {
    super(`Could not prepare synthetic audit state: ${id}`)
    // Never attach the original error. It may contain a private URL, token, header or DOM text.
    this.diagnostic = {
      step,
      message: safeAuditErrorMessage(error instanceof Error ? error.message : ''),
    }
  }
}

/** Open real, helper-owned pages. No token-bearing URL ever reaches goto or an assertion. */
export async function openAuditPage(
  page: Page,
  app: FixtureApp,
  id: AuditPageId,
  { locale = 'en-US', clockFixed = false }: { locale?: AuditLocale; clockFixed?: boolean } = {},
): Promise<void> {
  let step = 'cleanup'
  let releaseRoute: (() => Promise<void>) | undefined
  const settle = async () => {
    step = 'scroll-to-top'
    await page.evaluate(() => window.scrollTo(0, 0))
    step = 'settle-layout'
    await page.evaluate(settleAuditLayout)
  }
  try {
    await leavePendingRoutingFormAudit(page, app.url)
    await leaveRoutingFormManagerAudit(page, app.url)
    await leavePendingHostPollAudit(page, app.url)
    await leavePendingWorkflowAudit(page, app.url)
    await leavePendingWorkflowEditorAudit(page, app.url)
    await leavePendingWorkflowRunHistoryAudit(page, app.url)
    await leavePendingSsoSetupAudit(page, app.url)
    await leaveSsoMemberAudit(page, app.url)
    await leaveSsoRecoveryAudit(page, app.url)
    await leavePendingScimMappingAudit(page, app.url)
    // Playwright retains clock and locale init scripts across navigations. A
    // measurement that already pinned its context clock can reuse it for each state.
    step = 'set-clock'
    if (!clockFixed) await page.clock.setFixedTime(new Date(AUDIT_NOW))
    step = 'set-locale'
    await setAuditLocale(page, locale)
    const signIn = async (signedIn: boolean, space?: 'team') => {
      step = 'sign-in'
      await app.auditSignIn(signedIn, locale, space)
      step = `open-${id}`
    }
    const verifyRoute = (path: string) => {
      step = 'verify-route'
      verifyAuditPath(page.url(), path)
    }
    if (isScimMappingAuditPage(id)) {
      await signIn(true, 'team')
      const path = await openScimMappingAuditPage(page, app, id, locale === 'zh-CN' ? locale : 'en')
      verifyRoute(path)
      await settle()
      return
    }
    if (isWebhookAuditPage(id)) {
      await signIn(true, id === 'webhooks-list' ? 'team' : undefined)
      const path = await openWebhookAuditPage(page, app, id, locale === 'zh-CN' ? locale : 'en')
      verifyRoute(path)
      await settle()
      return
    }
    if (isSsoMemberAuditPage(id)) {
      const signedIn = isSsoMemberSettingsAuditPage(id)
      await signIn(signedIn, signedIn ? 'team' : undefined)
      const path = await openSsoMemberAuditPage(page, app, id, locale === 'zh-CN' ? locale : 'en')
      verifyRoute(path)
      await settle()
      return
    }
    if (isSsoSetupAuditPage(id) || isSsoDelegationAuditPage(id)) {
      await signIn(true, 'team')
      const language = locale === 'zh-CN' ? locale : 'en'
      const path = isSsoSetupAuditPage(id)
        ? await openSsoSetupAuditPage(page, app, id, language)
        : await openSsoDelegationAuditPage(page, app, id, language)
      verifyRoute(path)
      await settle()
      return
    }
    if (isSsoRecoveryAuditPage(id)) {
      await signIn(true, 'team')
      const path = await openSsoRecoveryAuditPage(page, app, id, locale === 'zh-CN' ? locale : 'en')
      verifyRoute(path)
      await settle()
      return
    }
    if (isRoutingFormManagerAuditPage(id)) {
      await signIn(true, usesTeamRoutingFormManagerAuditSpace(id) ? 'team' : undefined)
      const path = await openRoutingFormManagerAuditPage(
        page,
        app,
        id,
        locale === 'zh-CN' ? locale : 'en',
      )
      verifyRoute(new URL(path, app.url).pathname)
      await settle()
      return
    }
    if (
      isWorkflowAuditPage(id) ||
      isWorkflowEditorAuditPage(id) ||
      isWorkflowRunHistoryAuditPage(id)
    ) {
      await signIn(
        true,
        id === 'team-workflows' || id === 'team-workflow-edit' || id === 'team-workflow-run-history'
          ? 'team'
          : undefined,
      )
      const language = locale === 'zh-CN' ? locale : 'en'
      const path = isWorkflowAuditPage(id)
        ? await openWorkflowAuditPage(page, app, id, language)
        : isWorkflowEditorAuditPage(id)
          ? await openWorkflowEditorAuditPage(page, app, id, language)
          : await openWorkflowRunHistoryAuditPage(page, app, id, language)
      verifyRoute(path)
      await settle()
      return
    }
    if (isHostPollAuditPage(id) || isPollAuditPage(id) || isRoutingFormAuditPage(id)) {
      await signIn(
        isHostPollAuditPage(id),
        id === 'host-poll-create-team' || id === 'host-poll-create-forbidden' ? 'team' : undefined,
      )
      if (isPollAuditPage(id)) await openPollAuditPage(page, app, id, locale)
      else {
        const language = locale === 'zh-CN' ? locale : 'en'
        const path = isHostPollAuditPage(id)
          ? await openHostPollAuditPage(page, app, id, language)
          : await openRoutingFormAuditPage(page, app.url, id, language)
        verifyRoute(new URL(path, app.url).pathname)
      }
      await settle()
      return
    }
    step = 'seed-fixture'
    const fixture = await app.auditState()
    await signIn(
      !publicPages.has(id),
      id === 'team-bookings' || id === 'team-booking-detail' ? 'team' : undefined,
    )
    step = 'prepare-route'
    const paths: Record<
      Exclude<
        AuditPageId,
        | HostPollAuditPageId
        | PollAuditPageId
        | RoutingFormAuditPageId
        | RoutingFormManagerAuditPageId
        | ScimMappingAuditPageId
        | SsoDelegationAuditPageId
        | SsoMemberAuditPageId
        | SsoRecoveryAuditPageId
        | SsoSetupAuditPageId
        | WebhookAuditPageId
        | WorkflowAuditPageId
        | WorkflowEditorAuditPageId
        | WorkflowRunHistoryAuditPageId
      >,
      string
    > = {
      host: '/fixture-host',
      booking: fixture.bookingPath,
      'booking-form': fixture.bookingPath,
      'booking-confirmation': fixture.bookingPath,
      'booking-time-zone': fixture.bookingPath,
      'embedded-booking': `/embed${fixture.bookingPath}`,
      'team-booking': fixture.teamBookingPath,
      manage: '/booking',
      'manage-routing-answers': '/booking',
      'manage-reschedule': '/booking',
      'sign-in': '/sign-in',
      'oauth-consent': '/oauth/consent',
      'event-types': '/app/event-types',
      'admin-account-menu': '/app/event-types',
      'event-type-editor': `/app/event-types/${fixture.eventTypeId}`,
      'event-type-editor-expanded': `/app/event-types/${fixture.eventTypeId}`,
      'availability-editor': `/app/availability/${fixture.scheduleId}`,
      bookings: '/app/bookings',
      'bookings-routing-export': '/app/bookings',
      'booking-detail': `/app/bookings/${fixture.bookingId}`,
      'booking-detail-routing-answers': `/app/bookings/${fixture.bookingId}`,
      'team-bookings': '/app/team/bookings',
      'team-booking-detail': '/app/team/bookings',
      analytics: '/app/analytics',
      calendars: '/app/calendars',
      conferences: '/app/conferences',
      'api-keys': '/app/api-keys',
      'admin-integrations': '/app/api-keys',
      'connected-apps': '/app/connected-apps',
      settings: '/app/settings',
      'not-found': '/audit/not/a/real/page',
    }
    const navigationPath =
      id === 'oauth-consent'
        ? `/oauth/authorize${await app.auditOAuthQuery()}`
        : id === 'embedded-booking'
          ? `${paths[id]}?${new URLSearchParams({ parentOrigin: app.parentUrl, embedId: 'synthetic-layout-audit' })}`
          : paths[id]
    if (id === 'manage-routing-answers' || id === 'booking-detail-routing-answers') {
      releaseRoute = await mockBookingRoutingAnswers(page, app.url, fixture.bookingId, id)
    }
    if (id === 'bookings-routing-export') {
      releaseRoute = await auditRouteOnce(page, `${app.url}/api/v1/instance`, async (route) => {
        const response = await route.fetch({ maxRedirects: 0 })
        if (!response.ok()) return route.fulfill({ response })
        const instance: components['schemas']['Instance'] = await response.json()
        return route.fulfill({
          json: { ...instance, routingFormsEnabled: true },
          headers: { 'cache-control': 'no-store' },
        })
      })
    }
    step = 'goto'
    await page.goto(app.url + navigationPath)
    step = 'wait-for-heading'
    await page.locator('h1').waitFor()
    if (id === 'manage' || id === 'manage-routing-answers' || id === 'manage-reschedule') {
      step = 'open-manage'
      await page.evaluate(
        ({ token, reschedule }) => {
          window.location.hash = new URLSearchParams({
            token,
            ...(reschedule ? { action: 'reschedule' } : {}),
          }).toString()
        },
        { token: fixture.manageToken, reschedule: id === 'manage-reschedule' },
      )
      await page
        .locator(id === 'manage-reschedule' ? '.reschedule-summary' : '.manage > .booking-details')
        .waitFor()
      await page.waitForFunction(() => window.location.hash === '')
    }
    if (
      [
        'booking',
        'booking-form',
        'booking-confirmation',
        'booking-time-zone',
        'embedded-booking',
        'team-booking',
        'manage-reschedule',
      ].includes(id)
    ) {
      step = 'wait-for-calendar'
      await page.locator('.calendar-month').waitFor()
      await page.locator('.calendar-grid[aria-busy="true"]').waitFor({ state: 'detached' })
    }
    if (id === 'booking-form' || id === 'booking-confirmation') {
      step = 'open-booking-form'
      // Native keyboard activation also reaches controls pushed outside narrow
      // pointer bounds by the long-content fixture, preserving those layout defects.
      await page.locator('button.day-available').first().press('Enter')
      await page.locator('.slots button').first().press('Enter')
      await page.locator('.details-step form').waitFor()
      if (id === 'booking-confirmation' || fixture.longText) {
        await page
          .getByLabel(/^(Your name|你的姓名)$/, { exact: true })
          .fill(fixture.text.confirmationName)
        await page
          .getByLabel(/^(Email|邮箱)$/, { exact: true })
          .fill(fixture.text.confirmationEmail)
      }
      if (id === 'booking-confirmation') {
        step = 'submit-booking'
        await page.getByRole('button', { name: /^(Confirm booking|确认预约)$/ }).press('Enter')
        await page.locator('.confirmation').waitFor()
      }
    }
    if (id === 'booking-time-zone') {
      step = 'open-time-zone'
      await page.locator('.tz-toggle').press('Enter')
      await page.locator('.tz-panel [role="listbox"]:visible').waitFor()
    }
    if (id === 'team-booking-detail') {
      step = 'open-booking-detail'
      await page.locator('.team-bookings-list').getByRole('button').first().press('Enter')
      await page.locator('.team-booking-detail').waitFor()
    }
    if (id === 'oauth-consent') {
      step = 'open-oauth-consent'
      const organization = page.locator('#oauth-organization')
      await organization.waitFor()
      await organization.selectOption(fixture.organizationId)
      await page.getByRole('button', { name: /^(Continue|继续)$/ }).press('Enter')
      await page.getByRole('button', { name: /^(Allow access|允许访问)$/ }).waitFor()
      await page.waitForFunction(() => window.location.hash === '')
    }
    step = 'wait-for-loading'
    await page.waitForFunction(
      () =>
        ![...document.querySelectorAll('[role="status"]')].some((node) =>
          /^(Loading|加载|正在加载)/i.test(node.textContent?.trim() ?? ''),
        ),
    )
    verifyRoute(id === 'team-booking-detail' ? `/app/bookings/${fixture.teamBookingId}` : paths[id])
    step = 'verify-content'
    await verifyAuditContent(page, id, fixture)
    if (id === 'admin-account-menu') {
      step = 'open-account-menu'
      await openAdminNavigation(page)
      await accountMenuButton(page).press('Enter')
      await accountMenuPanel(page)
        .getByRole('combobox', { name: /^(Interface language|界面语言)$/ })
        .waitFor()
    }
    if (id === 'admin-integrations') {
      step = 'open-integrations'
      await openAdminNavigation(page)
      const toggle = page.getByRole('button', { name: /^(Integrations|集成)$/ })
      if (await toggle.isVisible()) await toggle.press('Enter')
      await page.locator('.sidenav a[href="/app/api-keys"][aria-current="page"]').waitFor()
    }
    if (
      [
        'host',
        'booking',
        'booking-form',
        'booking-confirmation',
        'booking-time-zone',
        'embedded-booking',
        'team-booking',
        'manage',
        'manage-routing-answers',
        'manage-reschedule',
      ].includes(id)
    ) {
      step = 'wait-for-branding'
      await page.locator('.public.public-branded').waitFor()
      await page.locator('main > .public-brand-logo img').waitFor()
      await page.waitForFunction(() => {
        const logo = document.querySelector<HTMLImageElement>('main > .public-brand-logo img')
        return Boolean(logo?.complete && logo.naturalWidth > 0)
      })
    }
    step = 'expand-settings'
    if (id === 'event-type-editor-expanded') await page.evaluate(expandEventSettings)
    step = 'verify-time-zone'
    if (
      ['booking', 'booking-form', 'booking-time-zone', 'embedded-booking', 'team-booking'].includes(
        id,
      )
    )
      await page.locator('.event-facts li').filter({ hasText: 'America/New York' }).waitFor()
    if (id === 'booking-form') await page.locator('.host-local-time').waitFor()
    await settle()
    step = 'cleanup'
    await releaseRoute?.()
  } catch (error) {
    // A failed navigation may leave an unused one-shot handler registered on this page.
    await releaseRoute?.().catch(() => {})
    throw new AuditPageNavigationError(id, step, error)
  }
}

const sampleRoutingLabel = 'What would you like to discuss? / 你想讨论哪些内容？'
const sampleRoutingAnswer = `Synthetic appointment planning / 示例预约规划 ${'unbrokenroutinganswer'.repeat(12)}`
const sampleRoutingQuestionId = '72000000-0000-4000-8000-000000000011'
const sampleRouting: components['schemas']['BookingRouting'] = {
  formId: '72000000-0000-4000-8000-000000000012',
  versionId: '72000000-0000-4000-8000-000000000013',
  versionNumber: 2,
  matchedRuleId: 'fallback',
  resolvedRuleId: 'fallback',
  questions: [
    { id: sampleRoutingQuestionId, label: sampleRoutingLabel, type: 'short_text', required: true },
  ],
  answers: { [sampleRoutingQuestionId]: sampleRoutingAnswer },
}

async function auditRouteOnce(page: Page, url: string, handler: (route: Route) => Promise<void>) {
  await page.route(url, handler, { times: 1 })
  return () => page.unroute(url, handler)
}

/** Decorate one authorized fixture response without enabling routing or changing other scans. */
async function mockBookingRoutingAnswers(
  page: Page,
  origin: string,
  bookingId: string,
  id: 'manage-routing-answers' | 'booking-detail-routing-answers',
) {
  const invitee = id === 'manage-routing-answers'
  return auditRouteOnce(
    page,
    `${origin}/api/v1/bookings/${invitee ? 'manage' : bookingId}`,
    async (route) => {
      const response = await route.fetch({ maxRedirects: 0 })
      if (!response.ok()) return route.fulfill({ response })
      const booking: components['schemas']['Booking'] = await response.json()
      const json = invitee
        ? {
            ...booking,
            routingAnswers: [{ label: sampleRoutingLabel, answer: sampleRoutingAnswer }],
          }
        : {
            ...booking,
            responses: { ...booking.responses, topic: 'Updated booking topic / 更新后的预约主题' },
            questions: [
              ...(booking.questions ?? []),
              {
                id: 'topic',
                label: 'Meeting topic / 会谈主题',
                type: 'short_text',
                required: false,
              },
            ],
            routing: sampleRouting,
          }
      return route.fulfill({ json, headers: { 'cache-control': 'no-store' } })
    },
  )
}

/** Populate synthetic rows and hand capabilities to the page only through its fragment. */
async function openPollAuditPage(
  page: Page,
  app: FixtureApp,
  id: PollAuditPageId,
  locale: AuditLocale,
) {
  const state =
    id === 'poll-verify'
      ? 'verify'
      : id === 'poll-saved'
        ? 'saved'
        : id === 'poll-withdrawn'
          ? 'withdrawn'
          : id === 'poll-closed'
            ? 'closed'
            : id === 'poll-enroll' || id === 'poll-check-email'
              ? 'enroll'
              : 'vote'
  const fixture = await app.auditPollState(state)
  const optOut = id === 'poll-opt-out' || id === 'poll-opted-out'
  const path = optOut
    ? '/poll/reminder-opt-out'
    : id === 'poll-recover'
      ? '/poll/recover'
      : id === 'poll-enroll' || id === 'poll-check-email' || id === 'poll-unavailable'
        ? '/poll'
        : '/poll/voter'
  const url = app.url + path
  const token =
    id === 'poll-unavailable' || id === 'poll-recover'
      ? undefined
      : optOut
        ? fixture.optOutToken
        : state === 'enroll'
          ? fixture.publicToken
          : fixture.voterToken
  const language = locale === 'zh-CN' ? locale : 'en'
  const pollSelector = `html[lang="${language}"] .meeting-poll`
  if (
    token &&
    path === '/poll/voter' &&
    page.url() === url &&
    (await page.evaluate(
      ({ locale, pollSelector }) =>
        navigator.language === locale && document.querySelector(pollSelector) !== null,
      { locale, pollSelector },
    ))
  ) {
    // Successive voter links differ only in their fragment. Wait for this voter's
    // read before inspecting the state, even when the previous ballot looks identical.
    await Promise.all([
      page.waitForResponse(
        (response) =>
          response.url() === `${app.url}/api/v1/public/meeting-polls/read` &&
          response.request().postDataJSON()?.token === token,
      ),
      page.evaluate((fragment) => {
        window.location.hash = fragment
      }, token),
    ])
  } else {
    // On a fresh document the router must see the fragment on its initial render.
    // Keep capabilities out of navigation arguments and failure diagnostics.
    const fragment = token
      ? await page.addInitScript(
          ({ url, token }) => {
            if (window === window.top && window.location.href === url)
              window.history.replaceState(window.history.state, '', `#${token}`)
          },
          { url, token },
        )
      : undefined
    try {
      await page.goto(url, { waitUntil: 'domcontentloaded' })
    } finally {
      await fragment?.dispose()
    }
  }
  if (token) await page.waitForFunction(() => window.location.hash === '')
  await page.locator(pollSelector).waitFor()
  if (id === 'poll-check-email') {
    const enrollment = page.locator('[data-poll-state="enroll"][aria-busy="false"]')
    await enrollment.getByLabel(/^(Your name|你的姓名)$/).fill('Synthetic voter')
    await enrollment.locator('input[type="email"]').fill('synthetic-check-email@hourmere.invalid')
    await enrollment
      .getByRole('button', { name: /^(Send verification email|发送验证邮件)$/ })
      .click()
  }
  if (id === 'poll-opted-out')
    await page.getByRole('button', { name: /^(Stop reminders|停止提醒)$/ }).press('Enter')
  const ready = {
    'poll-unavailable': 'unavailable',
    'poll-enroll': 'enroll',
    'poll-check-email': 'check-email',
    'poll-verify': 'verify',
    'poll-ballot': 'ballot',
    'poll-saved': 'saved',
    'poll-withdrawn': 'withdrawn',
    'poll-closed': 'closed',
    'poll-recover': 'recover',
    'poll-opt-out': 'opt-out',
    'poll-opted-out': 'opted-out',
  }[id]
  await page.locator(`[data-poll-state="${ready}"]`).waitFor()
  verifyAuditPath(page.url(), path)
}

/** Expand every settings disclosure before layout and axe inspect this separate state. */
export function expandEventSettings(): void {
  const groups = document.querySelectorAll<HTMLDetailsElement>('details.event-settings-group')
  if (groups.length === 0) throw new Error('Event settings disclosures are missing')
  for (const group of groups) group.open = true
}

/** Runs entirely in the browser; geometry and DOM contents never leave the page. */
export async function settleAuditLayout(): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    let frame = 0,
      revision = 0,
      previous = '',
      stableSince = performance.now(),
      finished = false
    const observer = new MutationObserver(() => revision++)
    const finish = (error?: Error) => {
      if (finished) return
      finished = true
      cancelAnimationFrame(frame)
      clearTimeout(timeout)
      observer.disconnect()
      if (error) reject(error)
      else resolve()
    }
    const timeout = setTimeout(() => finish(new Error('Audit layout did not settle')), 5000)
    observer.observe(document.documentElement, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    })
    const sample = () => {
      const geometry = [...document.querySelectorAll('*')].map((element) => {
        const rect = element.getBoundingClientRect()
        return [
          rect.x,
          rect.y,
          rect.width,
          rect.height,
          element.clientWidth,
          element.clientHeight,
          element.scrollWidth,
          element.scrollHeight,
        ]
      })
      const current = JSON.stringify([revision, geometry])
      if (current !== previous || document.fonts.status !== 'loaded') {
        previous = current
        stableSince = performance.now()
      } else if (performance.now() - stableSince >= 100) {
        finish()
        return
      }
      frame = requestAnimationFrame(sample)
    }
    // Content readiness can precede font loading and React's final layout. Require
    // both loaded fonts and a quiet interval across paints before any audit scan.
    void document.fonts.ready.then(
      () => {
        if (!finished) frame = requestAnimationFrame(sample)
      },
      () => finish(new Error('Audit fonts did not load')),
    )
  })
}

export function visualScreenshotOptions(page: Page) {
  return {
    animations: 'disabled' as const,
    caret: 'hide' as const,
    fullPage: true,
    mask: [page.locator(visualMaskSelector), page.getByText(visualMaskText)],
    maskColor: '#808080',
  }
}
