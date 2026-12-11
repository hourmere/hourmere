import { randomUUID } from 'node:crypto'
import type { Page, Request } from '@playwright/test'
import type { components } from '../../../apps/web/src/api/schema.d.ts'
import { scanA11y } from '../a11y.ts'
import { expect, pickSlot, test } from '../fixtures.ts'
import { SERIES_MEETINGS, SERIES_PRIVATE_GUEST } from '../host-series-fixture.ts'
import { selectPublicLanguage } from '../public-language.ts'

const pagePath = '/series/manage'
const seriesApi = '/api/v1/booking-series/manage'
const memberApi = '/api/v1/bookings/manage'
const capabilityHeader = 'x-series-manage-token'
const seriesChanged = 'This series changed. Review the latest bookings before trying again.'
const requestChanged =
  'This request expired or changed. Review the latest bookings before trying again.'

const responseFor = (page: Page, pathname: string, method = 'GET') =>
  page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === pathname && response.request().method() === method,
  )

const member = (page: Page, ordinal: number) =>
  page.getByRole('article').filter({
    has: page.getByRole('heading', { name: `Occurrence ${ordinal} of 4`, exact: true }),
  })

async function openPrivateLink(page: Page, origin: string, token: string) {
  const initialRead = responseFor(page, seriesApi)
  const document = await page.goto(`${origin}${pagePath}#${token}`).catch(() => {
    throw new Error('Series capability navigation failed')
  })
  expect(document?.headers()).toMatchObject({
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
    'x-robots-tag': 'noindex, nofollow',
  })
  await expect.poll(() => page.url() === origin + pagePath).toBe(true)
  return initialRead
}

async function expectNoOverflow(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
    ),
  ).toBe(true)
}

async function expectPrivateTransport(requests: Request[], page: Page, token: string) {
  const browserRequests = await Promise.all(
    requests.map(async (request) => ({
      url: request.url(),
      headers: await request.allHeaders(),
      body: request.postData() ?? '',
    })),
  )
  expect(browserRequests.some(({ headers }) => headers[capabilityHeader] === token)).toBe(true)
  expect(
    browserRequests.every(({ url, body }) => !url.includes(token) && !body.includes(token)),
  ).toBe(true)
  expect(
    browserRequests.every(({ url, headers }) => {
      const path = new URL(url).pathname
      const allowed = [seriesApi, memberApi].some(
        (prefix) => path === prefix || path.startsWith(`${prefix}/`),
      )
      return Object.entries(headers).every(
        ([key, value]) =>
          !value.includes(token) || (allowed && key === capabilityHeader && value === token),
      )
    }),
  ).toBe(true)
  expect((await page.content()).includes(token)).toBe(false)
  expect(
    await page.evaluate((secret) => {
      return ![
        ...Object.values(localStorage),
        ...Object.values(sessionStorage),
        document.cookie,
      ].some((value) => String(value).includes(secret))
    }, token),
  ).toBe(true)
}

test.use({ automaticMeet: true })

