import type { Locator, Page } from '@playwright/test'
import { scanA11y } from '../a11y.ts'
import { expect, test } from '../fixtures.ts'
import { LONG_EMAIL, LONG_NAME, mockMemberRows } from '../member-rows-data.ts'
import { openRowMenu, rowActionNames, rowMenuTrigger } from '../row-menu.ts'
import { widenText } from '../wide-text.ts'

const sizes = [
  { width: 390, height: 844 },
  { width: 820, height: 1180 },
  { width: 1180, height: 820 },
]

const layoutSizes = [{ width: 320, height: 700 }, { width: 402, height: 874 }, ...sizes]

/** What a row looks like, measured in one pass. */
function measureRows(list: Locator) {
  return list.locator(':scope > .row').evaluateAll((rows) =>
    rows.map((row) => {
      const box = row.getBoundingClientRect()
      const controls = [...row.querySelectorAll(':scope > .row-actions button')]
        .map((control) => control.getBoundingClientRect())
        .filter((control) => control.width > 0)
      const text = row.querySelector('.row-body')?.getBoundingClientRect()
      const state = row.querySelector('.member-state .badge')?.getBoundingClientRect()
      const name = row.querySelector('.row-name')
      const centers = controls.map((control) => control.top + control.height / 2)
      return {
        name: name?.getAttribute('title') ?? '',
        height: box.height,
        plain: !row.querySelector(':scope > .row-more, .member-state-open'),
        // Words on show, not text clipped for a screen reader.
        state: (state?.width ?? 0) > 40 && (state?.height ?? 0) > 12,
        stateBelowText: state && text ? state.top >= text.bottom - 1 : false,
        stateAligned: state && text ? Math.abs(state.left - text.left) <= 1 : false,
        controls: controls.length,
        controlsOnOneLine: Math.max(...centers) - Math.min(...centers) <= 1,
        controlsBesideText: controls.every(
          (control) => text !== undefined && control.left >= text.right - 1,
        ),
        inside: [...row.querySelectorAll('.row-body, .row-more, .member-state, .badge, button')]
          .map((element) => element.getBoundingClientRect())
          .filter((part) => part.width > 0)
          .every((part) => part.left >= box.left - 1 && part.right <= box.right + 1),
        nameOnOneLine: (name?.getBoundingClientRect().height ?? 0) < 40,
      }
    }),
  )
}

async function noSidewaysScroll(page: Page, label: string) {
  const overflow = await page.evaluate(() => {
    const root = document.documentElement
    return root.scrollWidth - root.clientWidth
  })
  expect(overflow, label).toBeLessThanOrEqual(0)
}

