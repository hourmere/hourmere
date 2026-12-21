import { expect, fillInvitee, pickSlot, test, waitUntilAtRest } from '../fixtures.ts'

test.describe('phone booking actions', () => {
  test.use({ viewport: { width: 360, height: 640 }, hasTouch: true })

  test('keeps Email clear on short screens and holds the dock during rotation', async ({
    page,
    app,
  }) => {
    await page.setViewportSize({ width: 360, height: 256 })
    await page.goto(app.url + app.personalPath)
    await pickSlot(page, page)
    const email = page.getByRole('textbox', { name: 'Email', exact: true })
    const actions = page.locator('.booking-form-actions')
    await waitUntilAtRest(email)
    const field = await email.boundingBox()
    const bar = await actions.boundingBox()
    if (!field || !bar) throw new Error('Expected visible booking controls')
    expect(field.y + field.height).toBeLessThanOrEqual(bar.y)

    await page.setViewportSize({ width: 360, height: 640 })
    await expect(actions).toHaveCSS('position', 'fixed')
    const top = () => actions.evaluate((element) => element.getBoundingClientRect().top)
    const before = await top()
    await email.dispatchEvent('touchstart')
    await page.setViewportSize({ width: 568, height: 360 })
    expect(await top()).toBeCloseTo(before, 0)
    await email.dispatchEvent('touchcancel')
    await expect.poll(top).toBeLessThan(360)
  })

  test('the first tap on Email focuses it while the visual viewport changes', {
    tag: '@cross-engine',
  }, async ({ page, app }) => {
    await page.goto(app.url + app.personalPath)
    // Model a rounded scale on entry that settles to 1 on the first touch.
    const entry = await page.evaluateHandle(() => {
      const viewport = window.visualViewport
      if (!viewport) throw new Error('Expected a visual viewport')
      Object.defineProperty(viewport, 'scale', { configurable: true, value: 1.0000001 })
      const state = { docked: false, reserved: false }
      document.addEventListener('focusin', (event) => {
        if (!(event.target instanceof Element && event.target.matches('.details-step h2'))) return
        const bar = document.querySelector('.booking-form-actions')
        const root = document.querySelector('.public')
        if (!bar || !root) return
        const height = bar.getBoundingClientRect().height
        state.docked = getComputedStyle(bar).position === 'fixed'
        state.reserved =
          Number.parseFloat(getComputedStyle(root).paddingBottom) >= height &&
          Number.parseFloat(getComputedStyle(document.documentElement).scrollPaddingBottom) >=
            height
      })
      return state
    })
    await pickSlot(page, page)
    await expect(page.getByRole('heading', { name: 'Your details' })).toBeFocused()
    expect(await entry.jsonValue()).toEqual({ docked: true, reserved: true })

    const email = page.getByRole('textbox', { name: 'Email', exact: true })
    const actions = page.locator('.booking-form-actions')
    await waitUntilAtRest(email)
    const field = await email.boundingBox()
    const bar = await actions.boundingBox()
    if (!field || !bar) throw new Error('Expected visible booking controls')
    expect(field.y).toBeGreaterThanOrEqual(0)
    expect(field.y + field.height).toBeLessThanOrEqual(bar.y)
    expect(bar.y + bar.height).toBeCloseTo(640, 0)

    // Chrome has no software keyboard here. Shrink the visual viewport so an
    // immediate reposition would put Confirm directly under the finger.
    const x = field.x + field.width / 2
    const y = field.y + field.height / 2
    const visibleHeight = y + bar.height / 2
    const hit = await email.evaluateHandle(
      (input, { x, y, height }) => {
        const viewport = window.visualViewport
        if (!viewport) throw new Error('Expected a visual viewport')
        const state = { duringTouch: false, beforeClick: false }
        window.addEventListener(
          'touchstart',
          () => {
            Reflect.deleteProperty(viewport, 'scale')
            Object.defineProperty(viewport, 'height', { configurable: true, value: height })
            viewport.dispatchEvent(new Event('resize'))
            state.duringTouch = document.elementFromPoint(x, y) === input
          },
          { once: true },
        )
        window.addEventListener(
          'click',
          () => {
            state.beforeClick = document.elementFromPoint(x, y) === input
          },
          { capture: true, once: true },
        )
        return state
      },
      { x, y, height: visibleHeight },
    )
    // Tap the original coordinates without Playwright scrolling or retrying.
    await page.touchscreen.tap(x, y)
    await expect(email).toBeFocused()
    expect(await hit.jsonValue()).toEqual({ duringTouch: true, beforeClick: true })
    const summary = page.locator('.booking-form .error-summary')
    await expect(summary).toHaveCount(0)
    await expect
      .poll(() => actions.evaluate((element) => element.getBoundingClientRect().bottom))
      .toBeCloseTo(visibleHeight, 0)
    await actions.getByRole('button', { name: 'Confirm booking' }).tap()
    await expect(summary).toBeVisible()
  })
})