test('a booker follows the current member, answers host requests and cancels the tail and series', async ({
  app,
  page,
}, info) => {
  if (info.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 700 })
  const { started, movable, failed, pending, manageToken } = await app.hostSeries.seed()
  const firstRequest = await app.hostSeries.request(
    movable.bookingId,
    'Please choose another time.',
  )
  const cancelRequest = await app.hostSeries.request(failed.bookingId, 'Can you cancel this date?')
  const requests: Request[] = []
  const consoleMessages: string[] = []
  page.on('request', (request) => requests.push(request))
  page.on('console', (message) => consoleMessages.push(message.text()))
  page.on('pageerror', (error) => consoleMessages.push(error.message))

  const initial = await openPrivateLink(page, app.url, manageToken)
  expect(initial.status()).toBe(200)
  expect((await initial.json()).access).toBe('booker')
  expect((await initial.request().allHeaders()).referer).toBeUndefined()
  await expect(
    page.getByRole('heading', { name: 'Your booking series', exact: true }),
  ).toBeVisible()
  for (const ordinal of [1, 2, 3, 4]) await expect(member(page, ordinal)).toBeVisible()
  await expect(member(page, 1).getByRole('link', { name: 'Join meeting' })).toHaveAttribute(
    'href',
    SERIES_MEETINGS.started,
  )
  await expect(member(page, 2).getByText('Meeting link pending', { exact: true })).toBeVisible()
  await expect(
    member(page, 3).getByText('No automatic meeting link', { exact: true }),
  ).toBeVisible()
  await expect(member(page, 4).getByRole('link', { name: 'Join meeting' })).toHaveAttribute(
    'href',
    SERIES_MEETINGS.original,
  )
  await expect(
    member(page, 4).getByText(/^A host asked you to choose a new time by /),
  ).toBeVisible()
  await expectNoOverflow(page)
  const audit = await scanA11y(page)
  expect(
    audit.violations.filter(({ impact }) => impact === 'critical' || impact === 'serious'),
  ).toEqual([])

  const openMove = async () => {
    await member(page, 4).getByRole('button', { name: 'Reschedule', exact: true }).press('Enter')
    await pickSlot(page, page)
    await expectNoOverflow(page)
  }
  const submitMove = () =>
    page.getByRole('button', { name: 'Confirm new time', exact: true }).click()
  await openMove()
  const replacement = await app.hostSeries.request(
    movable.bookingId,
    'Please use this new request.',
  )
  const stalePick = responseFor(page, `${memberApi}/reschedule`, 'POST')
  const afterStalePick = responseFor(page, seriesApi)
  await submitMove()
  const staleResult = await stalePick
  expect(staleResult.status()).toBe(409)
  expect(staleResult.request().postDataJSON()).toMatchObject({
    ordinal: 4,
    rescheduleRequestId: firstRequest,
  })
  expect(await staleResult.json()).toMatchObject({ error: 'reschedule_request_changed' })
  expect((await afterStalePick).status()).toBe(200)
  await expect(page.getByText(requestChanged, { exact: true })).toBeVisible()
  await expect(
    member(page, 4).getByText('Please use this new request.', { exact: true }),
  ).toBeVisible()

  await openMove()
  const pick = responseFor(page, `${memberApi}/reschedule`, 'POST')
  await submitMove()
  const picked = await pick
  expect(picked.status()).toBe(200)
  expect(picked.request().postDataJSON()).toMatchObject({
    ordinal: 4,
    rescheduleRequestId: replacement,
  })
  const { booking }: components['schemas']['BookingWithToken'] = await picked.json()
  expect(booking.id).not.toBe(movable.bookingId)
  expect(Date.parse(booking.start)).toBeLessThan(Date.parse(failed.start))
  await expect(member(page, 4).getByText('Updated separately', { exact: true })).toBeVisible()
  await expect(member(page, 4).locator('time')).toHaveAttribute('datetime', booking.start)
  await expect(page.locator(`a[href="${SERIES_MEETINGS.original}"]`)).toHaveCount(0)
  await app.hostSeries.ready(booking.id, SERIES_MEETINGS.moved)
  await page.getByRole('button', { name: 'Refresh', exact: true }).click()
  await expect(member(page, 4).getByRole('link', { name: 'Join meeting' })).toHaveAttribute(
    'href',
    SERIES_MEETINGS.moved,
  )

  const openMemberCancel = () =>
    member(page, 3).getByRole('button', { name: 'Cancel booking…', exact: true }).click()
  const submitMemberCancel = () =>
    page.getByRole('button', { name: 'Cancel booking', exact: true }).click()
  await openMemberCancel()
  const privateError = 'Untrusted series change failure'
  await page.route(
    `${app.url}${memberApi}/cancel`,
    (route) =>
      route.fulfill({
        status: 503,
        json: { error: 'service_unavailable', message: `${privateError} ${manageToken}` },
      }),
    { times: 1 },
  )
  await submitMemberCancel()
  await expect(page.getByRole('alert').filter({ hasText: /try(ing)? again/i })).toBeVisible()
  expect((await page.content()).includes(privateError)).toBe(false)

  await page.getByRole('button', { name: 'Try again', exact: true }).click()
  const cancel = responseFor(page, `${memberApi}/cancel`, 'POST')
  await submitMemberCancel()
  const cancelled = await cancel
  expect(cancelled.status()).toBe(200)
  expect(cancelled.request().postDataJSON()).toMatchObject({
    ordinal: 3,
    rescheduleRequestId: cancelRequest,
  })
  expect(await cancelled.json()).toMatchObject({ id: failed.bookingId, status: 'cancelled' })
  await expect(
    member(page, 3).getByRole('button', { name: 'Cancel booking…', exact: true }),
  ).toHaveCount(0)

  const openBulk = async (action: 'Cancel all upcoming' | 'Cancel this and following') => {
    const target = action === 'Cancel all upcoming' ? page : member(page, 4)
    await target.getByRole('button', { name: action, exact: true }).press('Enter')
    const dialog = page.getByRole('dialog', { name: action, exact: true })
    await expect(dialog).toBeVisible()
    await expectNoOverflow(page)
    return dialog.getByRole('button', { name: 'Confirm series cancellation', exact: true })
  }
  const staleConfirm = await openBulk('Cancel this and following')
  await app.hostSeries.request(pending.bookingId, 'A different member was updated.')
  const staleTail = responseFor(page, `${seriesApi}/cancel`, 'POST')
  const afterStaleTail = responseFor(page, seriesApi)
  await staleConfirm.click()
  const staleTailResult = await staleTail
  expect(staleTailResult.status()).toBe(409)
  expect(await staleTailResult.json()).toMatchObject({ error: 'series_changed' })
  expect((await afterStaleTail).status()).toBe(200)
  await expect(page.getByText(seriesChanged, { exact: true })).toBeVisible()
  await expect(
    member(page, 2).getByText('A different member was updated.', { exact: true }),
  ).toBeVisible()

  const tailConfirm = await openBulk('Cancel this and following')
  const tail = responseFor(page, `${seriesApi}/cancel`, 'POST')
  await tailConfirm.click()
  const tailResult = await tail
  expect(tailResult.status()).toBe(200)
  const tailAction: components['schemas']['BookingSeriesCancellation'] = await tailResult.json()
  expect(tailAction.affected.map(({ ordinal, bookingId }) => [ordinal, bookingId])).toEqual([
    [4, booking.id],
  ])
  await expect(page.getByText('Series cancellation summary', { exact: true })).toBeVisible()
  await expect(page.getByText('Cancelled: 1', { exact: true })).toBeVisible()

  const allConfirm = await openBulk('Cancel all upcoming')
  const all = responseFor(page, `${seriesApi}/cancel`, 'POST')
  await allConfirm.click()
  const allResult = await all
  expect(allResult.status()).toBe(200)
  const allAction: components['schemas']['BookingSeriesCancellation'] = await allResult.json()
  expect(allAction.affected.map(({ bookingId }) => bookingId)).toEqual([pending.bookingId])
  expect(allAction.unchanged.map(({ bookingId }) => bookingId)).toEqual([
    started.bookingId,
    failed.bookingId,
    booking.id,
  ])
  await expect(page.getByText('Unchanged: 3', { exact: true })).toBeVisible()
  await expect(member(page, 1).getByRole('link', { name: 'Join meeting' })).toHaveAttribute(
    'href',
    SERIES_MEETINGS.started,
  )
  await expectPrivateTransport(requests, page, manageToken)
  expect(consoleMessages.every((message) => !message.includes(manageToken))).toBe(true)
})

