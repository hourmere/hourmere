import { expect, test } from '../fixtures.ts'

test.use({ cloudEmbeds: true })

test('Cloud embeds follow the booking space and the current instance ceiling', async ({
  page,
  app,
  isMobile,
}) => {
  if (isMobile) await page.setViewportSize({ width: 320, height: 700 })
  await page.emulateMedia({ colorScheme: isMobile ? 'dark' : 'light' })
  const { teamId, personalId } = await app.authorizeTeamSession()
  const managementUrl = (id: string) => `${app.url}/api/v1/organizations/${id}/embed-origins`
  const configuration = async () => {
    const response = await page.request.get(`${app.url}/api/v1/instance/embed`)
    expect(response.status()).toBe(200)
    return response.json()
  }
  const booking = (path: string, parentOrigin = app.parentUrl) => {
    const target = new URL(`/embed${path}`, app.url)
    target.search = new URLSearchParams({ parentOrigin, embedId: 'org-origins-test' }).toString()
    return target.href
  }
  const team = booking(app.teamPath)
  async function openEmbed(target: string) {
    app.setEmbedSnippet(
      `<iframe title="Book" height="700" src="${target.replaceAll('&', '&amp;')}"></iframe>`,
    )
    const [response] = await Promise.all([
      page.waitForResponse(target),
      page.goto(`${app.parentUrl}/generated-embed`, { waitUntil: 'domcontentloaded' }),
    ])
    return response
  }

  expect(await configuration()).toMatchObject({ embedAllowedOrigins: [], embedMaxOrigins: 2 })
  expect((await openEmbed(team)).status()).toBe(403)
  await page.goto(`${app.url}/app/team/settings`)
  const input = page.getByLabel('Allowed website origins', { exact: true })
  await expect(input).toHaveValue('')
  await expect(page.getByText('The instance limit for this space is 2.')).toBeVisible()
  await input.fill(app.parentUrl)
  await input.press('Tab')
  const save = page.getByRole('button', { name: 'Save origins', exact: true })
  await expect(save).toBeFocused()
  const [saved] = await Promise.all([
    page.waitForResponse(managementUrl(teamId)),
    save.press('Enter'),
  ])
  expect(saved.status()).toBe(200)
  expect(saved.request().headers()['x-expected-organization-id']).toBe(teamId)
  await expect(page.getByText('Origins saved.', { exact: true })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  )
  expect(await configuration()).toMatchObject({ embedAllowedOrigins: [app.parentUrl] })

  // The same verified user owns both spaces. This session is only acting for the team.
  const foreign = await page.request.put(managementUrl(personalId), {
    headers: { Origin: app.url, 'X-Expected-Organization-Id': teamId },
    data: { origins: [app.parentUrl] },
  })
  expect([403, 409]).toContain(foreign.status())
  // The app origin is on the instance list but absent from this team's list.
  expect((await openEmbed(booking(app.teamPath, app.url))).status()).toBe(403)
  const allowed = await openEmbed(team)
  expect(allowed.status()).toBe(200)
  expect(allowed.headers()['content-security-policy']).toContain(
    `frame-ancestors ${app.parentUrl};`,
  )
  const frame = page.frameLocator('iframe')
  const heading = frame.getByRole('heading', { name: 'Team fixture call', exact: true })
  await expect(heading).toBeVisible()

  // A client-side route change must go back through HTML admission before rendering
  // the other space, even while the active browser session still has the team selected.
  const personal = booking(app.personalPath)
  const [denied] = await Promise.all([
    page.waitForResponse(personal),
    heading.evaluate((_, target) => {
      history.pushState({}, '', target)
      window.dispatchEvent(new PopStateEvent('popstate'))
    }, personal),
  ])
  expect(denied.request().isNavigationRequest()).toBe(true)
  expect(denied.status()).toBe(403)
  expect(denied.headers()['cache-control']).toBe('no-store')
  await expect(frame.locator('.calendar-month')).toHaveCount(0)

  await app.removeEmbedParent()
  expect(await configuration()).toMatchObject({ embedAllowedOrigins: [] })
  expect((await openEmbed(team)).status()).toBe(403)
})
