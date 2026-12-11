import { scanA11y } from '../a11y.ts'
import { expect, test } from '../fixtures.ts'

test.describe('host calendar replies', () => {
  test.use({ calendarRepliesEnabled: true })

  test('hosts can read each reply in their language', async ({ app, page }, testInfo) => {
    const mobile = testInfo.project.name === 'mobile'
    if (mobile) await page.setViewportSize({ width: 320, height: 700 })
    const { bookingId, repliedAt } = await app.seedCalendarReplies()
    await app.auditSignIn(true, mobile ? 'zh-CN' : 'en')
    await page.goto(`${app.url}/app/bookings/${bookingId}`)

    const people = page.getByRole('region', { name: mobile ? '人员' : 'People', exact: true })
    const booker = people.locator('dd').filter({ hasText: 'Fixture RSVP Booker' })
    const guest = (name: string) => people.getByRole('listitem').filter({ hasText: name })
    const accepted = mobile ? '日历回复：已接受' : 'Calendar reply: Accepted'
    const declined = mobile ? '日历回复：已拒绝' : 'Calendar reply: Declined'
    const tentative = mobile ? '日历回复：暂定' : 'Calendar reply: Tentative'
    const absent = mobile ? '日历回复：暂无回复记录' : 'Calendar reply: no response recorded'
    const replied = [
      [booker, accepted],
      [guest('Fixture Guest One'), declined],
      [guest('Fixture Guest Two'), tentative],
    ] as const
    for (const [attendee, status] of replied) {
      await expect(attendee).toContainText(status)
      await expect(attendee.locator('time')).toHaveAttribute('datetime', repliedAt)
    }
    const noReply = guest('Fixture Guest Three')
    await expect(noReply).toContainText(absent)
    await expect(noReply.locator('time')).toHaveCount(0)

    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      page.viewportSize()?.width ?? 0,
    )
    const { violations } = await scanA11y(page)
    expect(
      violations.filter(({ impact }) => impact === 'critical' || impact === 'serious'),
    ).toEqual([])
  })
})

test('host detail hides calendar replies while the feature is off', async ({ app, page }) => {
  const { bookingId } = await app.seedCalendarReplies()
  await app.auditSignIn(true, 'en')
  await page.goto(`${app.url}/app/bookings/${bookingId}`)
  const people = page.getByRole('region', { name: 'People', exact: true })
  await expect(people.getByText('Fixture RSVP Booker', { exact: true })).toBeVisible()
  await expect(people.getByText(/Calendar reply:/)).toHaveCount(0)
})
