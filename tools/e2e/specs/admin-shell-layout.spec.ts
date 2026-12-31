import type { Page } from '@playwright/test'
import { accountMenuButton, accountMenuPanel } from '../account-menu.ts'
import { adminMenuButton } from '../admin-menu.ts'
import type { FixtureApp } from '../fixtures.ts'
import { expect, test } from '../fixtures.ts'
import { widenText } from '../wide-text.ts'

const LOCALES = ['en', 'zh-CN'] as const

test.beforeEach(({ page: _page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'The checks set their own viewport widths')
})

async function open(page: Page, app: FixtureApp, path: string, locale: string) {
  await page
    .context()
    .addCookies([{ name: 'hourmere-language', value: locale, url: app.url, sameSite: 'Lax' }])
  await page.goto(app.url + path)
  await expect(page.locator('html')).toHaveAttribute('lang', locale)
}

async function expectNoSidewaysScroll(page: Page, label: string) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    ),
    label,
  ).toBe(true)
}

async function mockAuditEvents(page: Page, withApiKey: boolean) {
  const event = (id: string, action: string, credential: object, details: object) => ({
    id,
    occurredAt: '2026-12-22T21:59:05.123456Z',
    action,
    actor: { type: 'user', id: 'daab32c1-d032-4d6d-ab8c-1e232d22a29e' },
    credential: {
      type: 'session',
      apiKeyId: null,
      apiKeyScope: null,
      oauthClientId: null,
      oauthGrantId: null,
      ...credential,
    },
    target: { type: 'event_type', id: '01a2a17a-5bc8-7439-b53e-6db3b10a2397' },
    details,
    requestId: `request-${id}`,
  })
  const data = [
    event('3', 'booking.cancelled', {}, {}),
    event('2', 'event_type.round_robin_activated', { type: 'none' }, {}),
  ]
  if (withApiKey)
    data.push(
      event(
        '1',
        'api_key.created',
        { type: 'api_key', apiKeyId: '01a2a17b-2969-7ccb-b610-d19a15e8958a', apiKeyScope: 'full' },
        { name: 'Deploy bot', scopes: ['read', 'write'] },
      ),
    )
  await page.unroute('**/api/v1/audit-events*')
  await page.route('**/api/v1/audit-events*', (route) =>
    route.fulfill({ json: { data, nextCursor: null } }),
  )
  return data.length
}

test('date ranges stay inside their card at every width', async ({ page, app }) => {
  await app.authorizeHost()
  for (const path of ['/app/analytics', '/app/audit-log']) {
    await open(page, app, path, 'en')
    await expect(page.locator('.analytics-date-range')).toBeVisible()
    for (const width of [320, 390, 820, 1180]) {
      await page.setViewportSize({ width, height: 900 })
      const { card, inputs } = await page.locator('.analytics-date-range').evaluate((range) => {
        const form = range.closest('form') as HTMLElement
        const style = getComputedStyle(form)
        const box = form.getBoundingClientRect()
        const inputs = [...range.querySelectorAll<HTMLInputElement>('input[type="date"]')]
        // iOS Safari sizes natively styled date inputs as content-box whatever the author
        // asks for (WebKit's RenderThemeIOS). Chromium does not, so apply that rule here.
        for (const input of inputs)
          if (getComputedStyle(input).appearance !== 'none') input.style.boxSizing = 'content-box'
        return {
          card: {
            contentLeft:
              box.left +
              Number.parseFloat(style.borderLeftWidth) +
              Number.parseFloat(style.paddingLeft),
            contentRight:
              box.right -
              Number.parseFloat(style.borderRightWidth) -
              Number.parseFloat(style.paddingRight),
          },
          inputs: inputs.map((input) => {
            const { left, right, top, bottom } = input.getBoundingClientRect()
            return { left, right, top, bottom }
          }),
        }
      })
      const label = `${path} at ${width}px`
      expect(inputs, label).toHaveLength(2)
      for (const input of inputs) {
        expect(input.left, label).toBeGreaterThanOrEqual(card.contentLeft - 0.5)
        expect(input.right, label).toBeLessThanOrEqual(card.contentRight + 0.5)
      }
      const [start, end] = inputs as [(typeof inputs)[number], (typeof inputs)[number]]
      if (end.top < start.bottom)
        expect(end.left - start.right, `${label}: gap`).toBeGreaterThanOrEqual(8)
      await expectNoSidewaysScroll(page, label)
    }
  }
})

