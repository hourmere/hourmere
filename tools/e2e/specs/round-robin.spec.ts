import type { Page } from '@playwright/test'
import { watchEmbeds } from '../embed-diagnostics.ts'
import { revealEventSetting } from '../event-settings.ts'
import {
  expect,
  type FixtureApp,
  fillInvitee,
  pickSlot,
  test,
  waitUntilAtRest,
} from '../fixtures.ts'

for (const selected of ['en', 'zh-CN'] as const) {
  const zh = selected === 'zh-CN'
  async function preparePool(page: Page, app: FixtureApp) {
    await page.addInitScript((value) => localStorage.setItem('hourmere-language', value), selected)
    await app.authorizeHost('owner')
    await page.goto(`${app.url}/app/event-types/new`)
    await page.getByLabel(zh ? '标题' : 'Title', { exact: true }).fill('Rotating introduction')
    await revealEventSetting(page.getByLabel(zh ? '排期方式' : 'Scheduling', { exact: true }))
    await page
      .getByLabel(zh ? '排期方式' : 'Scheduling', { exact: true })
      .selectOption('round_robin')
    await page.getByLabel('Second Required Host', { exact: true }).check()
    const activate = page.getByRole('checkbox', {
      name: zh ? '创建后立即开放预约' : 'Make this available for booking as soon as it is created',
      exact: true,
    })
    await expect(activate).toBeChecked()
    const create = page.getByRole('button', {
      name: zh ? '创建活动类型' : 'Create event type',
      exact: true,
    })
    return { activate, create }
  }

  test(`round-robin creation activates by default and makes the saved link bookable (${selected})`, async ({
    page,
    app,
  }) => {
    const { activate, create } = await preparePool(page, app)
    const activation = page.waitForResponse(
      (response) =>
        response.request().method() === 'POST' &&
        new URL(response.url()).pathname.endsWith('/round-robin/activate'),
    )
    await create.click()
    expect((await activation).status()).toBe(200)
    const link = page.getByRole('link', { name: zh ? /^查看预约页面/ : /^View booking page/ })
    await expect(link).toBeVisible()
    await expect(link).toHaveAttribute('href', /\/team\/FixtureTeam\/rotating-introduction$/)
    await expect(activate).toHaveCount(0)
    expect(
      (
        await page.request.get(`${app.url}/api/v1/public/teams/FixtureTeam/rotating-introduction`)
      ).status(),
    ).toBe(200)
  })

  test(`round-robin owner opts out, explicitly activates and books actual hosts with stable management (${selected})`, {
    tag: selected === 'en' ? '@cross-engine' : [],
  }, async ({ page, app }) => {
    const { activate, create } = await preparePool(page, app)
    await activate.uncheck()
    await create.click()
    await expect(
      page.getByRole('heading', { name: zh ? '轮询激活' : 'Round-robin activation', exact: true }),
    ).toBeVisible()
    await expect(page.getByText(zh ? '待激活' : 'Needs activation', { exact: true })).toBeVisible()
    const path = '/team/FixtureTeam/rotating-introduction'
    expect(
      (
        await page.request.get(`${app.url}/api/v1/public/teams/FixtureTeam/rotating-introduction`)
      ).status(),
    ).toBe(404)
    await page
      .getByRole('button', { name: zh ? '激活轮询' : 'Activate round robin', exact: true })
      .click()
    await expect(
      page.getByText(zh ? '轮询已激活。' : 'Round robin activated.', { exact: true }),
    ).toBeVisible()
    await page.goto(`${app.url}${path}`)
    await expect(
      page.getByText(
        zh
          ? '预约时将为你分配一位可用的团队成员。'
          : 'An available team member will be assigned when you book.',
        { exact: true },
      ),
    ).toBeVisible()
    await pickSlot(page, page)
    await fillInvitee(page)
    await page
      .getByRole('button', { name: zh ? '确认预约' : 'Confirm booking', exact: true })
      .click()
    await expect(
      page.getByRole('heading', { name: zh ? '预约成功' : 'You’re booked', exact: true }),
    ).toBeVisible()
    const first = await app.roundRobinState('rotating-introduction')
    expect(first.sequence).toBe('1')
    expect(first.assignedNames).toHaveLength(1)
    const hostDetail = zh ? `${first.assignedNames[0]}（UTC）` : `${first.assignedNames[0]} (UTC)`
    await expect(page.getByText(hostDetail, { exact: true })).toBeVisible()
    const manage = URL.parse(
      await page
        .getByLabel(
          zh ? '用于更改或取消此预约的链接' : 'Your link to change or cancel this booking',
          { exact: true },
        )
        .inputValue(),
    )
    if (
      manage?.origin !== app.url ||
      manage.pathname !== '/booking' ||
      !manage.hash.startsWith('#token=')
    )
      throw new Error('The management link must target the booking page with a private fragment')
    await page.goto(`${app.url}${path}`)
    await pickSlot(page, page)
    await fillInvitee(page)
    await page
      .getByRole('button', { name: zh ? '确认预约' : 'Confirm booking', exact: true })
      .click()
    await expect(
      page.getByRole('heading', { name: zh ? '预约成功' : 'You’re booked', exact: true }),
    ).toBeVisible()
    const second = await app.roundRobinState('rotating-introduction')
    expect(second.sequence).toBe('2')
    expect(new Set(second.assignedNames).size).toBe(2)
    await page.goto(`${app.url}/booking`)
    await expect(
      page.getByRole('heading', { name: zh ? '打开预约链接' : 'Open your booking link' }),
    ).toBeVisible()
    await page.evaluate((hash) => {
      window.location.hash = hash
    }, manage.hash)
    await page.getByRole('button', { name: zh ? '改期' : 'Reschedule', exact: true }).click()
    await pickSlot(page, page)
    await page
      .getByRole('button', { name: zh ? '确认新时间' : 'Confirm new time', exact: true })
      .click()
    await expect(
      page.getByText(zh ? '你的预约已改至新时间。' : 'Your booking is moved to the new time.', {
        exact: true,
      }),
    ).toBeVisible()
    const moved = await app.roundRobinState('rotating-introduction')
    expect(moved.sequence).toBe('2')
    expect(moved.assignedNames.at(-1)).toBe(first.assignedNames[0])
    await page
      .getByRole('button', { name: zh ? '取消预约' : 'Cancel booking', exact: true })
      .click()
    await expect(
      page.getByRole('heading', {
        name: zh ? '取消此预约？' : 'Cancel this booking?',
        exact: true,
      }),
    ).toBeVisible()
    await page
      .getByRole('button', { name: zh ? '取消预约' : 'Cancel booking', exact: true })
      .click()
    await expect(
      page.getByRole('heading', { name: zh ? '已取消的预约' : 'Cancelled booking', exact: true }),
    ).toBeVisible()
    expect((await app.roundRobinState('rotating-introduction')).sequence).toBe('2')
    expect((await app.hostCounts()).every((n) => n === 1)).toBe(true)
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      ),
    ).toBe(true)
  })

  test(`round-robin popup shares no host mapping or capability with its parent (${selected})`, async ({
    page,
    app,
  }) => {
    let privateReads = 0
    page.on('request', (r) => {
      if (/\/api\/v1\/(?:me|profile)$/.test(new URL(r.url()).pathname)) privateReads++
    })
    const embeds = watchEmbeds(page)
    await page.goto(`${app.parentUrl}/round?language=${selected}`)
    await page.getByRole('button', { name: 'Book a meeting', exact: true }).click()
    const frame = page.getByRole('dialog').locator('iframe').contentFrame()
    await embeds.explain(() =>
      expect(
        frame.getByRole('heading', { name: 'Round-robin fixture call', exact: true }),
      ).toBeVisible(),
    )
    for (let month = 0; month < 4; month++) {
      await expect(frame.locator('.calendar-grid[aria-busy="true"]')).toHaveCount(0)
      const days = frame.locator('button.day-available')
      if (await days.count()) {
        await days.last().click()
        const slot = frame.locator('.slots button').first()
        await waitUntilAtRest(slot)
        await slot.click()
        break
      }
      await frame.getByRole('button', { name: zh ? '下个月' : 'Next month', exact: true }).click()
    }
    await fillInvitee(frame)
    await frame
      .getByRole('button', { name: zh ? '确认预约' : 'Confirm booking', exact: true })
      .click()
    await expect(
      frame.getByRole('heading', { name: zh ? '预约成功' : 'You’re booked', exact: true }),
    ).toBeVisible()
    expect(await app.hostCounts()).toEqual([1])
    expect((await app.roundRobinState()).sequence).toBe('1')
    const messages = await page.evaluate(
      () => (window as unknown as { fixtureMessages: unknown[] }).fixtureMessages,
    )
    expect(messages.every((m) => !/token|@|assignedHost|Host/.test(JSON.stringify(m)))).toBe(true)
    expect(privateReads).toBe(0)
  })
}
