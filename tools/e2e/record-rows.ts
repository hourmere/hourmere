import { expect, type Locator, type Page } from '@playwright/test'
import type { components } from '../../apps/web/src/api/schema.d.ts'
import type { FixtureApp } from './fixtures.ts'
import { widenText } from './wide-text.ts'

type Schemas = components['schemas']

/** The three layouts of the admin shell: a phone, a tablet beside the sidebar and a desktop. */
export const ROW_WIDTHS = [390, 820, 1180] as const

export async function openInLocale(page: Page, app: FixtureApp, path: string, locale: string) {
  await page
    .context()
    .addCookies([{ name: 'hourmere-language', value: locale, url: app.url, sameSite: 'Lax' }])
  await page.goto(app.url + path)
  await expect(page.locator('html')).toHaveAttribute('lang', locale)
}

/** What is wrong with the rows of one list as drawn now; empty when all is well. */
function rowProblems(
  list: Element,
  { maxHeight, oneLine }: { maxHeight: number; oneLine: boolean },
): string[] {
  const problems: string[] = []
  const root = document.documentElement
  if (root.scrollWidth > root.clientWidth)
    problems.push(`the page scrolls sideways: ${root.scrollWidth} > ${root.clientWidth}`)
  const outer = list.getBoundingClientRect()
  for (const [index, row] of [...list.querySelectorAll(':scope > .row')].entries()) {
    const label = `row ${index + 1}`
    const box = row.getBoundingClientRect()
    const extra = row.querySelector(':scope > .row-more')?.getBoundingClientRect().height ?? 0
    if (box.height - extra > maxHeight)
      problems.push(`${label} is ${box.height - extra}px high, over ${maxHeight}px`)
    if (box.height < 64) problems.push(`${label} is only ${box.height}px high`)
    const controls = [...row.querySelectorAll('.row-actions :is(a, button, input)')]
      .map((control) => control.getBoundingClientRect())
      .filter(({ width }) => width > 0)
    const middles = controls.map(({ top, bottom }) => (top + bottom) / 2)
    if (oneLine && middles.length && Math.max(...middles) - Math.min(...middles) > 2)
      problems.push(`${label} has its controls on several lines`)
    // The body itself has no box where its parts are laid out one by one.
    const parts = [...row.querySelectorAll('.row-title, .row-meta, .row-note')].map((part) =>
      part.getBoundingClientRect(),
    )
    const right = Math.max(...parts.map((part) => part.right))
    if (parts.some(({ width }) => width < 120)) problems.push(`${label} squeezes its text`)
    for (const control of controls) {
      if (control.right > outer.right + 0.5)
        problems.push(`${label} has a control outside the list`)
      if (
        parts.some(
          (part) =>
            control.left < part.right - 0.5 &&
            control.right > part.left + 0.5 &&
            control.top < part.bottom - 0.5 &&
            control.bottom > part.top + 0.5,
        )
      )
        problems.push(`${label} has a control over its text`)
    }
    for (const piece of row.querySelectorAll('time > span, .nowrap')) {
      const range = document.createRange()
      range.selectNodeContents(piece)
      const text = range.getBoundingClientRect()
      const lines = new Set([...range.getClientRects()].map(({ top }) => Math.round(top)))
      if (lines.size > 1) problems.push(`${label} splits "${piece.textContent}"`)
      if (text.right > right + 1) problems.push(`${label} cuts "${piece.textContent}" off`)
    }
    const name = row.querySelector('.row-name')?.getBoundingClientRect()
    if (!name || name.right > right + 1) problems.push(`${label} does not fit its name`)
  }
  return problems
}

/**
 * Measures a list at every shell layout, with this machine's font and with a wider one. The
 * wider text stays until the page is loaded again.
 */
