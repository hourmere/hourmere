import type { Locator, Page, Request, Response } from '@playwright/test'
import { bookingEdge } from '../custom-domain-fixture.ts'
import { expect, type FixtureApp, fillInvitee, pickSlot, test } from '../fixtures.ts'

test.use({ customBookingDomain: true, recurringBookingsEnabled: true })

async function suggestion(page: Page, app: FixtureApp) {
  const start = Temporal.Now.instant().add({ hours: 48 })
  const range = new URLSearchParams({
    start: start.toString(),
    end: start.add({ hours: 168 }).toString(),
    durationMinutes: '30',
  })
  const result = await page.request.get(
    `${app.url}/api/v1/public${app.personalPath}/slots?${range}`,
  )
  expect(result.status()).toBe(200)
  const { data } = (await result.json()) as { data: { start: string; end: string }[] }
  const slot = data[0]
  if (!slot) throw new Error('No fixture slot')
  const hints = new URLSearchParams({ start: slot.start, durationMinutes: '30' })
  return { ...slot, address: `${app.personalPath}?${hints}` }
}

function isolated(response: Response | null) {
  expect(response?.status()).toBe(200)
  const headers = response?.headers()
  expect(headers?.['referrer-policy']).toBe('no-referrer')
  expect(headers?.['cache-control']).toBe('no-store')
  expect(headers?.['x-content-type-options']).toBe('nosniff')
  expect(Boolean(headers?.['set-cookie'])).toBe(false)
  return headers?.['content-security-policy'] ?? ''
}

async function openOutside(page: Page, link: Locator) {
  await expect(link).toHaveAttribute('target', '_blank')
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer')
  const opened = page.waitForEvent('popup')
  await link.click()
  const popup = await opened
  await popup.waitForLoadState()
  expect(await popup.evaluate(() => !window.opener && !document.referrer)).toBe(true)
  return popup
}

test('a suggested slot works without third-party cookies and keeps confirmation and private actions on main', async ({
  page,
  context,
  app,
}) => {
  const { main, shell } = bookingEdge(app.url)
  const slot = await suggestion(page, app)
  await app.configureSuccessRedirect(true)
  const session = await context.newCDPSession(page)
  await session.send('Network.setCookieControls', { enableThirdPartyCookieRestriction: true })
  await context.addCookies([
    { name: 'fixture', value: 'present', url: main, sameSite: 'None', secure: true },
  ])
  await page.addInitScript(() => {
    if (window === window.top)
      window.addEventListener('message', () => {
        document.documentElement.dataset.messageReceived = 'yes'
      })
  })
  let continuations = 0
  await context.route('https://continuation.example/**', async (route) => {
    continuations++
    await route.fulfill({ contentType: 'text/html', body: '<title>Fixture destination</title>' })
  })
  const requests: Request[] = []
  page.on('request', (request) => requests.push(request))
  const documentResponse = page.waitForResponse((r) =>
    new URL(r.url()).pathname.startsWith('/booking/frame/'),
  )
  const address = shell + slot.address
  const outer = await page.goto(address)
  const shellPolicy = isolated(outer)
  expect(shellPolicy).toContain("default-src 'none'")
  expect(shellPolicy).toContain("frame-ancestors 'none'")
  expect(shellPolicy).toContain(`frame-src ${main};`)
  expect(shellPolicy).toContain("style-src 'sha256-")
  expect(outer?.headers()['x-frame-options']).toBe('DENY')
  const documentResult = await documentResponse
  expect(isolated(documentResult)).toContain(`frame-ancestors ${shell}`)
  expect(documentResult.headers()['x-frame-options']).toBeUndefined()
  const frame = page.frameLocator('iframe[title="Booking form"]')
  const confirm = frame.getByRole('button', { name: 'Confirm booking', exact: true })
  await expect(confirm).toBeVisible()
  await expect(frame.locator('.public-brand-logo img')).toBeVisible()
  expect(await frame.locator('body').evaluate(() => !document.cookie && !document.referrer)).toBe(
    true,
  )
  expect(await app.rows()).toEqual([])
  expect(
    requests.some((r) => {
      const url = new URL(r.url())
      return (
        url.pathname.endsWith('/slots') &&
        url.searchParams.get('start') === slot.start &&
        Temporal.Instant.compare(url.searchParams.get('end') ?? '', slot.end) === 0
      )
    }),
  ).toBe(true)
  await fillInvitee(frame)
  await confirm.click()
  await expect(frame.getByRole('heading', { name: 'You’re booked' })).toBeVisible()
  expect(await app.rows()).toEqual([{ source: 'web', status: 'confirmed' }])
  expect(continuations).toBe(0)
  const pinned = new URL(documentResult.url()).searchParams.get('context')
  expect(Boolean(pinned)).toBe(true)
  for (const request of requests) {
    const url = new URL(request.url())
    if (url.origin === shell) {
      expect(request.url() === address && request.method() === 'GET').toBe(true)
      continue
    }
    expect(url.origin).toBe(main)
    if (!url.pathname.startsWith('/api/')) continue
    const headers = await request.allHeaders()
    expect(Boolean(headers.cookie || headers.authorization || headers.referer)).toBe(false)
    if (url.pathname === '/api/v1/instance') continue
    expect(url.pathname.startsWith('/api/v1/public/')).toBe(true)
    expect(headers['x-hourmere-booking-context'] === pinned).toBe(true)
    if (request.method() === 'POST') {
      expect(headers.origin).toBe(main)
      expect(headers['content-type']).toMatch(/^application\/json/)
    }
  }
  expect(
    await page.evaluate(() => {
      const iframe = document.querySelector('iframe')
      return (
        iframe?.contentDocument === null &&
        !document.querySelector('script') &&
        !document.documentElement.dataset.messageReceived &&
        !/fixture-invitee|token=|continuation\.example|Fixture Invitee/.test(
          document.documentElement.outerHTML,
        )
      )
    }),
  ).toBe(true)
  const destination = await openOutside(
    page,
    frame.getByRole('link', { name: 'Continue to continuation.example' }),
  )
  expect(continuations).toBe(1)
  expect(new URL(destination.url()).searchParams.get('start')).toBe(slot.start)
  await destination.close()
  const cancel = await openOutside(
    page,
    frame.getByRole('link', { name: 'Cancel booking', exact: true }),
  )
  await expect(cancel.getByRole('heading', { name: 'Cancel this booking?' })).toBeVisible()
  expect(cancel.url() === `${main}/booking`).toBe(true)
  await cancel.close()
  const manage = await openOutside(
    page,
    frame.getByRole('link', { name: 'Manage booking', exact: true }),
  )
  await expect(manage.getByRole('heading', { name: 'Your booking', exact: true })).toBeVisible()
  expect(manage.url() === `${main}/booking`).toBe(true)
  expect(await manage.evaluate(() => document.cookie.includes('fixture=present'))).toBe(true)
  await manage.getByRole('button', { name: 'Reschedule', exact: true }).click()
  await pickSlot(manage, manage)
  await manage.getByRole('button', { name: 'Confirm new time' }).click()
  await expect(manage.getByText('Your booking is moved to the new time.')).toBeVisible()
  await manage.getByRole('button', { name: 'Cancel booking', exact: true }).click()
  await expect(manage.getByRole('heading', { name: 'Cancel this booking?' })).toBeVisible()
  await manage.getByRole('button', { name: 'Cancel booking', exact: true }).click()
  await expect(manage.getByRole('heading', { name: 'Cancelled booking' })).toBeVisible()
  expect(await app.rows()).toEqual([
    { source: 'web', status: 'cancelled' },
    { source: 'web', status: 'cancelled' },
  ])
  expect(page.url()).toBe(address)
})