for (const kind of ['personal', 'team'] as const)
  test(`anonymous ${kind} booking uses the real API without a session`, {
    tag: kind === 'personal' ? '@cross-engine' : [],
  }, async ({ page, app }) => {
    let sessionReads = 0
    let bookedTimeZone: unknown
    page.on('request', (request) => {
      const path = new URL(request.url()).pathname
      if (path === '/api/v1/me' || path.startsWith('/api/auth/')) sessionReads++
      if (kind === 'personal' && path.endsWith('/bookings') && request.method() === 'POST') {
        bookedTimeZone = request.postDataJSON()?.invitee?.timeZone
      }
    })
    const slots = page.waitForResponse(
      (response) => response.url().includes('/slots') && response.status() === 200,
    )
    await page.goto(app.url + (kind === 'team' ? app.teamPath : app.personalPath))
    await slots
    // The language control stays in a compact top-right header at both project widths.
    const header = page.locator('.public-language')
    const language = header.getByRole('button', { name: 'Language: English' })
    await expect(language).toBeVisible()
    const headerBox = await header.boundingBox()
    const languageBox = await language.boundingBox()
    const cardBox = await page.locator('.booking-layout').boundingBox()
    const mainBox = await page.locator('.public-main').boundingBox()
    expect(Boolean(headerBox && languageBox && cardBox && mainBox)).toBe(true)
    if (headerBox && languageBox && cardBox && mainBox) {
      expect(headerBox.y).toBeLessThan(20)
      expect(headerBox.height).toBeLessThan(80)
      expect(languageBox.x + languageBox.width).toBeGreaterThan(mainBox.x + mainBox.width - 50)
      expect(cardBox.y).toBeGreaterThanOrEqual(headerBox.y + headerBox.height)
      expect(cardBox.y).toBeLessThan(160)
    }
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
      ),
    ).toBe(true)
    if (kind === 'personal') {
      const zone = page.getByRole('button', { name: /^Time zone/ })
      await expect(zone).toContainText('UTC')
      await zone.click()
      const search = page.getByRole('combobox', { name: 'Search time zones' })
      await search.fill('Tokyo')
      await page.getByRole('option', { name: /Tokyo/ }).click()
      await expect(zone).toContainText('Asia/Tokyo')
      await expect(zone).toHaveAttribute('aria-expanded', 'false')
    }
    await pickSlot(page, page)
    await expect(page.getByRole('button', { name: 'Add a guest' })).toHaveCount(0)
    await fillInvitee(page)
    await page.getByRole('button', { name: 'Confirm booking' }).click()
    await expect(page.getByRole('heading', { name: 'You’re booked', exact: true })).toBeVisible()
    if (kind === 'personal') {
      expect(bookedTimeZone).toBe('Asia/Tokyo')
      const when = page.locator('.details-row').filter({
        has: page.getByText('When', { exact: true }),
      })
      await expect(when).toContainText('Asia/Tokyo, GMT+09:00')
    }
    expect(sessionReads).toBe(0)
    expect(await app.rows()).toEqual([{ source: 'web', status: 'confirmed' }])
  })

