import { expect, test } from '../fixtures.ts'

test('an embed without theme options keeps its light and dark computed styles', async ({
  page,
  app,
}) => {
  await page.emulateMedia({ colorScheme: 'light' })
  app.setEmbedSnippet(
    `<div style="height: 12000px"></div>
    <div data-hourmere-inline data-hourmere-url="${app.url}${app.personalPath}"></div>
    <script defer src="${app.url}/hourmere-embed.js"></script>`,
  )
  await page.goto(`${app.parentUrl}/generated-embed`, { waitUntil: 'domcontentloaded' })
  const iframe = page.locator('[data-hourmere-inline] iframe')
  // The widget creates a lazy iframe, so bring it into view before querying its document.
  await iframe.scrollIntoViewIfNeeded()
  const frame = iframe.contentFrame()
  await expect(frame.getByRole('heading', { name: 'Fixture call' })).toBeVisible()
  const root = frame.locator('html')
  const picker = frame.locator('.picker')
  await expect(root).not.toHaveAttribute('data-embed-color-scheme')
  await expect(picker).toHaveCSS('font-family', /system-ui/)
  const roles = ['--bg', '--surface', '--text', '--accent', '--success-border', '--radius']
  for (const [scheme, expectedRoles] of [
    ['light', ['#f7f9fe', '#ffffff', '#0e1015', '#1f4fd8', '#9fd8b8', '10px']],
    ['dark', ['#0e1015', '#151c2e', '#e9edf7', '#3d68e6', '#377b54', '10px']],
  ] as const) {
    await page.emulateMedia({ colorScheme: scheme })
    await expect(root).toHaveCSS('color-scheme', scheme)
    const actualRoles = await picker.evaluate((element, names) => {
      const style = getComputedStyle(element)
      return names.map((name) => style.getPropertyValue(name).trim())
    }, roles)
    expect(actualRoles, `${scheme}: ${roles.join(', ')}`).toEqual(expectedRoles)
  }
})

test('explicit themes stay inside the widget under a strict host CSP', async ({ page, app }) => {
  await page.emulateMedia({ colorScheme: 'dark' })
  const booking = app.url + app.personalPath
  const cspErrors: string[] = []
  page.on('console', (message) => {
    if (message.type() === 'error' && /Content Security Policy directive/.test(message.text()))
      cspErrors.push(message.text())
  })
  app.setEmbedSnippet(
    `<link rel="stylesheet" href="/themed-embed.css">
    <h1>Host heading</h1><button type="button" id="open">Open widget</button>
    <div data-hourmere-inline data-hourmere-url="${booking}" data-hourmere-color-scheme="light"
      data-hourmere-accent-color="#006b57" data-hourmere-border-radius="none"></div>
    <script defer src="${app.url}/hourmere-embed.js"></script><script defer src="/themed-embed.js"></script>`,
    `default-src 'none'; script-src 'self' ${app.url}; style-src 'self'; frame-src ${app.url}; base-uri 'none'`,
  )
  await page.route(`${app.parentUrl}/themed-embed.css`, (route) =>
    route.fulfill({
      contentType: 'text/css',
      body: `
        :root { --accent: #f0f; }
        * { color: #f0f !important; font-family: monospace !important; border-radius: 42px !important; }
        dialog, .booking-layout, .picker, .button { display: none !important; }
      `,
    }),
  )
  await page.route(`${app.parentUrl}/themed-embed.js`, (route) =>
    route.fulfill({
      contentType: 'text/javascript',
      body: `document.querySelector('#open').addEventListener('click', (event) => {
        event.currentTarget.focus();
        window.Hourmere.openPopup({
          url: ${JSON.stringify(booking)},
          theme: { colorScheme: 'dark', fontFamily: 'inherit-from-host' },
        });
      });`,
    }),
  )
  await page.goto(`${app.parentUrl}/generated-embed`)
  const hostHeading = page.getByRole('heading', { name: 'Host heading' })
  await expect(hostHeading).toHaveCSS('color', 'rgb(255, 0, 255)')
  await expect(hostHeading).toHaveCSS('border-top-left-radius', '42px')
  expect(cspErrors).toEqual([])
  await expect(page.locator('[data-hourmere-inline] iframe')).toHaveCount(1)
  const inline = page.frameLocator('[data-hourmere-inline] iframe')
  const title = inline.getByRole('heading', { name: 'Fixture call' })
  await expect(title).toHaveCSS('font-family', /system-ui/)
  await expect(inline.locator('body')).toHaveCSS('background-color', 'rgb(247, 249, 254)')
  await expect(inline.locator('.picker')).toBeVisible()
  await inline.locator('button.day-available').first().click()
  const firstSlot = inline.locator('button.slot').first()
  await expect(firstSlot).toHaveCSS('border-top-left-radius', '0px')
  await expect(firstSlot).toHaveCSS('color', 'rgb(0, 107, 87)')

  await page.emulateMedia({ colorScheme: 'light' })
  await page.getByRole('button', { name: 'Open widget' }).click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()
  const popup = dialog.frameLocator('iframe')
  await expect(popup.getByRole('heading', { name: 'Fixture call' })).toHaveCSS(
    'font-family',
    'monospace',
  )
  await expect(popup.locator('body')).toHaveCSS('background-color', 'rgb(14, 16, 21)')
  await expect(popup.locator('html')).toHaveCSS('--success-border', '#377b54')
  await dialog.getByRole('button', { name: /close/i }).click()
  await expect(dialog).toHaveCount(0)
  await expect(hostHeading).toHaveCSS('color', 'rgb(255, 0, 255)')
  await expect(hostHeading).toHaveCSS('border-top-left-radius', '42px')
  expect(cspErrors).toEqual([])
})

