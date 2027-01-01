import type { Locator, Page } from '@playwright/test'
import type { FixtureApp } from './fixtures.ts'

/** The fixture host's own short link, which fits the list and the editor preview whole. */
export const SHORT_BOOKING_SLUG = 'call'

/** Near the 64-character slug limit: a nowrap path this long must not size its column. */
export const LONG_BOOKING_SLUG = 'paused-very-long-slug-for-the-booking-link-truncation-check-r3'
// A realistic long handle within the API's 40-character limit.
export const LONG_BOOKING_HANDLE = 'alexandria-review-very-long-host-handle'

/** Gives the audit event type the long slug through the API, as a signed-in host would. */
export async function setLongBookingSlug(page: Page, app: FixtureApp): Promise<void> {
  const state = await app.auditState()
  await app.auditSignIn(true)
  const response = await page.request.patch(`${app.url}/api/v1/event-types/${state.eventTypeId}`, {
    headers: { origin: app.url, 'X-Expected-Organization-Id': state.organizationId },
    data: { slug: LONG_BOOKING_SLUG },
  })
  if (response.status() !== 200) throw new Error('Could not give the audit event type a long slug')
}

/** Gives both list and editor previews a realistic long handle and slug. */
export async function setLongBookingPath(page: Page, app: FixtureApp): Promise<void> {
  await setLongBookingSlug(page, app)
  const profileResponse = await page.request.get(`${app.url}/api/v1/profile`)
  if (profileResponse.status() !== 200) throw new Error('Could not read the audit host profile')
  const profile = (await profileResponse.json()) as { timeZone: string; locale: string }
  const response = await page.request.put(`${app.url}/api/v1/profile`, {
    headers: { origin: app.url },
    data: { handle: LONG_BOOKING_HANDLE, timeZone: profile.timeZone, locale: profile.locale },
  })
  if (response.status() !== 200) throw new Error('Could not give the audit host a long handle')
}

/** Sets a long handle and slug, then reloads the open event-types list. */
export async function useLongBookingSlug(page: Page, app: FixtureApp): Promise<void> {
  await setLongBookingPath(page, app)
  await page.reload()
  await page.locator('.booking-link a').filter({ hasText: LONG_BOOKING_SLUG }).waitFor()
}

export interface EventRowGeometry {
  height: number
  titleLines: number
  /** The switch, copy, edit and menu buttons that are drawn, in order. */
  controls: number
  /** Every control's middle is at the same height, and the row's own middle. */
  controlsAligned: boolean
  /** Controls are apart from the text and from each other. */
  overlap: boolean
  /** Names, details, pills and notes stay within the text side of the row. */
  textInside: boolean
  linkLines: number
  handleOverflow: boolean
  slugOverflow: boolean
  slugStartVisible: boolean
  fullUrlTitle: boolean
  /** The passing check's words are drawn, rather than only exposed to assistive technology. */
  stateDrawn: boolean
  documentOverflow: boolean
}

export interface BookingLinkPreviewGeometry {
  lines: number
  handleOverflow: boolean
  slugOverflow: boolean
  /** Preview width neither segment uses: a clipped handle must fill what the slug leaves. */
  unusedPathWidth: number
  slugStartVisible: boolean
  ellipsis: string
  fullUrlTitle: boolean
  documentFits: boolean
}

/** Measures the editor's booking-link preview: its handle and slug segments and their clipping. */
export function measureBookingLinkPreview(preview: Locator): Promise<BookingLinkPreviewGeometry> {
  return preview.evaluate((node) => {
    const handle = node.querySelector<HTMLElement>('.booking-link-handle')
    const slug = node.querySelector<HTMLElement>('.booking-link-slug')
    if (!handle?.firstChild || !slug?.firstChild) throw new Error('Preview path missing')
    // Firefox and WebKit can round scrollWidth up and clientWidth down on a fractional box,
    // so a whole segment may read 1px over; a clipped one is over by at least a cell.
    const clips = (segment: HTMLElement) => segment.scrollWidth > segment.clientWidth + 1
    // Each segment's own text rows: the two flex items' boxes can differ by a subpixel.
    const lines = (segment: HTMLElement) => {
      const range = document.createRange()
      range.selectNodeContents(segment)
      return new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size
    }
    const start = document.createRange()
    start.setStart(slug.firstChild, 0)
    start.setEnd(slug.firstChild, Math.min(7, slug.firstChild.textContent?.length ?? 0))
    const slugRect = slug.getBoundingClientRect()
    const startRect = start.getBoundingClientRect()
    const previewRect = node.getBoundingClientRect()
    const style = getComputedStyle(node)
    const contentWidth =
      previewRect.width -
      ['paddingLeft', 'paddingRight', 'borderLeftWidth', 'borderRightWidth'].reduce(
        (sum, property) => sum + Number.parseFloat(style[property as 'paddingLeft']),
        0,
      )
    return {
      lines: Math.max(lines(handle), lines(slug)),
      handleOverflow: clips(handle),
      slugOverflow: clips(slug),
      unusedPathWidth: contentWidth - handle.getBoundingClientRect().width - slugRect.width,
      slugStartVisible:
        startRect.width > 0 &&
        startRect.left >= Math.max(slugRect.left, previewRect.left) - 1 &&
        startRect.right <= Math.min(slugRect.right, previewRect.right) + 1,
      ellipsis: getComputedStyle(slug).textOverflow,
      fullUrlTitle: node.getAttribute('title') === `${window.location.origin}${node.textContent}`,
      documentFits: document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    }
  })
}