export async function expectCompactRows(
  page: Page,
  list: Locator,
  maxHeights: Readonly<Record<(typeof ROW_WIDTHS)[number], number>>,
  label: string,
  /** The narrowest window whose rows keep all actions on one line; in wide text a phone may wrap. */
  oneLineFrom = 390,
) {
  await expect(list.locator(':scope > .row').first()).toBeVisible()
  for (const wide of [false, true]) {
    if (wide) await widenText(page)
    for (const width of ROW_WIDTHS) {
      await page.setViewportSize({ width, height: 900 })
      // The limits count lines as this design draws them. Fonts differ between systems, so a long
      // name or detail may take one line more, and in wide text the name and two details may.
      const problems = await list.evaluate(rowProblems, {
        maxHeight: maxHeights[width] + (wide ? 72 : 24),
        oneLine: width >= oneLineFrom && !(wide && (width === 390 || oneLineFrom > 390)),
      })
      expect(problems, `${label} at ${width}px${wide ? ' in wide text' : ''}`).toEqual([])
    }
  }
}

const attendee = (name: string, email: string, more: object = {}) => ({
  id: crypto.randomUUID(),
  name,
  email,
  timeZone: 'America/New_York',
  locale: 'en',
  isBooker: true,
  noShowMarkedAt: null,
  noShowMarkedBy: null,
  ...more,
})
const id = (number: number) => `b0000000-0000-7000-8000-${String(number).padStart(12, '0')}`

/** One booking in each state that adds something to a row, with ordinary and long names. */
function sampleBookings() {
  const past = { start: '2026-11-25T14:00:00Z', end: '2026-11-25T14:30:00Z', canManageNoShow: true }
  const base = {
    series: null,
    status: 'confirmed',
    start: '2099-11-25T14:00:00Z',
    end: '2099-11-25T14:30:00Z',
    title: 'Product demo',
    eventTypeTitle: 'Product demo',
    source: 'web',
    rescheduledToId: null,
    canManageNoShow: false,
    location: null,
    responses: {},
    attendees: [attendee('Grace Hopper', 'grace@example.com')],
  }
  return [
    { ...base, id: id(1) },
    {
      ...base,
      id: id(2),
      start: '2099-11-26T04:30:00Z',
      end: '2099-11-26T05:15:00Z',
      title: 'Quarterly planning review with the wider product team and guests',
      attendees: [
        attendee('Alexandria Montgomery-Fitzgerald', 'alexandria.montgomery@example.org'),
        attendee('Alan Turing', 'alan@example.com', { isBooker: false }),
      ],
      series: { id: id(90), ordinal: 2, count: 12 },
    },
    { ...base, ...past, id: id(3) },
    {
      ...base,
      ...past,
      id: id(4),
      attendees: [
        attendee('王小明', 'xiaoming@example.com', { noShowMarkedAt: '2026-11-25T14:10:00Z' }),
      ],
    },
    {
      ...base,
      ...past,
      id: id(5),
      attendees: [
        attendee('Grace Hopper', 'grace@example.com'),
        attendee('Alan Turing', 'alan@example.com', { isBooker: false }),
      ],
    },
    { ...base, id: id(6), status: 'cancelled' },
    { ...base, id: id(7), status: 'cancelled', rescheduledToId: id(8) },
    { ...base, id: id(8), source: 'import', managementPolicy: 'read_only' },
  ]
}

export async function mockHostBookings(page: Page) {
  await page.route(/\/api\/v1\/bookings\?/, (route) =>
    route.fulfill({ json: { data: sampleBookings(), nextCursor: null } }),
  )
}

export async function mockTeamBookings(page: Page, bulk = false) {
  const hosts = ['Liam Los Angeles', 'Berta Berlin', '陈思远'].map((name, index) => ({
    userId: id(50 + index),
    name,
    timeZone: 'Europe/Berlin',
    isCurrentMember: true,
  }))
  const data = sampleBookings().map((booking, index) => ({
    ...booking,
    isRescheduled: booking.rescheduledToId !== null,
    cancelledAt: booking.status === 'cancelled' ? '2026-11-24T14:00:00Z' : null,
    eventType:
      index === 5 ? null : { id: id(70), title: booking.eventTypeTitle, publicBookingPath: null },
    hosts: hosts.slice(0, index === 7 ? 0 : 1 + (index % 3)),
  })) as unknown as Schemas['TeamAdminBooking'][]
  await page.route(/\/api\/v1\/team\/bookings\?/, (route) =>
    route.fulfill({
      json: {
        data,
        nextCursor: null,
        ...(bulk && { bulkPageToken: 'page-1', bulkPageExpiresAt: '2099-01-01T00:00:00Z' }),
      },
    }),
  )
}