test('an invitee can reschedule then cancel through a scrubbed manage-token fragment', {
  tag: '@cross-engine',
}, async ({ page, app }) => {
  const managedRequests: { hasHeader: boolean; queryHasToken: boolean; hasReferrer: boolean }[] = []
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (!url.pathname.startsWith('/api/v1/bookings/manage')) return
    const headers = request.headers()
    managedRequests.push({
      hasHeader: Boolean(headers['x-manage-token']),
      queryHasToken: [...url.searchParams.keys()].some((key) => /token/i.test(key)),
      hasReferrer: Boolean(headers.referer),
    })
  })
  const slots = page.waitForResponse((r) => r.url().includes('/slots') && r.status() === 200)
  await page.goto(app.url + app.personalPath)
  await slots
  const calendar = page.getByRole('grid')
  await expect(calendar.locator('button.day-available').first()).toBeVisible()
  await expect(calendar.getByRole('columnheader').first()).toHaveAttribute('abbr', 'Sunday')
  const middle = calendar.locator('button[data-day$="-15"]')
  const middleDay = await middle.getAttribute('data-day')
  if (!middleDay) throw new Error('Expected the middle day of the booking calendar')
  const middleDate = Temporal.PlainDate.from(middleDay)
  const sunday = middleDate.subtract({ days: middleDate.dayOfWeek % 7 })
  await middle.press('Home')
  await expect(calendar.locator(`[data-day="${sunday}"]`)).toBeFocused()
  await page.keyboard.press('End')
  await expect(calendar.locator(`[data-day="${sunday.add({ days: 6 })}"]`)).toBeFocused()

  await pickSlot(page, page)
  await fillInvitee(page)
  await page.getByRole('button', { name: 'Confirm booking' }).click()
  await expect(page.getByRole('heading', { name: 'You’re booked', exact: true })).toBeVisible()
  const summaryTime = page.locator('.booking-details dd').filter({ has: page.locator('time') })
  await expect(summaryTime).toContainText(/\b(?:AM|PM)\b/)
  const originalStart = await summaryTime.locator('time').getAttribute('datetime')
  if (!originalStart) throw new Error('Expected the confirmed booking start')
  const managePage = `${app.url}/booking`
  const link = await page.getByLabel('Your link to change or cancel this booking').inputValue()
  expect(link.startsWith(`${managePage}#token=`)).toBe(true)
  await page.goto(managePage)
  await expect(page.getByRole('heading', { name: 'Open your booking link' })).toBeVisible()
  // Passing the fragment to browser code keeps it out of navigation diagnostics.
  await page.evaluate((hash) => {
    window.location.hash = hash
  }, link.slice(managePage.length))
  await expect.poll(() => page.evaluate(() => window.location.hash === '')).toBe(true)
  await expect(page.getByRole('heading', { name: 'Your booking', exact: true })).toBeVisible()
  await expect(summaryTime).toContainText(/\b(?:AM|PM)\b/)
  await expect(summaryTime.locator('time')).toHaveAttribute('datetime', originalStart)
  const movingSlots = page.waitForResponse((r) => r.url().includes('/slots') && r.status() === 200)
  await page.getByRole('button', { name: 'Reschedule', exact: true }).click()
  await movingSlots
  await pickSlot(page, page)
  await page.getByRole('button', { name: 'Confirm new time', exact: true }).click()
  await expect(
    page.getByText('Your booking is moved to the new time.', { exact: true }),
  ).toBeVisible()
  await expect(summaryTime).toContainText(/\b(?:AM|PM)\b/)
  await expect(summaryTime.locator('time')).not.toHaveAttribute('datetime', originalStart)
  await page.getByRole('button', { name: 'Cancel booking', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Cancel this booking?' })).toBeVisible()
  await page.getByLabel(/Reason/).fill('Fixture cleanup')
  await page.getByRole('button', { name: 'Cancel booking', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Cancelled booking', exact: true })).toBeVisible()
  expect(await app.rows()).toEqual([
    { source: 'web', status: 'cancelled' },
    { source: 'web', status: 'cancelled' },
  ])
  expect(managedRequests.length >= 4).toBe(true)
  expect(managedRequests.every((r) => r.hasHeader && !r.queryHasToken && !r.hasReferrer)).toBe(true)
})

test('a host moves a booking on the web and the original invitee link opens its successor', async ({
  page,
  app,
}) => {
  await page.goto(app.url + app.personalPath)
  await pickSlot(page, page)
  await fillInvitee(page)
  const creating = page.waitForResponse(
    (response) => response.request().method() === 'POST' && response.url().endsWith('/bookings'),
  )
  await page.getByRole('button', { name: 'Confirm booking' }).click()
  const original = (await (await creating).json()) as {
    booking: { id: string; start: string }
  }
  await expect(page.getByRole('heading', { name: 'You’re booked', exact: true })).toBeVisible()
  const inviteeLink = await page
    .getByLabel('Your link to change or cancel this booking')
    .inputValue()
  expect(Boolean(new URL(inviteeLink).hash)).toBe(true)

  await app.authorizeHost()
  const hostRequests: { hasManageToken: boolean }[] = []
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname
    if (!path.startsWith(`/api/v1/bookings/${original.booking.id}/`)) return
    const headers = request.headers()
    hostRequests.push({
      hasManageToken: Boolean(headers['x-manage-token']),
    })
  })
  await page.goto(`${app.url}/app/bookings/${original.booking.id}`)
  const slots = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === `/api/v1/bookings/${original.booking.id}/slots` &&
      response.status() === 200,
  )
  await page.getByRole('button', { name: 'Reschedule', exact: true }).click()
  await slots
  await pickSlot(page, page)
  const moving = page.waitForResponse(
    (response) =>
      response.request().method() === 'POST' &&
      new URL(response.url()).pathname === `/api/v1/bookings/${original.booking.id}/reschedule`,
  )
  await page.getByRole('button', { name: 'Confirm new time', exact: true }).click()
  const response = await moving
  expect(response.status()).toBe(200)
  const moved = (await response.json()) as {
    booking: { id: string; start: string; status: string; rescheduledFromId: string }
    manageToken: unknown
  }
  expect(moved.manageToken === null).toBe(true)
  expect(moved.booking.id !== original.booking.id).toBe(true)
  expect(moved.booking.start !== original.booking.start).toBe(true)
  expect(moved.booking.status).toBe('confirmed')
  expect(moved.booking.rescheduledFromId).toBe(original.booking.id)
  expect(response.request().postDataJSON()).toEqual({ start: moved.booking.start })
  await expect(page).toHaveURL(`${app.url}/app/bookings/${moved.booking.id}`)
  await expect(
    page.getByText('The booking is moved to the new time.', { exact: true }),
  ).toBeVisible()
  await expect(page.locator('.when time')).toHaveAttribute('datetime', moved.booking.start)
  expect(hostRequests.length >= 2).toBe(true)
  expect(hostRequests.every((request) => !request.hasManageToken)).toBe(true)

  await page.goto(`${app.url}/booking`)
  await expect(page.getByRole('heading', { name: 'Open your booking link' })).toBeVisible()
  const opening = page.waitForResponse(
    (result) => new URL(result.url()).pathname === '/api/v1/bookings/manage',
  )
  await page.evaluate((link) => {
    window.location.hash = new URL(link).hash
  }, inviteeLink)
  const opened = await opening
  expect(opened.status()).toBe(200)
  expect(Boolean(opened.request().headers().authorization)).toBe(false)
  const managed = (await opened.json()) as { id: string; start: string; status: string }
  expect(managed.id).toBe(moved.booking.id)
  expect(managed.start).toBe(moved.booking.start)
  expect(managed.status).toBe('confirmed')
  await expect(page.getByRole('heading', { name: 'Your booking', exact: true })).toBeVisible()
  await expect(page.locator('.booking-details time')).toHaveAttribute(
    'datetime',
    moved.booking.start,
  )
  await expect(page.getByRole('button', { name: 'Reschedule', exact: true })).toBeVisible()
  expect(await page.evaluate(() => window.location.hash === '')).toBe(true)
  expect((await app.bookingState()).successors).toBe(1)
  expect(await app.rows()).toEqual([
    { source: 'web', status: 'cancelled' },
    { source: 'api', status: 'confirmed' },
  ])
})