for (const locale of ['en', 'zh-CN'] as const) {
  test(`member and invitation rows keep one line of controls at every width in ${locale}`, async ({
    page,
    app,
  }) => {
    test.setTimeout(120_000)
    await app.auditSignIn(true, locale, 'team')
    await mockMemberRows(page, app)
    const members = page.locator('#team-members > .row-list')
    const invitations = page.locator('.pending-invitations .row-list')
    for (const size of layoutSizes) {
      await page.setViewportSize(size)
      await page.goto(`${app.url}/app/team/members`)
      await expect(members.locator('.member-state').first()).toBeAttached()
      await expect(invitations.locator(':scope > .row')).toHaveCount(3)
      await page.evaluate(() => document.fonts.ready.then(() => undefined))
      for (const wide of [false, true]) {
        if (wide) await widenText(page)
        const label = `${size.width}px${wide ? ' with wider text' : ''}`
        await noSidewaysScroll(page, label)
        const rows = [...(await measureRows(members)), ...(await measureRows(invitations))]
        expect(rows, label).toHaveLength(10)
        for (const row of rows) {
          const message = `${label}: ${row.name}`
          expect.soft(row.controls, message).toBeGreaterThan(0)
          expect.soft(row.controlsOnOneLine, message).toBe(true)
          expect.soft(row.controlsBesideText, message).toBe(true)
          expect.soft(row.inside, message).toBe(true)
          expect.soft(row.nameOnOneLine, message).toBe(true)
        }
        // On a phone the state has a line of its own below the address.
        const phone = size.width < 760
        for (const row of rows.slice(0, 7)) {
          expect.soft(row.state, `${label}: ${row.name} shows a state`).toBe(true)
          if (phone) {
            expect.soft(row.stateBelowText, `${label}: ${row.name}`).toBe(true)
            expect.soft(row.stateAligned, `${label}: ${row.name}`).toBe(true)
          }
        }
        const plain = rows.find((row) => row.name === 'Mina Park')
        expect(plain?.plain, label).toBe(true)
        expect.soft(plain?.height, label).toBeGreaterThanOrEqual(64)
        expect.soft(plain?.height, label).toBeLessThanOrEqual((wide ? 96 : 72) + (phone ? 28 : 0))
        // A long name and address are cut with an ellipsis and stay whole in their tooltips.
        const long = members.locator('.row').filter({ hasText: LONG_NAME })
        await expect(long.getByTitle(LONG_EMAIL)).toHaveCSS('text-overflow', 'ellipsis')
        const cut = await long
          .locator('.row-name, .row-meta > span')
          .evaluateAll((texts) => texts.map((text) => text.scrollWidth > text.clientWidth))
        if (size.width < 1180 || wide) expect.soft(cut, label).toEqual([true, true])
        const header = await page
          .locator('#team-members .page-header')
          .first()
          .evaluate((element) => {
            const heading = element.querySelector('h1')?.getBoundingClientRect()
            const action = element.querySelector('button')?.getBoundingClientRect()
            return heading && action
              ? { apart: action.left - heading.right, offset: action.top - heading.bottom }
              : null
          })
        // On a phone, a wider system font may take the action to a line of its own.
        if (size.width >= 760) {
          expect
            .soft(header?.offset, `${label}: the primary action is beside the title`)
            .toBeLessThan(0)
          expect.soft(header?.apart, label).toBeGreaterThan(0)
        }
      }
    }
  })

  test(`every member action is reachable by keyboard, wide or narrow, in ${locale}`, async ({
    page,
    app,
  }) => {
    test.setTimeout(90_000)
    await app.auditSignIn(true, locale, 'team')
    await mockMemberRows(page, app)
    const names =
      locale === 'en'
        ? {
            role: 'Make admin: Mina Park',
            remove: 'Remove member: Mina Park',
            hosted: 'View hosted team events',
            schedule: 'Configure default schedule',
            calendars: 'Configure calendars',
            conferences: 'Review conference accounts',
            leave: 'Leave team',
            resend: 'Resend invitation',
            check: 'Check invitation status',
            cancel: 'Cancel invitation',
          }
        : {
            role: '设为管理员：Mina Park',
            remove: '移除成员：Mina Park',
            hosted: '查看主持的团队活动',
            schedule: '配置默认时间表',
            calendars: '配置日历',
            conferences: '检查会议账户',
            leave: '退出团队',
            resend: '重新发送邀请',
            check: '检查邀请状态',
            cancel: '取消邀请',
          }
    const members = page.locator('#team-members > .row-list > .row')
    const peer = members.filter({ hasText: 'Mina Park' })
    const own = members.filter({ hasText: 'Fixture Host' })
    const managed = members.filter({ hasText: 'Managed Person' })
    const invitation = page
      .locator('.pending-invitations .row')
      .filter({ hasText: 'new.colleague@example.com' })
    for (const size of sizes) {
      const label = `${size.width}px`
      const narrow = size.width === 390
      await page.setViewportSize(size)
      await page.goto(`${app.url}/app/team/members`)
      await expect(peer.locator('.member-state')).toBeAttached()

      // Shown once: as a button or link in a wide row, or in the menu of a narrow one.
      const visibleRole = peer.getByRole('button', { name: names.role })
      if (narrow) await expect(visibleRole).toBeHidden()
      else await expect(visibleRole).toBeVisible()
      const shown = async (row: Locator) => {
        const items = (await openRowMenu(row)).getByRole('menuitem')
        const visible: string[] = []
        for (const item of await items.all())
          if (await item.isVisible())
            visible.push(
              await item.evaluate((node) => node.getAttribute('aria-label') ?? node.textContent),
            )
        // The arrow keys visit the enabled items on show, in order, and wrap around.
        const enabled = []
        for (const item of await items.all())
          if ((await item.isVisible()) && (await item.isEnabled())) enabled.push(item)
        for (const item of [...enabled, ...enabled.slice(0, 1)]) {
          await expect(item).toBeFocused()
          await page.keyboard.press('ArrowDown')
        }
        await noSidewaysScroll(page, `${label} with an open menu`)
        await page.keyboard.press('Escape')
        await expect(rowMenuTrigger(row)).toBeFocused()
        return visible
      }
      expect(await shown(peer), label).toEqual([
        ...(narrow ? [names.role] : []),
        names.hosted,
        names.remove,
      ])
      const setup = [names.schedule, names.calendars, names.conferences]
      const ownActions = await shown(own)
      expect(ownActions.slice(0, narrow ? 4 : 1), label).toEqual([
        ...(narrow ? setup : []),
        names.hosted,
      ])
      expect(ownActions.at(-1), label).toBe(names.leave)
      for (const name of setup) {
        const link = own.getByRole('link', { name })
        if (narrow) await expect(link).toBeHidden()
        else await expect(link).toBeVisible()
      }
      expect(await shown(invitation), label).toEqual([
        ...(narrow ? [names.resend] : []),
        names.check,
        names.cancel,
      ])

      // The provider suspended this member: the refusal and its reason hold in both places.
      const reason = managed.getByText(
        /^(Restore this membership in your identity provider|请先在身份提供方恢复此成员资格)/u,
      )
      await expect(reason).toBeVisible()
      const denied = narrow
        ? (await openRowMenu(managed)).getByRole('menuitem').first()
        : managed.locator('.row-actions > .button-small')
      await expect(denied).toBeDisabled()
      await expect(denied).toHaveAttribute(
        'aria-describedby',
        (await reason.getAttribute('id')) ?? '',
      )
      if (narrow) await page.keyboard.press('Escape')

      // Away from the top, the sticky header may cover part of a control, which counts as too small.
      await page.evaluate(() => scrollTo(0, 0))
      const scan = await scanA11y(page)
      expect(scan.passes).toBeGreaterThan(0)
      expect(
        scan.violations.filter(({ impact }) => ['serious', 'critical'].includes(impact ?? '')),
        label,
      ).toEqual([])
    }
  })
}

