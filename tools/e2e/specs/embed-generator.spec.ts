import { createServer } from 'node:http'
import { expect, fillInvitee, pickSlot, test } from '../fixtures.ts'
import { listenOwned } from '../listeners.ts'

for (const mode of ['inline', 'popup'] as const) {
  test(`copied ${mode} code books on an allowed website and is rejected elsewhere`, async ({
    page,
    context,
    app,
  }) => {
    await app.authorizeTeamSession()
    await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: app.url })
    // The native clipboard is shared by all Chrome contexts. Observe this page's
    // successful write before another worker can replace the system clipboard.
    await page.addInitScript((origin) => {
      if (location.origin !== origin || window.top !== window) return
      const write = navigator.clipboard.writeText.bind(navigator.clipboard)
      let copied = ''
      navigator.clipboard.writeText = async (text) => {
        await write(text)
        copied = text
      }
      Object.defineProperty(window, 'copiedEmbedCode', { get: () => copied })
    }, app.url)
    await page.goto(`${app.url}/app/event-types`)
    await page
      .getByRole('button', { name: 'More actions for Team fixture call', exact: true })
      .click()
    await page.getByRole('menuitem', { name: 'Embed', exact: true }).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog.getByText(app.parentUrl, { exact: true })).toBeVisible()
    await dialog.getByLabel('Embed mode', { exact: true }).selectOption(mode)
    if (mode === 'inline') {
      await expect(dialog.getByLabel('Initial height (pixels)')).toHaveValue('720')
      await dialog.getByLabel('Initial height (pixels)').fill('840')
    } else {
      await expect(dialog.getByLabel('Button text', { exact: true })).toHaveValue('Book a meeting')
      await dialog.getByLabel('Button text', { exact: true }).fill('Book <our> meeting & chat')
    }
    const displayed = await dialog.getByLabel('Embed code', { exact: true }).inputValue()
    await dialog.getByRole('button', { name: 'Copy embed code', exact: true }).click()
    await expect(dialog.getByRole('status').filter({ hasText: /^Copied$/ })).toBeVisible()
    const copied = await page.evaluate(
      () => (window as typeof window & { copiedEmbedCode: string }).copiedEmbedCode,
    )
    expect(copied).toBe(displayed)
    expect(copied).toContain(`data-hourmere-${mode}`)
    expect(copied).toContain(`${app.url}${app.teamPath}`)
    if (mode === 'inline') expect(copied).toContain('data-hourmere-height="840"')
    else expect(copied).toContain('Book &lt;our&gt; meeting &amp; chat')
    // Put the inline embed below Chrome's lazy-load margin, as on a long host page.
    const hostMarkup = mode === 'inline' ? `<div style="height: 12000px"></div>${copied}` : copied
    app.setEmbedSnippet(hostMarkup)
    const iframe = page.locator('iframe')
    const frame = iframe.contentFrame()
    async function openHost(url: string) {
      await page.goto(url, { waitUntil: 'domcontentloaded' })
      if (mode === 'popup')
        await page.getByRole('button', { name: 'Book <our> meeting & chat', exact: true }).click()
      await expect(iframe).toHaveCount(1)
      if (mode === 'inline') await iframe.scrollIntoViewIfNeeded()
    }
    // The copied bytes are served as HTML by the owned parent server, including its script.
    // Remove the host session so the booking also proves anonymous invitee access.
    await context.clearCookies()
    await openHost(`${app.parentUrl}/generated-embed`)
    await pickSlot(frame, page)
    await fillInvitee(frame)
    await frame.getByRole('button', { name: 'Confirm booking', exact: true }).click()
    await expect(frame.getByRole('heading', { name: 'You’re booked', exact: true })).toBeVisible()
    expect(await app.rows()).toEqual([{ source: 'embed', status: 'confirmed' }])

    // A third owned listener gives the copied code a real, unlisted parent origin.
    // Keep the loopback hostname consistent so browser network policy does not
    // intercept the request before Hourmere can enforce its own origin allow list.
    const refusedParent = await listenOwned(
      createServer((_request, response) => {
        response.setHeader('Content-Type', 'text/html; charset=utf-8')
        response.setHeader('Cache-Control', 'no-store')
        response.end(
          `<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Disallowed website</title><body>${hostMarkup}</body></html>`,
        )
      }),
    )
    try {
      expect(refusedParent.url).not.toBe(new URL(app.url).origin)
      expect(refusedParent.url).not.toBe(new URL(app.parentUrl).origin)
      const refusedUrl = `${refusedParent.url}/generated-embed`
      // Bypass the fixture's external-request guard for this owned document only.
      await page.route(refusedUrl, (route) => route.continue())
      const [response] = await Promise.all([
        page.waitForResponse((response) => {
          const url = new URL(response.url())
          return (
            response.request().isNavigationRequest() &&
            url.origin === app.url &&
            url.pathname === `/embed${app.teamPath}` &&
            url.searchParams.get('parentOrigin') === refusedParent.url
          )
        }),
        openHost(refusedUrl),
      ])
      expect(response.status()).toBe(403)
      // Chromium may substitute its own error document for a denied frame. Inspect
      // the same real URL directly as well to verify the server's denial contract.
      const denial = await page.request.get(response.url())
      expect(denial.status()).toBe(403)
      expect(await denial.json()).toEqual({ error: 'embedding_not_allowed' })
      expect(denial.headers()['x-frame-options']).toBe('DENY')
      await expect(frame.locator('.calendar-month')).toHaveCount(0)
      expect(await app.rows()).toEqual([{ source: 'embed', status: 'confirmed' }])
    } finally {
      await refusedParent.close()
    }
  })
}