test('a stale public form recovers from a real database booking conflict', async ({
  page,
  context,
  app,
}) => {
  const second = await context.newPage()
  for (const current of [page, second]) {
    const slots = current.waitForResponse((r) => r.url().includes('/slots') && r.status() === 200)
    await current.goto(app.url + app.personalPath)
    await slots
    await pickSlot(current, current)
    await fillInvitee(current)
  }
  await page.getByRole('button', { name: 'Confirm booking' }).click()
  await expect(page.getByRole('heading', { name: 'You’re booked', exact: true })).toBeVisible()
  const conflict = second.waitForResponse(
    (response) => response.request().method() === 'POST' && response.url().endsWith('/bookings'),
  )
  await second.getByRole('button', { name: 'Confirm booking' }).click()
  const response = await conflict
  expect(response.status()).toBe(409)
  expect(((await response.json()) as { error: string }).error).toBe('slot_unavailable')
  await expect(
    second.getByText('That time is no longer available. Please pick another one.', { exact: true }),
  ).toBeVisible()
  expect((await app.rows()).length).toBe(1)
  await expect(second.locator('.calendar-month')).toBeVisible()
  await expect(second.getByRole('button', { name: 'Confirm booking' })).toHaveCount(0)
  await pickSlot(second, second)
  await second.getByRole('button', { name: 'Confirm booking' }).click()
  await expect(second.getByRole('heading', { name: 'You’re booked', exact: true })).toBeVisible()
  expect(await app.rows()).toEqual([
    { source: 'web', status: 'confirmed' },
    { source: 'web', status: 'confirmed' },
  ])
})