test('known problems are amber, and unknown readiness stays neutral', async ({ page, app }) => {
  await app.auditSignIn(true, 'en', 'team')
  await mockMemberRows(page, app)
  await page.goto(`${app.url}/app/team/members`)
  const members = page.locator('#team-members > .row-list > .row')
  const state = (name: string) => members.filter({ hasText: name }).locator('.member-state')
  await expect(state('Jonas Weber').locator('.badge-warning')).toHaveText([
    'No default schedule',
    'Selected calendars need attention',
    'Conference accounts need attention',
  ])
  await expect(state('Mina Park').locator('.badge-success')).toHaveText('Can accept bookings')
  for (const [name, text] of [
    ['李伟', 'Selected calendars not checked'],
    ['Unchecked Person', 'Configuration not checked'],
  ] as const) {
    await expect(state(name)).toContainText(text)
    await expect(state(name).locator('.badge-warning, .badge-success')).toHaveCount(0)
  }
  expect(await rowActionNames(members.filter({ hasText: 'Jonas Weber' }))).toContain(
    'Remove member: Jonas Weber',
  )
})

test('the invitation link opens the form, and closing it keeps the draft', async ({
  page,
  app,
}) => {
  await app.auditSignIn(true, 'en', 'team')
  await page.goto(`${app.url}/app/team/members#invite-member`)
  const form = page.getByRole('region', { name: 'Invite member', exact: true })
  await expect(form.getByRole('heading', { name: 'Invite member' })).toBeFocused()
  await form.getByRole('textbox', { name: 'Email' }).fill('draft@example.com')
  const toggle = page.getByRole('button', { name: 'Invite member', expanded: true })
  await toggle.press('Enter')
  await expect(form).toBeHidden()
  await page.getByRole('button', { name: 'Invite member', expanded: false }).press('Enter')
  const email = form.getByRole('textbox', { name: 'Email' })
  await expect(email).toBeFocused()
  await expect(email).toHaveValue('draft@example.com')
})
