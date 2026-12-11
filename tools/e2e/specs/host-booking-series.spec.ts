import type { Page } from '@playwright/test'
import type { components } from '../../../apps/web/src/api/schema.d.ts'
import { scanA11y } from '../a11y.ts'
import { expect, pickSlot, test } from '../fixtures.ts'
import { SERIES_EVENT_TITLE, SERIES_MEETINGS } from '../host-series-fixture.ts'

const seriesList = '/app/booking-series'
const seriesApi = '/api/v1/booking-series'
const bookings = '/app/bookings'
const bookingApi = '/api/v1/bookings'

function responseFor(page: Page, pathname: string, method = 'GET') {
  return page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === pathname && response.request().method() === method,
  )
}

function occurrence(page: Page, ordinal: number) {
  return page.getByRole('article').filter({
    has: page.getByRole('heading', { name: `Occurrence ${ordinal} of 4`, exact: true }),
  })
}

async function expectNoOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
    page.viewportSize()?.width ?? 0,
  )
}

test.use({ automaticMeet: true })

test('hosts follow the current booking and meeting through a move, retry and series cancellations', async ({
  app,
  page,
}, testInfo) => {
  if (testInfo.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 700 })
  const { seriesId, started, pending, failed, movable } = await app.hostSeries.seed()
  const detailUrl = `${app.url}${seriesList}/${seriesId}`
  await app.auditSignIn(true, 'en', 'team')
  const admission = await page.request.get(`${app.url}/api/v1/instance`)
  expect(await admission.json()).toMatchObject({ recurringBookingsEnabled: false })
  await page.goto(app.url + bookings)
  const series = page.getByRole('link', { name: 'Booking series', exact: true })
  await expect(page.getByRole('link', { name: 'Occurrence 4 of 4', exact: true })).toHaveAttribute(
    'href',
    `${seriesList}/${seriesId}`,
  )
  await series.click()
  await expect(page).toHaveURL(`${app.url}${seriesList}`)
  await expectNoOverflow(page)
  const detail = responseFor(page, `${seriesApi}/${seriesId}`)
  await page.getByRole('link', { name: /^Series created / }).click()
  const detailResult = await detail
  expect(detailResult.status()).toBe(200)
  const initial: components['schemas']['BookingSeriesDetail'] = await detailResult.json()
  expect(initial.access).toBe('host')
  await expect(page.getByRole('heading', { name: 'Booking series', exact: true })).toBeVisible()
  await expect(occurrence(page, 1).getByRole('link', { name: 'Join meeting' })).toHaveAttribute(
    'href',
    SERIES_MEETINGS.started,
  )
  await expect(occurrence(page, 2).getByText('Meeting link pending', { exact: true })).toBeVisible()
  await expect(
    occurrence(page, 3).getByText('No automatic meeting link', { exact: true }),
  ).toBeVisible()
  await expect(occurrence(page, 4).getByRole('link', { name: 'Join meeting' })).toHaveAttribute(
    'href',
    SERIES_MEETINGS.original,
  )
  await expectNoOverflow(page)
  const audit = await scanA11y(page)
  expect(
    audit.violations.filter(({ impact }) => impact === 'critical' || impact === 'serious'),
  ).toEqual([])

  const retry = responseFor(page, `${bookingApi}/${failed.bookingId}/conference/retry`, 'POST')
  await occurrence(page, 3).getByRole('button', { name: 'Retry meeting link' }).press('Enter')
  expect((await retry).status()).toBe(204)
  await expect(occurrence(page, 3).getByText('Meeting link pending', { exact: true })).toBeVisible()

  await occurrence(page, 4).getByRole('link', { name: 'View booking' }).click()
  await expect(page).toHaveURL(`${app.url}${bookings}/${movable.bookingId}`)
  await page.getByRole('button', { name: 'Reschedule', exact: true }).click()
  await pickSlot(page, page)
  const move = responseFor(page, `${bookingApi}/${movable.bookingId}/reschedule`, 'POST')
  await page.getByRole('button', { name: 'Confirm new time', exact: true }).click()
  const moveResult = await move
  expect(moveResult.status()).toBe(200)
  const { booking }: components['schemas']['BookingWithToken'] = await moveResult.json()
  expect(booking.id).not.toBe(movable.bookingId)
  expect(Date.parse(booking.start)).toBeLessThan(Date.parse(failed.start))
  await expect(page).toHaveURL(`${app.url}${bookings}/${booking.id}`)
  await app.hostSeries.ready(booking.id, SERIES_MEETINGS.moved)
  await page.getByRole('link', { name: 'Occurrence 4 of 4', exact: true }).click()
  await expect(page).toHaveURL(detailUrl)
  const current = occurrence(page, 4)
  await expect(current.getByText('Updated separately', { exact: true })).toBeVisible()
  await expect(current.getByRole('link', { name: 'View booking' })).toHaveAttribute(
    'href',
    `${bookings}/${booking.id}`,
  )
  await expect(current.getByRole('link', { name: 'Join meeting' })).toHaveAttribute(
    'href',
    SERIES_MEETINGS.moved,
  )
  await expect(page.locator(`a[href="${SERIES_MEETINGS.original}"]`)).toHaveCount(0)

  async function cancel(action: 'Cancel this and following' | 'Cancel all upcoming') {
    const target = action === 'Cancel this and following' ? occurrence(page, 3) : page
    await target.getByRole('button', { name: action, exact: true }).press('Enter')
    const dialog = page.getByRole('dialog', { name: action, exact: true })
    await expect(dialog).toBeVisible()
    await expectNoOverflow(page)
    const saved = responseFor(page, `${seriesApi}/${seriesId}/cancel`, 'POST')
    await dialog.getByRole('button', { name: 'Confirm series cancellation', exact: true }).click()
    const result = await saved
    expect(result.status()).toBe(200)
    return (await result.json()) as components['schemas']['BookingSeriesCancellation']
  }

  const following = await cancel('Cancel this and following')
  expect(following.affected.map(({ ordinal, bookingId }) => [ordinal, bookingId])).toEqual([
    [3, failed.bookingId],
    [4, booking.id],
  ])
  expect(following.unchanged.map(({ bookingId }) => bookingId)).toEqual([
    started.bookingId,
    pending.bookingId,
  ])
  await expect(page.getByText('Series cancellation summary', { exact: true })).toBeVisible()
  await expect(page.getByText('Cancelled: 2', { exact: true })).toBeVisible()
  await expect(page.getByText('Unchanged: 2', { exact: true })).toBeVisible()
  await expect(current.getByRole('link', { name: 'Join meeting' })).toHaveCount(0)

  const all = await cancel('Cancel all upcoming')
  expect(all.affected.map(({ bookingId }) => bookingId)).toEqual([pending.bookingId])
  expect(all.unchanged.map(({ bookingId }) => bookingId)).toEqual([
    started.bookingId,
    failed.bookingId,
    booking.id,
  ])
  await expect(page.getByText('Cancelled: 1', { exact: true })).toBeVisible()
  await expect(page.getByText('Unchanged: 3', { exact: true })).toBeVisible()
  await expect(occurrence(page, 1).getByRole('link', { name: 'Join meeting' })).toHaveAttribute(
    'href',
    SERIES_MEETINGS.started,
  )
})