/** Finds the event-types row whose booking link ends in `/slug`. */
export function eventRow(page: Page, slug: string): Locator {
  return page.locator('.row-list > .row').filter({
    has: page.locator('.booking-link-slug').getByText(`/${slug}`, { exact: true }),
  })
}

export function measureEventRow(row: Locator): Promise<EventRowGeometry> {
  return row.evaluate((node) => {
    const find = <E extends HTMLElement>(selector: string) => {
      const element = node.querySelector<E>(selector)
      if (!element) throw new Error(`Event row is missing ${selector}`)
      return element
    }
    const lines = (element: Node) => {
      const range = document.createRange()
      range.selectNodeContents(element)
      return new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size
    }
    const box = node.getBoundingClientRect()
    const body = find('.row-body').getBoundingClientRect()
    const controls = [...node.querySelectorAll<HTMLElement>('.row-actions :is(button, a)')]
      .filter((control) => control.getClientRects().length > 0)
      .map((control) => control.getBoundingClientRect())
    const middle = (rect: DOMRect) => rect.top + rect.height / 2
    const link = find<HTMLAnchorElement>('.booking-link-path')
    const handle = find('.booking-link-handle')
    const slug = find('.booking-link-slug')
    if (!slug.firstChild) throw new Error('Event row slug is empty')
    // A visible first character alone is too weak: reserve enough width to identify the slug.
    const start = document.createRange()
    start.setStart(slug.firstChild, 0)
    start.setEnd(slug.firstChild, Math.min(5, slug.firstChild.textContent?.length ?? 0))
    const startRect = start.getBoundingClientRect()
    const slugRect = slug.getBoundingClientRect()
    const state = node.querySelector('.row-meta > .badge-success')
    return {
      height: box.height,
      titleLines: lines(find('.row-name')),
      controls: controls.length,
      controlsAligned: controls.every((rect) => Math.abs(middle(rect) - middle(box)) <= 1.5),
      textInside: [
        ...node.querySelectorAll('.row-name, .row-meta > *, .row-note > *, .row-note li, .badge'),
      ]
        .filter(
          (part) => part.getClientRects().length && getComputedStyle(part).clipPath === 'none',
        )
        .map((part) => part.getBoundingClientRect())
        .every((rect) => rect.left >= body.left - 1 && rect.right <= body.right + 1),
      overlap: controls.some(
        (rect, index) => rect.left < (controls[index - 1]?.right ?? body.right) - 0.5,
      ),
      linkLines: lines(slug),
      handleOverflow: handle.scrollWidth > handle.clientWidth + 1,
      slugOverflow: slug.scrollWidth > slug.clientWidth + 1,
      slugStartVisible: startRect.width > 0 && startRect.right <= slugRect.right + 1,
      fullUrlTitle: link.title === link.href,
      stateDrawn: Boolean(state && getComputedStyle(state).clipPath === 'none'),
      documentOverflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
    }
  })
}

/**
 * Replaces the list with one row for each state it can show: passing, needing attention,
 * switched off and unlisted, unchecked, and an inactive pool with a long title.
 */
export async function mockEventRowStates(page: Page, chinese: boolean): Promise<string[]> {
  const id = (index: number) => `e0000000-0000-7000-8000-00000000000${index}`
  const rows = [
    { title: chinese ? '团队验收' : 'Team review', slug: 'team-review' },
    { title: chinese ? '售后回访' : 'Follow-up call', slug: 'follow-up' },
    {
      title: chinese ? '入职沟通' : 'Onboarding',
      slug: 'onboarding',
      isActive: false,
      isHidden: true,
      allowedDurationsMinutes: [15, 30],
    },
    { title: chinese ? '未检查' : 'Unchecked', slug: 'unchecked' },
    {
      title: chinese
        ? '跨地区产品设计与项目协作讨论：这是一段用于检查窄屏换行的中文活动标题'
        : 'Quarterly cross-regional product design and project collaboration planning',
      slug: LONG_BOOKING_SLUG,
      schedulingType: 'round_robin',
    },
  ]
  await page.route('**/api/v1/event-types', async (route) => {
    const response = await route.fetch()
    const body = await response.json()
    const data = rows.map((row, index) => ({ ...body.data[0], id: id(index), ...row }))
    await route.fulfill({ response, json: { ...body, data } })
  })
  await page.route('**/api/v1/readiness/self*', async (route) => {
    const response = await route.fetch()
    const body = await response.json()
    const passing = body.eventTypes.data[0]
    const states: object[] = [
      {},
      {
        summary: 'configuration_blocked',
        signals: [
          {
            ...passing.signals[0],
            state: 'configuration_blocker',
            reasonCode: 'default_schedule_required',
            fixKind: 'self_availability',
          },
        ],
      },
      { summary: 'disabled', enablement: 'disabled' },
      { summary: 'not_checked' },
      {},
    ]
    body.eventTypes.data = states.map((state, index) => ({
      ...passing,
      subject: { ...passing.subject, id: id(index) },
      ...state,
    }))
    body.eventTypes.nextCursor = null
    await route.fulfill({ response, json: body })
  })
  return rows.map((row) => row.slug)
}

/** The app's content security policy blocks style elements, but not constructed sheets. */
export async function widenText(page: Page): Promise<void> {
  await page.evaluate(() => {
    const sheet = new CSSStyleSheet()
    sheet.replaceSync('* { letter-spacing: 0.1em !important }')
    document.adoptedStyleSheets.push(sheet)
  })
}
