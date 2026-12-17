import type { FrameLocator, Page } from '@playwright/test'
import { expect, fillInvitee, pickSlot, test } from '../fixtures.ts'

async function expectFooter(view: Page | FrameLocator, visible: boolean) {
  const footer = view.getByRole('contentinfo')
  const mark = footer.getByRole('link', { name: 'Powered by Hourmere' })
  if (visible) await expect(mark).toBeVisible()
  else await expect(mark).toHaveCount(0)
  await expect(footer.getByRole('link', { name: 'Privacy policy' })).toHaveAttribute(
    'href',
    'https://operator.example.test/privacy',
  )
  await expect(footer.getByRole('link', { name: 'Terms of service' })).toHaveAttribute(
    'href',
    'https://operator.example.test/terms',
  )
}

for (const [deployment, personal, team, showPersonal, showTeam] of [
  ['cloud', 'pro', 'free', false, true],
  ['cloud', null, 'team', true, false],
  ['self-hosted', 'pro', 'team', true, true],
] as const) {
  test.describe(`${deployment} with personal ${personal ?? 'unassigned'} and team ${team}`, () => {
    test.use({ attribution: { deployment, personal, team } })

    test('the same host’s booking pages and widgets use each event owner’s attribution', async ({
      page,
      app,
    }) => {
      await app.authorizeTeamSession()
      for (const [path, title, showMark] of [
        [app.personalPath, 'Fixture call', showPersonal],
        [app.teamPath, 'Team fixture call', showTeam],
      ] as const) {
        await page.goto(app.url + path)
        await expect(page.getByRole('heading', { name: title, exact: true })).toBeVisible()
        await expectFooter(page, showMark)

        app.setEmbedSnippet(
          `<div data-hourmere-inline data-hourmere-url="${app.url}${path}"></div>
           <script defer src="${app.url}/hourmere-embed.js"></script>`,
        )
        await page.goto(`${app.parentUrl}/generated-embed`)
        const frame = page.frameLocator('[data-hourmere-inline] iframe')
        await expect(frame.getByRole('heading', { name: title, exact: true })).toBeVisible()
        await expectFooter(frame, showMark)
      }
    })
  })
}

test.describe('Cloud Pro booking links', () => {
  test.use({ attribution: { deployment: 'cloud', personal: 'pro', team: 'free' } })

  test('a Pro confirmation keeps signup and its private manage page keeps attribution', async ({
    page,
    app,
  }) => {
    const slots = page.waitForResponse((r) => r.url().includes('/slots') && r.status() === 200)
    await page.goto(app.url + app.personalPath)
    await slots
    await pickSlot(page, page)
    await fillInvitee(page)
    await page.getByRole('button', { name: 'Confirm booking' }).click()
    await expect(page.getByRole('heading', { name: 'You’re booked', exact: true })).toBeVisible()
    await expectFooter(page, false)
    await expect(page.getByRole('link', { name: 'Create your own booking link' })).toHaveAttribute(
      'href',
      'https://hourmere.com',
    )

    // Keep the private fragment out of navigation diagnostics.
    const managePage = `${app.url}/booking`
    const link = await page.getByLabel('Your link to change or cancel this booking').inputValue()
    expect(link.startsWith(`${managePage}#token=`)).toBe(true)
    await page.goto(managePage)
    await expect(page.getByRole('heading', { name: 'Open your booking link' })).toBeVisible()
    await page.evaluate((hash) => {
      window.location.hash = hash
    }, link.slice(managePage.length))
    await expect(page.getByRole('heading', { name: 'Your booking', exact: true })).toBeVisible()
    await expectFooter(page, true)
  })

  test('a personal page grant does not follow a team link through loading, failure or retry', async ({
    page,
    app,
  }) => {
    await page.goto(`${app.url}/fixture-host`)
    const shared = page.getByRole('link', { name: /Shared call/ })
    await expect(shared).toBeVisible()
    await expectFooter(page, false)

    const release = Promise.withResolvers<void>()
    await page.route(
      `${app.url}/api/v1/public/fixture-host/shared`,
      async (route) => {
        await release.promise
        await route.fulfill({ status: 503, json: { error: 'unavailable' } })
      },
      { times: 1 },
    )
    try {
      await shared.click()
      await expect(page.getByRole('main').getByRole('status')).toHaveText('Loading…')
      await expectFooter(page, true)
    } finally {
      release.resolve()
    }
    const retry = page.getByRole('button', { name: 'Try again' })
    await expect(retry).toBeVisible()
    await expectFooter(page, true)
    await retry.click()
    await expect(page.getByRole('heading', { name: 'Shared call', exact: true })).toBeVisible()
    await expectFooter(page, true)
    await page.goBack()
    await expect(shared).toBeVisible()
    await expectFooter(page, false)
  })
})