test('Chinese host labels, unknown retry readiness and organization isolation', async ({
  app,
  page,
}, testInfo) => {
  if (testInfo.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 700 })
  const { seriesId, failed } = await app.hostSeries.seed()
  const detailUrl = `${app.url}${seriesList}/${seriesId}`
  await app.auditSignIn(true, 'zh-CN', 'team')
  const eligibilityPath = `${app.url}${bookingApi}/${failed.bookingId}`
  await page.route(eligibilityPath, (route) =>
    route.fulfill({ status: 403, json: { error: 'forbidden', message: 'Forbidden' } }),
  )
  await page.goto(app.url + bookings)
  await expect(page.getByRole('link', { name: '第 3 场，共 4 场', exact: true })).toBeVisible()
  await page.getByRole('link', { name: '系列预约', exact: true }).click()
  const eligibility = responseFor(page, `${bookingApi}/${failed.bookingId}`)
  await page.getByRole('link', { name: /^创建于 .+ 的系列$/ }).click()
  expect((await eligibility).status()).toBe(403)
  await expect(page).toHaveURL(detailUrl)
  await expect(page.getByRole('heading', { name: '系列预约', exact: true })).toBeVisible()
  const row = page.getByRole('article').filter({
    has: page.getByRole('heading', { name: '第 3 场，共 4 场', exact: true }),
  })
  await expect(row.getByText('暂时无法确认会议链接状态', { exact: true })).toBeVisible()
  await expect(row.getByRole('button', { name: /重试/ })).toHaveCount(0)
  await expectNoOverflow(page)
  await page.unroute(eligibilityPath)

  await row.getByRole('link', { name: '查看预约', exact: true }).click()
  const memberApi = `${bookingApi}/${failed.bookingId}`
  await page.getByRole('button', { name: '请求改期', exact: true }).click()
  const requested = responseFor(page, `${memberApi}/request-reschedule`, 'POST')
  await page.getByRole('button', { name: '发送请求', exact: true }).click()
  const requestResult = await requested
  expect(requestResult.status()).toBe(200)
  const requestedMember: components['schemas']['Booking'] = await requestResult.json()
  expect(requestedMember.pendingReschedule).toBeTruthy()
  await expectNoOverflow(page)
  await page.getByRole('button', { name: '取消预约…', exact: true }).click()
  const cancelled = responseFor(page, `${memberApi}/cancel`, 'POST')
  await page.getByRole('button', { name: '取消预约', exact: true }).click()
  expect((await cancelled).status()).toBe(200)
  await expect(page.getByText('预约已取消。', { exact: true })).toBeVisible()
  const afterCancel = responseFor(page, `${seriesApi}/${seriesId}`)
  await page.getByRole('link', { name: '第 3 场，共 4 场', exact: true }).click()
  const afterMemberCancel: components['schemas']['BookingSeriesDetail'] = await (
    await afterCancel
  ).json()
  expect(afterMemberCancel.occurrences.map(({ status }) => status)).toEqual([
    'confirmed',
    'confirmed',
    'cancelled',
    'confirmed',
  ])

  for (const signIn of [
    () => app.auditSignIn(true, 'en'),
    () => app.authorizeTeamSession('member'),
  ]) {
    await signIn()
    const list = responseFor(page, seriesApi)
    await page.goto(app.url + bookings)
    expect(await (await list).json()).toEqual({ data: [], nextAfter: null })
    await expect(page.getByRole('link', { name: 'Booking series', exact: true })).toHaveCount(0)
    const blocked = responseFor(page, `${seriesApi}/${seriesId}`)
    await page.goto(detailUrl)
    const response = await blocked
    expect(response.status()).toBe(404)
    expect(await response.json()).toMatchObject({ error: 'series_not_found' })
    await expect(page.getByText('This series is unavailable in the current space.')).toBeVisible()
    await expect(page.getByText(SERIES_EVENT_TITLE, { exact: true })).toHaveCount(0)
    await expect(page.getByRole('link', { name: 'Join meeting' })).toHaveCount(0)
  }
})