export async function mockApiKeys(page: Page) {
  const key = {
    enabled: true,
    createdAt: '2026-10-01T09:00:00Z',
    expiresAt: null,
    lastRequest: null,
    metadata: { scope: 'full' },
  }
  const apiKeys = [
    { ...key, id: 'key-1', name: 'Claude Desktop', start: 'hm_Ab12' },
    {
      ...key,
      id: 'key-2',
      name: 'Nightly booking export for the reporting warehouse',
      start: 'hm_Cd34',
      expiresAt: '2026-11-02T22:45:00Z',
      lastRequest: '2026-10-28T22:45:00Z',
      metadata: { scope: 'read' },
    },
    {
      ...key,
      id: 'key-3',
      name: 'Old bot',
      start: 'hm_Ef56',
      enabled: false,
      expiresAt: '2099-11-25T22:45:00Z',
      metadata: { scope: 'bookings', organizationId: id(99) },
    },
  ]
  await page.route(/\/api\/auth\/api-key\/list/, (route) =>
    route.fulfill({ json: { apiKeys, total: apiKeys.length } }),
  )
}

/** Schedules, polls, workflows, routing forms, conference accounts and connected apps. */
export async function mockOtherLists(page: Page, organizationId: string) {
  const long = 'Regional onboarding sessions for customers in several time zones'
  const respond = (path: RegExp, json: object) =>
    page.route(path, (route) =>
      route.request().method() === 'GET' ? route.fulfill({ json }) : route.fallback(),
    )
  const week = (hours: { start: string; end: string }[]) => ({
    monday: hours,
    tuesday: hours,
    wednesday: hours,
    thursday: hours,
    friday: hours,
    saturday: [],
    sunday: [],
  })
  const schedule = { createdAt: '2026-10-01T09:00:00Z', updatedAt: '2026-10-01T09:00:00Z' }
  const day = [{ start: '09:00', end: '17:00' }]
  await respond(/\/api\/v1\/schedules(\?|$)/, {
    data: [
      {
        ...schedule,
        id: id(1),
        name: 'Working hours',
        timeZone: 'Europe/Berlin',
        weeklyHours: week(day),
        isDefault: true,
      },
      {
        ...schedule,
        id: id(2),
        name: long,
        timeZone: 'America/Argentina/Buenos_Aires',
        weeklyHours: {
          ...week([
            { start: '08:15', end: '11:45' },
            { start: '13:30', end: '18:45' },
          ]),
          tuesday: day,
          saturday: [{ start: '10:00', end: '12:30' }],
        },
        isDefault: false,
      },
    ],
  })
  const poll = {
    organizationId,
    displayTimeZone: 'America/Argentina/Buenos_Aires',
    deadlineAt: '2099-11-25T22:45:00Z',
  }
  await respond(/\/api\/v1\/meeting-polls(\?|$)/, {
    data: ['open', 'closed', 'scheduled', 'canceled'].map((status, index) => ({
      ...poll,
      id: id(10 + index),
      title: index === 1 ? long : 'Workshop planning',
      status,
    })),
    nextAfter: null,
  })
  await respond(/\/api\/v1\/workflows(\?|$)/, {
    data: [true, false].map((enabled, index) => ({
      id: id(20 + index),
      name: index ? long : 'Reminder a day before',
      enabled,
      revision: 1,
      owner: { kind: 'team', id: organizationId },
      actions: [],
    })),
    nextCursor: null,
  })
  await respond(/\/api\/v1\/routing-forms(\?|$)/, {
    data: ['ok', 'unavailable', 'unknown'].map((health, index) => ({
      id: id(30 + index),
      organizationId,
      title: index === 1 ? long : 'Contact sales',
      slug: index === 1 ? 'regional-onboarding-sessions-for-customers' : 'contact-sales',
      publishedVersionId: id(40),
      health,
    })),
    nextCursor: null,
  })
  await respond(/\/api\/v1\/conference-connections(\?|$)/, {
    zoomEnabled: true,
    zoomMeetingsEnabled: true,
    pendingAttempts: 0,
    maximumConnections: 5,
    data: ['active', 'needs_reauth', 'disconnected'].map((status, index) => ({
      id: id(50 + index),
      provider: 'zoom',
      status,
      mode: index === 1 ? 'identity' : 'meetings',
      displayName: index === 2 ? null : 'Alexandria Montgomery',
      accountEmail: 'alexandria.montgomery@example.org',
      lastError: index === 1 ? 'needs_reauth' : null,
      updatedAt: '2026-11-25T22:45:00Z',
    })),
  })
  await respond(/\/api\/v1\/mcp-oauth\/connections(\?|$)/, {
    data: [
      {
        id: id(60),
        clientName: 'Claude',
        clientId: 'https://claude.example.com/oauth/mcp-client-metadata',
        organizationName: 'FixtureTeam',
        credentialId: null,
        ssoDelegation: null,
      },
      {
        id: id(61),
        clientName: long,
        clientId: '3f1c8a5e7d2b4c6f9e0a1b2c3d4e5f60718293a4b5c6d7e8f9',
        organizationName: 'Personal organization of Alexandria',
        credentialId: null,
        ssoDelegation: null,
      },
    ],
  })
}

