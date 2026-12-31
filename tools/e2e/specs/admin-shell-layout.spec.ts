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
    await expect(page.locator('.analytics-date-range').first()).toBeVisible()
    for (const width of [320, 390, 820, 1180]) {
      await page.setViewportSize({ width, height: 900 })
      const { card, inputs } = await page
        .locator('.analytics-date-range')
        .first()
        .evaluate((range) => {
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
      const bounds = await page.locator('.sidebar').evaluate((sidebar) => {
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
        const lines = (node: Node) => {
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
          details: [...element.querySelectorAll('tbody td:nth-child(6)')]
            .filter((cell) => !stacked || cell.querySelector('.audit-details'))
            .map((cell) => cell.getBoundingClientRect().width),
          ids: [...element.querySelectorAll('.audit-id')].map(lines),
          // Every shortened identifier can be copied whole, by a button inside its row.
          uncopyable: [...element.querySelectorAll('.audit-id')].filter((code) => {
            const button = code.parentElement?.querySelector('button')?.getBoundingClientRect()
            const row = code.closest('tr')?.getBoundingClientRect()
            return !button || !row || button.width < 24 || button.right > row.right
          }).length,
          untitled: [...element.querySelectorAll('.audit-id')].filter(
            (code) => code.getAttribute('title') !== code.textContent,
          ).length,
          // The lines of an action, which may only end where one of its words does.
          split: [...element.querySelectorAll('tbody td:nth-child(2) code')]
            .flatMap((code) =>
              [...code.childNodes].filter(
                // An ellipsis can cut a word in two on the same line.
                (node) => node.nodeType === Node.TEXT_NODE && lines(node) > 1,
              ),
            )
            .map((node) => node.textContent),
          tallest: Math.max(
            ...[...element.querySelectorAll('tbody tr')].map(
              (row) => row.getBoundingClientRect().height,
            ),
          ),
          // Events without a key or details, which add lines of their own.
          plain: [...element.querySelectorAll('tbody tr')]
            .slice(0, 2)
            .map((row) => row.getBoundingClientRect().height),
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
      for (const detail of cells.details)
        expect(detail, `${label}: details width`).toBeGreaterThanOrEqual(80)
      expect(cells.stacked, `${label}: a table only with room for its columns`).toBe(width < 1152)
      expect(
        cells.ids.every((count) => count === 1),
        `${label}: identifiers ${cells.ids}`,
      ).toBe(true)
      expect(cells.uncopyable, `${label}: identifiers without a copy button`).toBe(0)
      expect(cells.untitled, `${label}: shortened identifiers without the whole value`).toBe(0)
      expect(cells.split, `${label}: words split`).toEqual([])
      if (cells.stacked)
        expect(cells.tallest, `${label}: event height`).toBeLessThan(
          (withApiKey ? 290 : 190) + (wideText ? 60 : 0),
        )
      if (width === 390) {
        const [short = 0, long = 0] = cells.plain
        // In wide text who did it takes a line of its own as well.
        const extra = wideText ? 25 : 0
        expect(short, `${label}: more than three lines`).toBeLessThanOrEqual(100 + extra)
        // The kind takes a line of its own where a long action leaves too little beside it.
        expect(long, `${label}: more than four lines`).toBeLessThanOrEqual(125 + extra)
        const cut = await table
          .locator('td:nth-child(5) .audit-cell > code')
          .evaluateAll((kinds) =>
            kinds
              .filter((kind) => kind.scrollWidth > kind.clientWidth)
              .map((kind) => kind.textContent),
          )
        expect(cut, `${label}: kinds cut off`).toEqual([])
      }
      if (!cells.stacked) {
        const [actor = 0, target = 0] = await table
          .locator('thead th:nth-child(3), thead th:nth-child(5)')
          .evaluateAll((headings) =>
            headings.map((heading) => heading.getBoundingClientRect().width),
          )
        expect(actor, `${label}: actor column`).toBeGreaterThanOrEqual(128)
        expect(target, `${label}: target column`).toBeGreaterThanOrEqual(128)
      }
      await expectNoSidewaysScroll(page, label)
    }
  }
})

test('phones have one top bar and wider windows only a sidebar', async ({ page, app }) => {
  await app.authorizeTeamSession()
  for (const locale of LOCALES) {
    await page.setViewportSize({ width: 1180, height: 600 })
    await open(page, app, '/app/event-types', locale)
    await expect(page.locator('.row-list')).toBeVisible()
    for (const width of [320, 390, 759, 760, 820, 1180, 1920]) {
      const label = `${locale} at ${width}px`
      await page.setViewportSize({ width, height: 600 })
      const toggle = adminMenuButton(page)
      const space = page.getByRole('button', { name: /^(Switch space|切换空间)/ })
      await expect(toggle, label).toBeVisible({ visible: width < 760 })
      await page.evaluate(() => window.scrollTo(0, 24))
      const sidebar = await page.locator('.sidebar').boundingBox()
      const main = await page.getByRole('main').boundingBox()
      const switcher = await space.boundingBox()
      if (!sidebar || !main || !switcher) throw new Error(`The shell is not laid out: ${label}`)
      expect(sidebar.y, label).toBe(0)
      expect(sidebar.x, label).toBe(0)
      if (width < 760) {
        const menu = await toggle.boundingBox()
        const title = await page.locator('.topbar-title').boundingBox()
        if (!menu || !title) throw new Error(`The top bar is incomplete: ${label}`)
        expect(sidebar.height, label).toBe(52)
        expect(sidebar.width, label).toBe(width)
        expect(main.y + (await page.evaluate(() => scrollY)), label).toBe(52)
        expect(menu.x + menu.width, label).toBeLessThanOrEqual(title.x)
        expect(title.x + title.width, label).toBeLessThanOrEqual(switcher.x)
        for (const { y, height } of [menu, switcher]) {
          expect(height, label).toBeGreaterThanOrEqual(44)
          expect(y, label).toBeGreaterThanOrEqual(0)
          expect(y + height, label).toBeLessThanOrEqual(52)
        }
      } else {
        expect(sidebar.width, label).toBe(216)
        expect(Math.abs(sidebar.height - 600), label).toBeLessThanOrEqual(1)
        expect(main.x, label).toBeGreaterThanOrEqual(216)
        expect(main.y + (await page.evaluate(() => scrollY)), label).toBe(0)
      }
      await expectNoSidewaysScroll(page, label)
      await space.click()
      const popup = await page.locator('.space-popup').boundingBox()
      if (!popup) throw new Error(`The space menu is not laid out: ${label}`)
      expect(popup.y, `${label}: space menu`).toBeGreaterThanOrEqual(switcher.y + switcher.height)
      expect(popup.x, `${label}: space menu`).toBeGreaterThanOrEqual(0)
      expect(popup.x + popup.width, `${label}: space menu`).toBeLessThanOrEqual(width)
      await expectNoSidewaysScroll(page, `${label}: space menu`)
      await page.keyboard.press('Escape')
    }
  }
})

test('every destination is listed for each space and role', async ({ page, app }) => {
  const personal = [
    ['event-types', 'availability', 'bookings', 'meeting-polls', 'routing-forms', 'workflows'],
    ['calendars', 'conferences', 'api-keys', 'connected-apps'],
  ]
  // A personal space has no Team heading: these follow a separator in the first group.
  const shared = ['analytics', 'audit-log']
  const owner = [
    personal[0],
    ['team/bookings', 'analytics', 'team/members', 'team/settings', 'audit-log'],
    personal[1],
  ]
  const member = [
    ['event-types', 'availability', 'bookings'],
    ['analytics', 'team/members', 'team/settings'],
    personal[1],
  ]
  for (const [space, groups] of [
    ['personal', [[...(personal[0] ?? []), ...shared], personal[1]]],
    ['owner', owner],
    ['member', member],
  ] as const) {
    if (space === 'personal') await app.auditSignIn(true)
    else await app.authorizeTeamSession(space)
    for (const width of [390, 820]) {
      await page.setViewportSize({ width, height: 900 })
      await open(page, app, '/app/event-types', 'en')
      if (width < 760) {
        await adminMenuButton(page).click()
        await page.getByRole('button', { name: 'Integrations', exact: true }).click()
      }
      const nav = page.getByRole('navigation', { name: 'Main', exact: true })
      await expect
        .poll(
          () =>
            nav
              .locator('.nav-group')
              .evaluateAll((elements) =>
                elements.map((element) =>
                  [...element.querySelectorAll('a')]
                    .filter((link) => link.getClientRects().length > 0)
                    .map((link) => link.getAttribute('href')),
                ),
              ),
          { message: `${space} at ${width}px` },
        )
        .toEqual(groups.map((group) => group?.map((path) => `/app/${path}`)))
      await expect(nav.locator('.nav-heading', { hasText: /^Team$/ })).toHaveCount(
        space === 'personal' ? 0 : 1,
      )
      const separated = nav.locator('.nav-group ul + ul')
      await expect(separated).toHaveCount(space === 'personal' ? 1 : 0)
      if (space === 'personal') {
        await expect(separated.getByRole('link')).toHaveCount(shared.length)
        await expect(separated).toHaveCSS('border-top-width', '1px')
      }
      await accountMenuButton(page).click()
      await accountMenuPanel(page).getByRole('link', { name: 'Personal settings' }).click()
      await expect(page).toHaveURL(/\/app\/settings$/)
      await expect(page.getByRole('main')).toBeFocused()
    }
  }
})

test('the sidebar comes between the skip link and the page in the keyboard order', async ({
  page,
  app,
}) => {
  await app.authorizeTeamSession()
  await page.setViewportSize({ width: 1180, height: 600 })
  await open(page, app, '/app/event-types', 'en')
  const links = page.getByRole('navigation', { name: 'Main', exact: true }).getByRole('link')
  await expect(links).toHaveCount(15)
  await page.keyboard.press('Tab')
  await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.getByRole('button', { name: /^Switch space/ })).toBeFocused()
  for (let index = 0; index < 15; index++) {
    await page.keyboard.press('Tab')
    await expect(links.nth(index)).toBeFocused()
    // The fade over the list's end must not cover the focused link.
    const clear = await links.nth(index).evaluate((link) => {
      const nav = link.closest('nav') as HTMLElement
      return nav.getBoundingClientRect().bottom - link.getBoundingClientRect().bottom
    })
    expect(clear, `link ${index}`).toBeGreaterThanOrEqual(24)
  }
  await page.keyboard.press('Tab')
  await expect(accountMenuButton(page)).toBeFocused()
  await page.keyboard.press('Tab')
  await expect
    .poll(() => page.getByRole('main').evaluate((main) => main.contains(document.activeElement)))
    .toBe(true)
})

test('long names and widened text stay inside the sidebar and the drawer', async ({
  page,
  app,
}) => {
  await app.authorizeTeamSession()
  // Fonts differ between systems, so each case also runs with its text widened.
  for (const { locale, wideText } of LOCALES.flatMap((locale) =>
    [false, true].map((wideText) => ({ locale, wideText })),
  )) {
    await page.setViewportSize({ width: 1180, height: 900 })
    await open(page, app, '/app/event-types', locale)
    await expect(
      page.getByRole('link', { name: /^(Team bookings|团队预约)$/, exact: true }),
    ).toBeVisible()
    if (wideText) await widenText(page)
    for (const width of [390, 760, 820, 1180]) {
      await page.setViewportSize({ width, height: 900 })
      const label = `${locale} at ${width}px${wideText ? ' in wide text' : ''}`
      if (width < 760) {
        await adminMenuButton(page).click()
        await page.getByRole('button', { name: /^(Integrations|集成)$/ }).click()
      }
      await accountMenuButton(page).click()
      await expect(accountMenuPanel(page)).toBeVisible()
      const problems = await page.locator('.sidebar').evaluate((sidebar, compact) => {
        const problems: string[] = []
        const name = sidebar.querySelector('.space-trigger .space-name') as HTMLElement
        name.textContent = 'International Research and Customer Success Team'
        for (const email of sidebar.querySelectorAll('.account-label, .account-email'))
          email.textContent = `${'long-synthetic-name'.repeat(3)}@hourmere.invalid`
        const frame = (compact ? sidebar.querySelector('.sidebar-inner') : sidebar) as HTMLElement
        const { left, right } = frame.getBoundingClientRect()
        const single = [...sidebar.querySelectorAll('.account-label, .account-email')]
        if (!compact) single.push(name, sidebar.querySelector('.space-role') as Element)
        for (const element of single) {
          const { height } = element.getBoundingClientRect()
          const style = getComputedStyle(element)
          if (style.textOverflow !== 'ellipsis' || height > Number.parseFloat(style.fontSize) * 2)
            problems.push(`${element.className} does not truncate`)
        }
        if (frame.scrollWidth > frame.clientWidth) problems.push('the frame overflows')
        for (const element of frame.querySelectorAll<HTMLElement>('a, button, p, select')) {
          if (!element.getClientRects().length) continue
          const box = element.getBoundingClientRect()
          const text = element.textContent?.trim() ?? ''
          if (box.left < left || box.right > right) problems.push(`${text} leaves the frame`)
          if (element.matches('.account-email, select')) continue
          if (element.scrollWidth > element.clientWidth) problems.push(`${text} overflows`)
          if (!element.matches('a, .nav-heading, .integration-toggle')) continue
          // A label may wrap between its words but never inside one.
          const node = [...element.childNodes].find((child) => child.nodeType === Node.TEXT_NODE)
          for (const word of node?.textContent?.matchAll(/[A-Za-z]+/g) ?? []) {
            const range = document.createRange()
            range.setStart(node as Node, word.index)
            range.setEnd(node as Node, word.index + word[0].length)
            if (new Set([...range.getClientRects()].map(({ top }) => Math.round(top))).size > 1)
              problems.push(`${text} breaks inside a word`)
          }
        }
        return problems
      }, width < 760)
      expect(problems, label).toEqual([])
      await expectNoSidewaysScroll(page, label)
      await page.keyboard.press('Escape')
      if (width < 760) await page.keyboard.press('Escape')
    }
  }
})

test('an optional date can be emptied without a keyboard', async ({ page, app }) => {
  await app.authorizeTeamSession()
  for (const locale of LOCALES) {
    await open(page, app, '/app/audit-log', locale)
    const field = page.locator('#audit-start')
    const clear = page.locator('.date-clear button')
    await expect(field).toBeVisible()
    await expect(clear).toHaveCount(0)
    await field.fill('2026-12-31')
    await expect(clear).toHaveAccessibleName(locale === 'en' ? 'Clear Start date' : '清除开始日期')
    for (const wide of [false, true]) {
      if (wide) await widenText(page)
      for (const width of [320, 390, 820, 1180]) {
        await page.setViewportSize({ width, height: 900 })
        const label = `${locale} at ${width}px${wide ? ' in wide text' : ''}`
        const [input, button, card] = [
          await field.boundingBox(),
          await clear.boundingBox(),
          await page.locator('.analytics-filters').boundingBox(),
        ]
        if (!input || !button || !card) throw new Error(`The date is not drawn: ${label}`)
        expect(button.width, label).toBeGreaterThanOrEqual(44)
        expect(button.height, label).toBeGreaterThanOrEqual(44)
        expect(button.x, label).toBeGreaterThanOrEqual(input.x + input.width)
        expect(button.x + button.width, label).toBeLessThanOrEqual(card.x + card.width)
        expect(Math.abs(button.y + button.height / 2 - input.y - input.height / 2)).toBeLessThan(2)
        await expectNoSidewaysScroll(page, label)
      }
    }
    await clear.click()
    await expect(field).toHaveValue('')
  }
})

test('an audit identifier is copied from a finger-sized target', async ({ page, app }) => {
  await app.authorizeTeamSession()
  // An API key adds a second identifier right below the first, so their targets share an edge.
  await mockAuditEvents(page, false)
  for (const locale of LOCALES) {
    await open(page, app, '/app/audit-log', locale)
    const table = page.locator('.table-audit-log')
    await expect(table.locator('tbody tr')).toHaveCount(2)
    for (const wide of [false, true]) {
      if (wide) await widenText(page)
      for (const width of [390, 820]) {
        await page.setViewportSize({ width, height: 900 })
        // Coming from a tablet the navigation covers the page until it has become a closed drawer.
        await expect(page.locator('.sidenav')).toBeVisible({ visible: width >= 760 })
        const targets = await table.evaluate((element) => {
          element.scrollIntoView({ block: 'center' })
          return [...element.querySelectorAll('.audit-copyable button')].map((button) => {
            const box = button.getBoundingClientRect()
            const layer = getComputedStyle(button, '::after')
            const x = box.left + box.width / 2
            const y = box.top + box.height / 2
            const hits = (at: number) => button.contains(document.elementFromPoint(at, y))
            return {
              drawn: box.width,
              target: [layer.width, layer.height],
              // Neither the actor filter nor anything else beside it covers its edges.
              free: hits(x - 21) && hits(x + 21),
            }
          })
        })
        const label = `${locale} at ${width}px${wide ? ' in wide text' : ''}`
        expect(targets.length, label).toBe(4)
        for (const target of targets)
          expect(target, label).toEqual({ drawn: 24, target: ['44px', '44px'], free: true })
      }
    }
  }
})