test.describe('single date and time fields', () => {
  test.use({ slotSnippets: true })

  test('stay inside their card at every width', async ({ page, app }) => {
    test.slow()
    await app.authorizeTeamSession()
    const list = async (path: string) =>
      (
        (await (await page.request.get(`${app.url}/api/v1/${path}`)).json()) as {
          data: { id: string; schedulingType?: string }[]
        }
      ).data
    const schedule = (await list('schedules'))[0]
    const event = (await list('event-types')).find((item) => item.schedulingType === 'round_robin')
    if (!schedule || !event) throw new Error('The fixture has no schedule or event type')
    const cases = [
      { path: '/app/meeting-polls/new', count: 2 },
      { path: '/app/availability/troubleshoot', count: 1 },
      {
        path: `/app/availability/${schedule.id}`,
        button: { en: 'Add a date override', 'zh-CN': '添加特定日期安排' },
        // The weekly hours and the new override each add a pair of times.
        count: 4,
      },
      {
        path: `/app/event-types/${event.id}`,
        button: { en: 'Pick open times', 'zh-CN': '挑选可约时间' },
        count: 1,
      },
    ]
    for (const { path, button, count } of cases)
      for (const locale of LOCALES) {
        await open(page, app, path, locale)
        if (button) await page.getByRole('button', { name: button[locale], exact: true }).click()
        const fields = page.locator(
          'input:is([type="date"], [type="datetime-local"], [type="time"])',
        )
        await expect.poll(() => fields.count()).toBeGreaterThanOrEqual(count)
        for (const wideText of [false, true]) {
          if (wideText) await widenText(page)
          for (const width of [320, 390, 820, 1180]) {
            await page.setViewportSize({ width, height: 900 })
            const label = `${path} ${locale} at ${width}px${wideText ? ' in wide text' : ''}`
            const problems = await fields.evaluateAll((inputs) =>
              (inputs as HTMLInputElement[]).flatMap((input) => {
                // As above: iOS Safari's sizing of natively styled date and time inputs.
                if (getComputedStyle(input).appearance !== 'none')
                  input.style.boxSizing = 'content-box'
                const card = input.closest('.panel') as HTMLElement
                const box = card.getBoundingClientRect()
                const { left, right, height } = input.getBoundingClientRect()
                const padding = Number.parseFloat(getComputedStyle(card).paddingRight)
                return left >= box.left && right <= box.right - padding + 0.5 && height === 40
                  ? []
                  : [`${input.type} ${input.id}: ${left}–${right} of ${box.right}, ${height} high`]
              }),
            )
            expect(problems, label).toEqual([])
            await expectNoSidewaysScroll(page, label)
          }
        }
      }
  })
})

test('desktop navigation scrolls above the account button and fills the window', async ({
  page,
  app,
}) => {
  await app.authorizeHost()
  await page.setViewportSize({ width: 1180, height: 900 })
  for (const locale of LOCALES) {
    await open(page, app, '/app/analytics', locale)
    const account = accountMenuButton(page)
    await expect(account).toBeVisible()
    // A shorter window makes sure that the list has to scroll.
    for (const height of [900, 600]) {
      await page.setViewportSize({ width: 1180, height })
      await page.evaluate(() => window.scrollTo(0, 200))
      const bounds = await page.locator('.sidebar-inner').evaluate((sidebar) => {
        const nav = sidebar.querySelector('nav') as HTMLElement
        const button = sidebar.querySelector('.account-toggle') as HTMLElement
        nav.scrollTop = nav.scrollHeight
        const links = [...nav.querySelectorAll('a')].filter((link) => link.getClientRects().length)
        return {
          navBottom: nav.getBoundingClientRect().bottom,
          accountTop: button.getBoundingClientRect().top,
          lastBottom: Math.max(...links.map((link) => link.getBoundingClientRect().bottom)),
          sidebarBottom: sidebar.getBoundingClientRect().bottom,
        }
      })
      const label = `${locale} at ${height}px`
      expect(bounds.navBottom, label).toBeLessThanOrEqual(bounds.accountTop)
      // Scroll positions snap to whole pixels, so a fractional row height can leave a remainder.
      expect(bounds.lastBottom, label).toBeLessThanOrEqual(bounds.navBottom + 1)
      expect(Math.abs(bounds.sidebarBottom - height), label).toBeLessThanOrEqual(1)
    }
  }
})