test('a blocked logo leaves a usable, keyboard-accessible series form and an outside manage link', async ({
  page,
  app,
}) => {
  await app.configureRecurrence()
  const { main, shell } = bookingEdge(app.url)
  let blocked = false
  await page.route('**/api/v1/public/branding/**', async (route) => {
    blocked = true
    await route.abort('blockedbyclient')
  })
  const posts: string[] = []
  page.on('request', (request) => {
    if (request.method() === 'POST' && request.headers()['x-hourmere-booking-context'])
      posts.push(new URL(request.url()).pathname)
  })
  await page.goto(shell + app.personalPath)
  const frame = page.frameLocator('iframe[title="Booking form"]')
  const repeat = frame.getByLabel('Repeat', { exact: true })
  await expect(repeat).toBeVisible()
  await expect.poll(() => blocked).toBe(true)
  await expect(frame.locator('.public-brand-logo')).toHaveCount(0)
  expect(
    await frame
      .locator('body')
      .evaluate(
        () =>
          document.documentElement.scrollWidth <= document.documentElement.clientWidth &&
          !document.body.textContent.includes('/branding/'),
      ),
  ).toBe(true)
  await page.keyboard.press('Tab')
  // The frame is cross-site, so its process takes focus after the key press returns.
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.tagName === 'IFRAME'))
    .toBe(true)
  await repeat.selectOption({ label: 'Weekly' })
  await frame.getByLabel('Number of occurrences', { exact: true }).selectOption('2')
  await pickSlot(frame, page)
  await frame.getByRole('button', { name: 'Preview dates' }).click()
  await expect(frame.getByText('All dates are available.')).toBeVisible()
  await fillInvitee(frame)
  await frame.getByRole('button', { name: 'Confirm series' }).click()
  await expect(frame.getByRole('heading', { name: 'Series confirmed' })).toBeVisible()
  expect(posts).toEqual(
    ['series-preview', 'booking-series'].map(
      (suffix) => `/api/v1/public${app.personalPath}/${suffix}`,
    ),
  )
  const manage = await openOutside(page, frame.getByRole('link', { name: 'Manage series' }))
  await expect(manage.getByRole('heading', { name: 'Occurrence 1 of 2' })).toBeVisible()
  expect(manage.url() === `${main}/series/manage`).toBe(true)
  expect(page.url()).toBe(shell + app.personalPath)
})