test('guest capabilities show recipient-safe details and cannot use any series mutation', async ({
  app,
  page,
}, info) => {
  if (info.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 700 })
  const { guestToken, movable } = await app.hostSeries.seed({ withGuests: true })
  if (!guestToken) throw new Error('Expected a guest capability')
  const privateNote = 'Private reschedule note for the booker'
  await app.hostSeries.request(movable.bookingId, privateNote)
  const requests: Request[] = []
  page.on('request', (request) => requests.push(request))
  const initial = await openPrivateLink(page, app.url, guestToken)
  expect(initial.status()).toBe(200)
  const series: components['schemas']['BookingSeriesDetail'] = await initial.json()
  expect(series.access).toBe('guest')
  expect(series.occurrences.map(({ linkState }) => linkState)).toEqual([
    'ready',
    'pending',
    'none',
    'ready',
  ])
  await expect(page.getByText('Guest access is read-only.', { exact: true })).toBeVisible()
  for (const ordinal of [1, 2, 3, 4]) await expect(member(page, ordinal)).toBeVisible()
  await expect(member(page, 1).getByRole('link', { name: 'Join meeting' })).toHaveAttribute(
    'href',
    SERIES_MEETINGS.started,
  )
  await expect(member(page, 2).getByText('Meeting link pending', { exact: true })).toBeVisible()
  await expect(member(page, 3).getByText('No automatic meeting link', { exact: true })).toHaveCount(
    0,
  )
  await expect(
    member(page, 3).getByText('Meeting link status unavailable', { exact: true }),
  ).toBeVisible()
  for (const value of [privateNote, SERIES_PRIVATE_GUEST.name, SERIES_PRIVATE_GUEST.email]) {
    await expect(page.getByText(value, { exact: true })).toHaveCount(0)
  }
  await expect(page.getByRole('button', { name: /^(Reschedule|Cancel)/ })).toHaveCount(0)
  expect(requests.some((request) => new URL(request.url()).pathname.startsWith(memberApi))).toBe(
    false,
  )

  const selector = { expectedRevision: series.revision, ordinal: 4 }
  for (const { pathname, input, error } of [
    {
      pathname: `${memberApi}/reschedule`,
      input: { ...selector, start: movable.start },
      error: 'booking_not_found',
    },
    { pathname: `${memberApi}/cancel`, input: selector, error: 'booking_not_found' },
    {
      pathname: `${seriesApi}/cancel`,
      input: { expectedRevision: series.revision, scope: 'following', fromOrdinal: 4 },
      error: 'series_not_found',
    },
    {
      pathname: `${seriesApi}/cancel`,
      input: { expectedRevision: series.revision, scope: 'all' },
      error: 'series_not_found',
    },
  ]) {
    const response = await fetch(app.url + pathname, {
      method: 'POST',
      headers: {
        [capabilityHeader]: guestToken,
        'content-type': 'application/json',
        'idempotency-key': randomUUID(),
      },
      body: JSON.stringify(input),
    })
    expect(response.status).toBe(404)
    const body = await response.text()
    expect(body.includes(guestToken)).toBe(false)
    expect(JSON.parse(body).error).toBe(error)
  }
  const fresh = await fetch(app.url + seriesApi, { headers: { [capabilityHeader]: guestToken } })
  expect(fresh.status).toBe(200)
  expect(await fresh.json()).toEqual(series)

  await selectPublicLanguage(page, 'zh-CN')
  await expect(page.getByRole('heading', { name: '你的系列预约', exact: true })).toBeVisible()
  await expect(page.getByText('来宾只能查看预约。', { exact: true })).toBeVisible()
  await expect(page.getByRole('heading', { name: /^第\s*4\s*场，共\s*4\s*场$/ })).toBeVisible()
  await expect(page.getByRole('button', { name: /^(改期|取消)/ })).toHaveCount(0)
  await expectNoOverflow(page)
  await expectPrivateTransport(requests, page, guestToken)
  await page.reload()
  await expect(page.getByRole('heading', { name: '打开你的系列预约链接' })).toBeVisible()
  await expect(page.getByRole('article')).toHaveCount(0)
})