export async function mockCalendars(page: Page) {
  const calendar = {
    timeZone: 'America/New_York',
    accessRole: 'owner',
    isPrimary: false,
    checkConflicts: false,
    available: true,
    lastSyncedAt: null,
    syncError: null,
    writebackStatus: null,
    writebackError: null,
  }
  await page.route(/\/api\/v1\/calendar-connections(\?|$)/, (route) =>
    route.fulfill({
      json: {
        data: [
          {
            id: id(80),
            provider: 'google',
            accountEmail: 'alexandria.montgomery@example.org',
            status: 'active',
            lastError: null,
            syncAuthorized: true,
            writeAuthorized: true,
            calendars: [
              {
                ...calendar,
                id: id(81),
                name: 'Work',
                isPrimary: true,
                checkConflicts: true,
                lastSyncedAt: '2026-11-25T22:45:00Z',
              },
              {
                ...calendar,
                id: id(82),
                name: 'Regional onboarding sessions for customers in several time zones',
                checkConflicts: true,
                syncError: 'provider_unavailable',
              },
              { ...calendar, id: id(83), name: 'Public holidays', accessRole: 'reader' },
            ],
          },
        ],
        googleEnabled: true,
        microsoftEnabled: false,
        caldavEnabled: false,
        destinationCalendarId: id(81),
      },
    }),
  )
}

