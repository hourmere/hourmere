import { expect, test } from '../fixtures.ts'
import {
  expectCompactRows,
  mockApiKeys,
  mockCalendars,
  mockHostBookings,
  mockInnerLists,
  mockOtherLists,
  mockTeamBookings,
  openInLocale,
  ROW_WIDTHS,
} from '../record-rows.ts'
import { widenText } from '../wide-text.ts'

const LOCALES = ['en', 'zh-CN'] as const

test.beforeEach(({ page: _page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop', 'The checks set their own viewport widths')
})

for (const locale of LOCALES) {
  test(`bookings are compact rows with whole dates and times ${locale}`, async ({ page, app }) => {
    await app.authorizeTeamSession()
    await mockHostBookings(page)
    await mockTeamBookings(page, true)
    await openInLocale(page, app, '/app/bookings', locale)
    const list = page.locator('.row-list')
    await expect(list.locator('.row')).toHaveCount(8)
    await expectCompactRows(page, list, { 390: 140, 820: 112, 1180: 92 }, `bookings ${locale}`)

    await page.setViewportSize({ width: 820, height: 900 })
    await openInLocale(page, app, '/app/team/bookings?tab=all', locale)
    await page
      .getByRole('button', { name: /^(Select bookings to cancel|选择要取消的预约)$/ })
      .click()
    await expect(list.getByRole('checkbox')).toHaveCount(3)
    await expectCompactRows(page, list, { 390: 150, 820: 112, 1180: 92 }, `team bookings ${locale}`)
  })

  test(`API keys are compact rows, also while one is being revoked ${locale}`, async ({
    page,
    app,
  }) => {
    await app.authorizeTeamSession()
    await mockApiKeys(page)
    await openInLocale(page, app, '/app/api-keys', locale)
    const list = page.locator('.row-list')
    await expect(list.locator('.row')).toHaveCount(3)
    await expectCompactRows(page, list, { 390: 270, 820: 180, 1180: 120 }, `API keys ${locale}`)

    // The whole example command is in its box, with nothing to scroll for.
    for (const width of ROW_WIDTHS) {
      await page.setViewportSize({ width, height: 900 })
      const command = page.locator('.code-block pre')
      expect(await command.evaluate((box) => box.scrollWidth - box.clientWidth)).toBe(0)
      await expect(command).toHaveText(/^curl .*\/api\/v1\/me'$/)
    }
    await expect(page.locator('.code-block .copy button')).toBeVisible()

    await openInLocale(page, app, '/app/api-keys', locale)
    await list.getByRole('button', { name: /^(Revoke|撤销) Claude Desktop$/ }).click()
    const confirm = list.getByRole('group')
    for (const width of ROW_WIDTHS) {
      await page.setViewportSize({ width, height: 900 })
      const [row, group] = [
        await list.locator('.row').first().boundingBox(),
        await confirm.boundingBox(),
      ]
      if (!row || !group) throw new Error('The question is not drawn')
      // The question has the width of the row instead of a corner of it.
      expect(group.width, `${width}px`).toBeGreaterThan(row.width - 60)
      expect(group.x + group.width, `${width}px`).toBeLessThanOrEqual(row.x + row.width)
    }
  })

  test(`the other record lists are compact rows ${locale}`, async ({ page, app }) => {
    test.setTimeout(90_000)
    await app.authorizeTeamSession()
    const me = await (await page.request.get(`${app.url}/api/v1/me`)).json()
    await mockOtherLists(page, me.organization.id)
    for (const [path, count, heights] of [
      ['availability', 2, { 390: 190, 820: 130, 1180: 92 }],
      ['meeting-polls', 4, { 390: 136, 820: 92, 1180: 72 }],
      ['workflows', 2, { 390: 150, 820: 150, 1180: 72 }],
      ['routing-forms', 3, { 390: 120, 820: 92, 1180: 72 }],
      ['conferences', 3, { 390: 200, 820: 130, 1180: 130 }],
      ['connected-apps', 2, { 390: 200, 820: 130, 1180: 92 }],
    ] as const) {
      await page.setViewportSize({ width: 820, height: 900 })
      await openInLocale(page, app, `/app/${path}`, locale)
      const list = page.locator('.row-list')
      await expect(list.locator('.row')).toHaveCount(count)
      await expectCompactRows(
        page,
        list,
        heights,
        `${path} ${locale}`,
        { workflows: 1180 }[path as string],
      )
    }
  })

  test(`calendars are rows inside their account's card ${locale}`, async ({ page, app }) => {
    await app.authorizeTeamSession()
    await mockCalendars(page)
    await openInLocale(page, app, '/app/calendars', locale)
    const list = page.locator('.calendar-list')
    await expect(list.locator('.row')).toHaveCount(3)
    await expectCompactRows(page, list, { 390: 136, 820: 92, 1180: 84 }, `calendars ${locale}`)

    // The page's parts follow each other as closely as on the other integration pages.
    await openInLocale(page, app, '/app/calendars', locale)
    await expect(list.locator('.row')).toHaveCount(3)
    for (const width of ROW_WIDTHS) {
      await page.setViewportSize({ width, height: 900 })
      const gaps = await page.locator('.calendars-page').evaluate((root) => {
        const parts = [...root.children].flatMap((part) =>
          part.id === 'booking-calendar-options' ? [...part.children] : [part],
        )
        const boxes = parts.map((part) => part.getBoundingClientRect())
        return boxes.slice(1).map((box, index) => box.top - (boxes[index]?.bottom ?? 0))
      })
      expect(gaps.length, `${width}px`).toBeGreaterThan(3)
      expect(Math.min(...gaps), `${width}px`).toBeGreaterThanOrEqual(8)
      expect(Math.max(...gaps), `${width}px`).toBeLessThanOrEqual(33)
    }

    // Without anything to explain, a calendar's own settings take one line below it.
    await openInLocale(page, app, '/app/calendars', locale)
    await page.setViewportSize({ width: 1180, height: 900 })
    const settings = list.locator('.row').last().locator('.row-more')
    expect((await settings.boundingBox())?.height).toBeLessThan(64)
  })

  test(`the lists behind other pages and inside cards are rows ${locale}`, async ({
    page,
    app,
  }) => {
    test.setTimeout(120_000)
    await app.auditSignIn(true, locale, 'team')
    const me = await (await page.request.get(`${app.url}/api/v1/me`)).json()
    await mockInnerLists(page, me.organization.id)
    const label = (en: string, zh: string) => (locale === 'en' ? en : zh)
    const check = async (
      path: string,
      name: string,
      count: number,
      heights: Record<390 | 820 | 1180, number>,
    ) => {
      const list = page.getByRole('list', { name, exact: true })
      await expect(list.locator(':scope > .row'), path).toHaveCount(count)
      await expectCompactRows(page, list, heights, `${path} ${name}`)
    }
    const open = async (path: string) => {
      await page.setViewportSize({ width: 820, height: 900 })
      await openInLocale(page, app, `/app/${path}`, locale)
    }
    await open('booking-series')
    await check('booking-series', label('Booking series', '系列预约'), 2, {
      390: 72,
      820: 72,
      1180: 72,
    })
    await open('workflows/b0000000-0000-7000-8000-000000000020/runs')
    await check('run history', label('Run history', '执行历史'), 2, {
      390: 200,
      820: 150,
      1180: 120,
    })

    for (const [name, count, heights] of [
      [label('SCIM provisioning tokens', 'SCIM 预配令牌'), 3, { 390: 180, 820: 150, 1180: 96 }],
      [label('Directory claims', '目录认领'), 3, { 390: 260, 820: 180, 1180: 130 }],
      [label('SCIM team mappings', 'SCIM 团队映射'), 2, { 390: 300, 820: 200, 1180: 140 }],
    ] as const) {
      await open('team/settings#scim-heading')
      await check('team settings', name, count, heights)
    }

    const { data } = await (await page.request.get(`${app.url}/api/v1/event-types`)).json()
    await open(`event-types/${data[0].id}`)
    await page
      .locator('details > summary')
      .filter({ hasText: label('More settings', '更多设置') })
      .click()
    await page
      .getByRole('button', { name: label('Manage one-time links', '管理一次性链接') })
      .click()
    await check('event editor', label('Existing one-time links', '已有一次性链接'), 3, {
      390: 330,
      820: 220,
      1180: 160,
    })
  })

  test(`daily activity stays a table beside the sidebar ${locale}`, async ({ page, app }) => {
    await app.authorizeTeamSession()
    await openInLocale(page, app, '/app/analytics', locale)
    const table = page.locator('.table-analytics')
    await expect(table).toBeVisible()
    for (const wide of [false, true]) {
      if (wide) await widenText(page)
      for (const width of ROW_WIDTHS) {
        await page.setViewportSize({ width, height: 900 })
        const label = `${width}px${wide ? ' in wide text' : ''}`
        const drawn = await table.evaluate((element) => ({
          display: getComputedStyle(element).display,
          fits: document.documentElement.scrollWidth <= document.documentElement.clientWidth,
          broken: [...element.querySelectorAll('thead th')].flatMap((header) => {
            const text = header.firstChild
            if (!(text instanceof Text)) return []
            return [...text.data.matchAll(/[A-Za-z]+/g)]
              .filter((word) => {
                const range = document.createRange()
                range.setStart(text, word.index)
                range.setEnd(text, word.index + word[0].length)
                return range.getClientRects().length > 1
              })
              .map(([word]) => word)
          }),
        }))
        expect(drawn.fits, `${label}: no sideways scroll`).toBe(true)
        if (width === 390) continue
        expect(drawn.display, label).toBe('table')
        expect(drawn.broken, `${label}: broken headings`).toEqual([])
      }
    }
  })
}