test('CSP blocks a different parent and the visible fallback works from the keyboard', async ({
  page,
  app,
}) => {
  const { main, denied } = bookingEdge(app.url)
  let formReads = 0
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.startsWith('/api/')) formReads++
  })
  const documentResult = page.waitForResponse((r) =>
    new URL(r.url()).pathname.startsWith('/booking/frame/'),
  )
  const address = `${app.personalPath}?language=zh-CN`
  await page.goto(`${denied + address}&returnTo=ignored#private`)
  expect((await documentResult).status()).toBe(200)
  await expect(page.locator('iframe')).toHaveAccessibleName('预约表单')
  await expect.poll(() => page.frames().some((f) => f.url().startsWith('chrome-error:'))).toBe(true)
  expect(formReads).toBe(0)
  const fallback = page.getByRole('link', { name: '在 Hourmere 打开', exact: true })
  await expect(fallback).toBeInViewport({ ratio: 1 })
  await expect(fallback).toHaveAttribute('href', main + address)
  await page.keyboard.press('Tab')
  if (!(await fallback.evaluate((link) => link === document.activeElement)))
    await page.keyboard.press('Tab')
  await expect(fallback).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(page.locator('.calendar-month')).toBeVisible()
  expect(page.url()).toBe(main + address)
})

test('history changes require new admission and stale form requests never resume unbound', async ({
  page,
  app,
}) => {
  const { shell } = bookingEdge(app.url)
  await page.goto(shell + app.personalPath)
  const frame = page.frameLocator('iframe')
  await expect(frame.getByRole('grid')).toBeVisible()
  await expect(frame.locator('.calendar-grid[aria-busy="true"]')).toHaveCount(0)
  await expect(frame.locator('.public-brand-logo img')).toBeVisible()
  let reads = 0
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.startsWith('/api/')) reads++
  })
  const rejected = page.waitForResponse(
    (response) => response.request().isNavigationRequest() && response.status() === 404,
  )
  await frame
    .locator('body')
    .evaluate(() => history.pushState(null, '', `${location.search}&tampered=1`))
  const failure = await rejected
  expect(failure.headers()['x-hourmere-frame-invalid']).toBe('1')
  expect(failure.headers()['x-frame-options']).toBe('DENY')
  expect(reads).toBe(0)
  await expect(page.getByRole('link', { name: 'Open on Hourmere' })).toBeVisible()
  // This traverses the subframe's history only, without a top-level navigation.
  const fresh = page.waitForResponse(
    (response) =>
      response.request().isNavigationRequest() &&
      response.status() === 200 &&
      new URL(response.url()).pathname.startsWith('/booking/frame/'),
  )
  await page.evaluate(() => history.back())
  await fresh
  await expect(frame.getByRole('grid')).toBeVisible()
  expect(reads).toBeGreaterThan(0)
  expect(await app.rows()).toEqual([])
})

test('a rejected context stops submission without retrying or carrying the draft to main', async ({
  page,
  app,
}) => {
  const { shell, main } = bookingEdge(app.url)
  const slot = await suggestion(page, app)
  const frame = page.frameLocator('iframe')
  await page.goto(shell + slot.address)
  await fillInvitee(frame)
  let writes = 0
  page.on('request', (request) => {
    if (request.method() === 'POST') writes++
  })
  const endpoint = `${main}/api/v1/public${app.personalPath}/bookings`
  await page.route(endpoint, (route) =>
    route.fallback({
      headers: { ...route.request().headers(), 'x-hourmere-booking-context': 'invalid' },
    }),
  )
  const rejected = page.waitForResponse(endpoint)
  await frame.getByRole('button', { name: 'Confirm booking', exact: true }).click()
  const failure = await rejected
  expect(failure.status()).toBe(404)
  expect(failure.headers()['x-hourmere-frame-invalid']).toBe('1')
  await expect(frame.getByRole('alert')).toHaveText('This booking link is unavailable')
  await expect(frame.getByRole('textbox')).toHaveCount(0)
  const fallback = frame.getByRole('link', { name: 'Open on Hourmere', exact: true })
  expect((await fallback.getAttribute('href')) === main + slot.address).toBe(true)
  const fresh = await openOutside(page, fallback)
  await expect(fresh.getByLabel('Your name', { exact: true })).toHaveValue('')
  await expect(fresh.getByLabel('Email', { exact: true })).toHaveValue('')
  expect(writes).toBe(1)
  expect(await app.rows()).toEqual([])
})