test('popup booking keeps completion data private and supports cross-frame Escape', {
  tag: '@cross-engine',
}, async ({ page, app }) => {
  await page.goto(app.parentUrl)
  await page.addStyleTag({
    content: `
      :root { --hm-space-2: 80px; --hm-space-3: 80px; --hm-space-4: 80px; --hm-space-5: 80px; }
      div { text-transform: uppercase; }
      h2 { color: red !important; text-transform: uppercase !important; }
      button { all: unset !important; }
      dialog { display: none !important; }
    `,
  })
  await page.evaluate(() => {
    const policy = document.createElement('meta')
    policy.httpEquiv = 'Content-Security-Policy'
    policy.content = "style-src 'none'"
    document.head.append(policy)
  })
  const opener = page.getByRole('button', { name: 'Book a meeting', exact: true })
  await opener.click()
  const dialog = page.getByRole('dialog'),
    frame = dialog.locator('iframe').contentFrame()
  await expect(dialog).toHaveCSS('color-scheme', 'light dark')
  await expect(dialog.getByRole('heading', { name: 'Book a meeting' })).toHaveCSS(
    'text-transform',
    'none',
  )
  await expect(dialog.getByRole('button', { name: 'Close booking' })).toHaveCSS('width', '44px')
  await expect(dialog.getByRole('button', { name: 'Close booking' })).toHaveCSS('height', '44px')
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme })
    const { actual, expected } = await dialog.evaluate((element) => {
      // Native system colours can differ between browser engines and operating systems.
      const probe = document.createElement('span')
      probe.style.setProperty('color-scheme', 'light dark')
      probe.style.color = 'CanvasText'
      probe.style.backgroundColor = 'Canvas'
      document.body.append(probe)
      const native = getComputedStyle(probe)
      const shell = getComputedStyle(element)
      const header = element.querySelector('header')
      if (!header) throw new Error('Missing widget header')
      const compact = matchMedia('(max-width: 480px), (max-height: 480px)').matches
      const actual = {
        foreground: shell.color,
        background: shell.backgroundColor,
        gap: shell.gap,
        padding: shell.padding,
        headerGap: getComputedStyle(header).gap,
        headerPadding: getComputedStyle(header).padding,
      }
      const expected = {
        foreground: native.color,
        background: native.backgroundColor,
        gap: '12px',
        padding: compact ? '0px' : '16px',
        headerGap: '12px',
        headerPadding: compact ? '8px 12px 0px' : '0px',
      }
      probe.remove()
      return { actual, expected }
    })
    expect(actual, `${colorScheme} popup shell styles`).toEqual(expected)
  }
  await page.emulateMedia({ colorScheme: null })
  const viewport = page.viewportSize()
  if (viewport && viewport.width > 480 && viewport.height > 480) {
    await page.setViewportSize({ ...viewport, width: 800 })
    await expect(dialog).toHaveCSS('width', '776px')
    await page.setViewportSize(viewport)
  }
  await expect(frame.getByRole('heading', { name: 'Fixture call' })).toBeVisible()
  expect(
    await dialog.evaluate((element) => {
      const bounds = element.getBoundingClientRect()
      return bounds.left >= 0 && bounds.right <= innerWidth
    }),
  ).toBe(true)
  expect(
    await frame
      .locator('body')
      .evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth),
  ).toBe(true)
  await frame.getByRole('button', { name: 'Next month', exact: true }).focus()
  await page.keyboard.press('Escape')
  await expect(dialog).toHaveCount(0)
  await expect(opener).toBeFocused()
  await opener.click()
  await dialog.evaluate((element, url) => {
    const state = window as unknown as {
      Hourmere: { openPopup: (options: { url: string }) => unknown }
      retiredCloseCount: number
    }
    state.retiredCloseCount = 0
    element.addEventListener('close', () => state.retiredCloseCount++)
    state.Hourmere.openPopup({ url })
  }, app.url + app.personalPath)
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { retiredCloseCount: number }).retiredCloseCount),
    )
    .toBe(1)
  await expect(dialog).toHaveCount(1)
  const rejected = await dialog.evaluate((element) => {
    const current = element as HTMLDialogElement,
      widget = (
        window as unknown as { Hourmere: { openPopup: (options: { url: string }) => unknown } }
      ).Hourmere
    return [
      'https://*',
      'https://*.example.invalid',
      'https://%2a',
      'https://%2A.example.invalid',
      'https://＊.example.invalid',
      'https://%EF%BC%8A.example.invalid',
      'https://foo.%2a.example.invalid',
      'https://＊。example.invalid',
    ].every((origin) => {
      try {
        widget.openPopup({ url: `${origin}/fixture-host/call` })
        return false
      } catch {
        return current.isConnected && current.open
      }
    })
  })
  expect(rejected).toBe(true)
  await pickSlot(dialog.locator('iframe').contentFrame().locator('body'), page)
  const body = dialog.locator('iframe').contentFrame().locator('body')
  await fillInvitee(body)
  await body.getByRole('button', { name: 'Confirm booking' }).click()
  await expect(body.getByRole('heading', { name: 'You’re booked', exact: true })).toBeVisible()
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (
            window as unknown as { fixtureMessages: Record<string, unknown>[] }
          ).fixtureMessages.filter((value) => value.type === 'hourmere:booked').length,
      ),
    )
    .toBe(1)
  const contract = await page.evaluate(() => {
    const values = (window as unknown as { fixtureMessages: Record<string, unknown>[] })
      .fixtureMessages
    return {
      booked: values.filter((value) => value.type === 'hourmere:booked').length,
      keys: values.every((value) =>
        value.type === 'hourmere:ready'
          ? Object.keys(value).sort().join(',') === 'allowEmbedParent,id,type' &&
            typeof value.allowEmbedParent === 'boolean'
          : Object.keys(value).every((key) => ['type', 'id', 'height'].includes(key)),
      ),
      privateEmail: JSON.stringify(values).includes('fixture-invitee@hourmere.invalid'),
    }
  })
  expect(contract).toEqual({ booked: 1, keys: true, privateEmail: false })
  expect(await app.rows()).toEqual([{ source: 'embed', status: 'confirmed' }])
  await page.getByRole('button', { name: 'Close booking' }).click()
  await expect(opener).toBeFocused()
})

test('account pages require sign-in while public booking remains anonymous', {
  tag: '@cross-engine',
}, async ({ page, app }) => {
  await page.goto(`${app.url}/app/settings`)
  await expect(page.getByRole('heading', { name: 'Sign in to Hourmere' })).toBeVisible()
  expect(new URL(page.url()).pathname).toBe('/sign-in')
})