test('iframe query themes follow system changes and fall back to public branding', async ({
  page,
  context,
  app,
}) => {
  const { teamId } = await app.authorizeTeamSession()
  const branding = await page.request.patch(`${app.url}/api/v1/branding`, {
    headers: { Origin: app.url, 'X-Expected-Organization-Id': teamId },
    data: { brandPrimaryColor: '#7B2D8D' },
  })
  expect(branding.ok()).toBe(true)
  await context.clearCookies()

  const target = new URL(`/embed${app.teamPath}`, app.url)
  target.search = new URLSearchParams({
    parentOrigin: app.parentUrl,
    embedId: 'browser-theme-test',
    colorScheme: 'auto',
    accentColor: '#fff',
    fontFamily: 'serif',
    unknownOption: 'ignored',
  }).toString()
  app.setEmbedSnippet(
    `<iframe title="Book" width="360" height="700" src="${target.href.replaceAll('&', '&amp;')}"></iframe>`,
  )
  await page.emulateMedia({ colorScheme: 'light' })
  const warnings: string[] = []
  page.on('console', (message) => {
    if (message.type() === 'warning') warnings.push(message.text())
  })
  await page.goto(`${app.parentUrl}/generated-embed`)
  const frame = page.frameLocator('iframe')
  await expect(frame.getByRole('heading', { name: 'Team fixture call' })).toHaveCSS(
    'font-family',
    /system-ui/,
  )
  await expect(frame.locator('body')).toHaveCSS('background-color', 'rgb(247, 249, 254)')
  await frame.locator('button.day-available').first().click()
  const firstSlot = frame.locator('button.slot').first()
  await expect(firstSlot).toHaveCSS('color', 'rgb(123, 45, 141)')
  expect(warnings.some((message) => /fontFamily/.test(message))).toBe(true)
  expect(warnings.some((message) => /unknownOption/.test(message))).toBe(false)

  await page.emulateMedia({ colorScheme: 'dark' })
  await expect(frame.locator('body')).toHaveCSS('background-color', 'rgb(14, 16, 21)')
  await expect(firstSlot).toHaveCSS('color', 'rgb(255, 255, 255)')
})