test('the account menu keeps a long email on one line', async ({ page, app }) => {
  await app.authorizeHost()
  await page.setViewportSize({ width: 1180, height: 900 })
  await open(page, app, '/app/analytics', 'en')
  await accountMenuButton(page).click()
  const email = accountMenuPanel(page).locator('.account-email')
  await expect(email).toHaveText(/@/)
  const { height, lineHeight, overflow } = await email.evaluate((element) => {
    element.textContent = `${'long-synthetic-name'.repeat(3)}@hourmere.invalid`
    const style = getComputedStyle(element)
    return {
      height: element.getBoundingClientRect().height,
      lineHeight: Number.parseFloat(style.lineHeight),
      overflow: style.textOverflow,
    }
  })
  expect(height).toBeLessThan(lineHeight * 1.5)
  expect(overflow).toBe('ellipsis')
})

test('audit log headers and short values never wrap per character', async ({ page, app }) => {
  await app.authorizeHost()
  // Short rows leave the last columns narrowest; an API key row adds long values to them.
  // Fonts differ between systems, so each case also runs with its text widened.
  const cases = LOCALES.flatMap((locale) =>
    [false, true].flatMap((withApiKey) =>
      [false, true].map((wideText) => ({ locale, withApiKey, wideText })),
    ),
  )
  for (const { locale, withApiKey, wideText } of cases) {
    const count = await mockAuditEvents(page, withApiKey)
    await open(page, app, '/app/audit-log', locale)
    const table = page.locator('.table-audit-log')
    await expect(table.locator('tbody tr')).toHaveCount(count)
    if (wideText) await widenText(page)
    // 1164px is the narrowest window that keeps the table's columns.
    for (const width of [390, 700, 820, 880, 960, 1164, 1180, 1440]) {
      await page.setViewportSize({ width, height: 900 })
      const label = `${locale} at ${width}px${withApiKey ? ' with an API key' : ''}${wideText ? ' in wide text' : ''}`
      const cells = await table.evaluate((element) => {
        const lines = (node: Element) => {
          const range = document.createRange()
          range.selectNodeContents(node)
          return new Set([...range.getClientRects()].map(({ top }) => Math.round(top))).size
        }
        const stacked = getComputedStyle(element).display === 'block'
        return {
          stacked,
          headers: stacked ? [] : [...element.querySelectorAll('thead th')].map(lines),
          credentials: [
            ...element.querySelectorAll('tbody td:nth-child(4) .audit-cell > span:first-child'),
          ].map(lines),
          details: [...element.querySelectorAll('tbody td:nth-child(6)')].map(
            (cell) => cell.getBoundingClientRect().width,
          ),
        }
      })
      expect(
        cells.headers.every((count) => count === 1),
        `${label}: headers ${cells.headers}`,
      ).toBe(true)
      expect(
        cells.credentials.every((count) => count === 1),
        `${label}: credentials ${cells.credentials}`,
      ).toBe(true)
      expect(Math.min(...cells.details), `${label}: details width`).toBeGreaterThanOrEqual(80)
      await expectNoSidewaysScroll(page, label)
    }
  }
})

test('the compact header scrolls away without cutting through the navigation row', async ({
  page,
  app,
}) => {
  await app.authorizeHost()
  for (const width of [640, 820, 959]) {
    await page.setViewportSize({ width, height: 600 })
    await open(page, app, '/app/event-types', 'zh-CN')
    await expect(adminMenuButton(page)).toBeVisible()
    await expect(page.locator('.table-event-types')).toBeVisible()
    await page.evaluate(() => window.scrollTo(0, 24))
    expect(await page.evaluate(() => window.scrollY)).toBe(24)
    const header = await page.locator('.topbar').boundingBox()
    const toggle = await adminMenuButton(page).boundingBox()
    if (!header || !toggle) throw new Error('The compact header is not laid out')
    expect(header.y + header.height, `${width}px`).toBeLessThanOrEqual(toggle.y)
  }
})