/** The lists behind a page's own link or inside one of its cards. */
export async function mockInnerLists(page: Page, organizationId: string) {
  const long = 'Regional onboarding sessions for customers in several time zones'
  const respond = (path: RegExp, json: object) =>
    page.route(path, (route) =>
      route.request().method() === 'GET' ? route.fulfill({ json }) : route.fallback(),
    )
  await respond(/\/api\/v1\/booking-series(\?|$)/, {
    data: [4, 12].map((count, index) => ({
      seriesId: id(100 + index),
      count,
      timeZone: 'America/Argentina/Buenos_Aires',
      createdAt: '2026-11-25T22:45:00Z',
    })),
    nextAfter: null,
  })
  const run = {
    workflowId: id(20),
    revision: 2,
    trigger: 'before_start',
    dueAt: '2026-11-25T22:45:00Z',
    finishedAt: '2026-11-25T22:46:00Z',
    outcome: 'completed',
    reason: null,
    sent: 1200,
    rejected: 1,
    deliveryUnknown: 1,
    skipped: 0,
  }
  await respond(/\/api\/v1\/workflows\/[^/]+\/runs(\?|$)/, {
    data: [run, { ...run, outcome: 'skipped', reason: 'budget_suppressed', sent: 0 }],
    nextCursor: null,
  })
  const token = {
    createdAt: '2026-10-01T09:00:00Z',
    lastUsedAt: '2026-11-25T22:45:00Z',
    previousValidUntil: null,
    revokedAt: null,
  }
  await respond(/\/api\/v1\/organizations\/[^/]+\/provisioning-tokens(\?|$)/, {
    tokens: [
      { ...token, id: id(110), name: 'Directory' },
      { ...token, id: id(111), name: long, previousValidUntil: '2099-11-25T22:45:00Z' },
      { ...token, id: id(112), name: 'Former directory', revokedAt: '2026-11-25T22:45:00Z' },
    ],
    nextCursor: null,
  })
  const claim = {
    expiresAt: '2026-11-25T22:45:00Z',
    relatedScimUserIds: [],
    renewable: false,
  }
  await respond(/\/api\/v1\/organizations\/[^/]+\/provisioning\/sso-binding(\?|$)/, {
    connectionId: id(120),
    providerId: null,
    revision: 7,
    claims: {
      items: [
        { ...claim, scimUserId: id(121), status: 'completed' },
        {
          ...claim,
          scimUserId: id(122),
          status: 'expired',
          renewable: true,
          claimId: id(123),
          expectedAdmissionRevision: 1,
        },
        {
          ...claim,
          scimUserId: id(124),
          status: 'competing_directory_entries',
          relatedScimUserIds: [id(121), id(122)],
        },
      ],
      providerAvailable: false,
      nextCursor: null,
    },
  })
  const mapping = {
    parentOrganizationId: organizationId,
    childOrganizationId: id(130),
    connectionId: id(120),
  }
  await respond(/\/api\/v1\/scim\/team-mappings(\?|$)/, {
    mappings: [
      { ...mapping, id: id(131), externalId: 'scheduling-team', state: 'suspended' },
      { ...mapping, id: id(132), externalId: long.replaceAll(' ', '-'), state: 'pending' },
    ],
    connectionId: id(120),
    linkGeneration: 0,
  })
  // Both directory cards need capabilities that a fixture without an identity provider lacks.
  await page.route(/\/api\/v1\/(me|instance)$/, async (route) => {
    const response = await route.fetch()
    const body = await response.json()
    await route.fulfill({
      response,
      json: route.request().url().endsWith('/me')
        ? {
            ...body,
            sso: {
              providers: [],
              links: [],
              attempts: [],
              proofs: [],
              requireSso: false,
              ...body.sso,
              scimClaimManagement: true,
            },
          }
        : { ...body, scimResourcesEnabled: true, scimProvisioningEnabled: true },
    })
  })
  const link = {
    organizationId,
    eventTypeId: id(1),
    creatorUserId: id(2),
    creatorDisplayName: 'Alexandria Montgomery-Featherstonehaugh',
    expiresAt: '2099-11-25T22:45:00Z',
    prefill: { name: null, email: null },
    state: 'active',
    bookingId: null,
    usedAt: null,
    revokedAt: null,
    createdAt: '2026-10-01T09:00:00Z',
    updatedAt: '2026-10-01T09:00:00Z',
  }
  await respond(/\/api\/v1\/event-types\/[^/]+\/one-time-links(\?|$)/, {
    data: [
      { ...link, id: id(140) },
      {
        ...link,
        id: id(141),
        prefill: { name: long, email: 'alexandria.montgomery@example.org' },
        expiresAt: null,
      },
      {
        ...link,
        id: id(142),
        prefill: { name: 'Mina Park', email: 'mina@example.com' },
        state: 'used',
        usedAt: '2026-11-25T22:45:00Z',
        bookingId: id(143),
      },
    ],
    nextAfter: null,
  })
}
