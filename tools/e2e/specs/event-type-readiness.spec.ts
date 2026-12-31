import type { components } from '../../../apps/web/src/api/schema.d.ts'
import { selectAdminLanguage } from '../account-menu.ts'
import { expect, test } from '../fixtures.ts'

for (const personal of [true, false]) {
  for (const language of ['en', 'zh-CN'] as const) {
    test(`${personal ? 'personal' : 'team'} event readiness stays readable in ${language}`, async ({
      page,
      app,
    }, testInfo) => {
      const ids = await app.authorizeTeamSession()
      const organizationId = personal ? ids.personalId : ids.teamId
      if (personal) {
        const switched = await page.request.post(`${app.url}/api/auth/organization/set-active`, {
          headers: { Origin: app.url },
          data: { organizationId },
        })
        expect(switched.ok()).toBe(true)
      }
      const response = await page.request.get(`${app.url}/api/v1/event-types`)
      expect(response.ok()).toBe(true)
      const { data } = (await response.json()) as { data: components['schemas']['EventType'][] }
      const event = data.find((item) => item.schedulingType === 'round_robin') ?? data[0]
      expect(Boolean(event)).toBe(true)
      if (!event) return
      const changed = await page.request.patch(`${app.url}/api/v1/event-types/${event.id}`, {
        headers: { Origin: app.url, 'X-Expected-Organization-Id': organizationId },
        data: { isHidden: true, isActive: false },
      })
      expect(changed.ok()).toBe(true)
      const width = testInfo.project.name === 'mobile' ? 320 : 1280
      await page.setViewportSize({ width, height: 1000 })
      await page.goto(`${app.url}/app/event-types`)
      await selectAdminLanguage(page, language)
      await expect(page.locator('.row-list > .row')).not.toHaveCount(0)
      await expect(
        page.locator('.row-list').filter({ hasText: /Checking configuration|正在检查配置/ }),
      ).toHaveCount(0)
      await page.evaluate(() => document.fonts.ready)
      const row = page.locator('.row-list > .row').filter({
        has: page.getByRole('link', { name: event.title, exact: true }),
      })
      // Inactive and unlisted; an activated pool says so in the details line.
      await expect(row.locator('.row-title .badge')).toHaveText(
        language === 'en' ? ['Inactive', 'Unlisted'] : ['未启用', '仅限链接'],
      )
      if (!personal)
        await expect(row.locator('.row-meta')).toContainText(
          language === 'en' ? 'Round robin activated' : '轮询已激活',
        )
      const contained = await page
        .locator('.row-list > .row, .row .badge')
        .evaluateAll((elements) =>
          elements.every((element) => {
            const box = element.getBoundingClientRect()
            const body = element.closest('.row-body')?.getBoundingClientRect()
            return (
              box.left >= -1 &&
              box.right <= document.documentElement.clientWidth + 1 &&
              (!body || (box.left >= body.left - 1 && box.right <= body.right + 1))
            )
          }),
        )
      expect(contained).toBe(true)
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
        ),
      ).toBe(true)
      if (width === 1280) {
        // A contained badge can still be squeezed until its words wrap.
        expect(
          await page.locator('.row .badge').evaluateAll((badges) =>
            badges.every((badge) => {
              const range = document.createRange()
              range.selectNodeContents(badge)
              return (
                new Set([...range.getClientRects()].map((rect) => Math.round(rect.top))).size === 1
              )
            }),
          ),
        ).toBe(true)
      }
      await page.goto(`${app.url}/app/event-types/${event.id}`)
      const visibility = page.locator('#event-visibility')
      await expect(visibility).toBeAttached()
      await expect(visibility).toBeHidden()
      await page
        .getByRole('link', {
          name: language === 'en' ? 'Review visibility' : '查看可见性设置',
          exact: true,
        })
        .press('Enter')
      await expect(visibility).toBeFocused()
      await expect(visibility).toBeChecked()
    })
  }
}
