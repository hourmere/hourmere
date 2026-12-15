import type { Page } from '@playwright/test'
import type { components } from '../../../apps/web/src/api/schema.d.ts'
import { expect, fillInvitee, pickSlot, test } from '../fixtures.ts'

const personalApiPath = '/api/v1/public/fixture-host/call'
const teamApiPath = '/api/v1/public/teams/FixtureTeam/round'

const waitForPost = (page: Page, url: string) =>
  page.waitForResponse(
    (response) => response.url() === url && response.request().method() === 'POST',
  )

const interval = ({
  ordinal,
  start,
  end,
}: {
  ordinal: number
  start: string | null
  end: string | null
}) => ({
  ordinal,
  start: start === null ? null : Temporal.Instant.from(start).toString(),
  end: end === null ? null : Temporal.Instant.from(end).toString(),
})

test('the public page hides recurrence when the instance is hard-off', async ({ page, app }) => {
  await app.configureRecurrence()
  const metadata = page.waitForResponse((response) => response.url() === app.url + personalApiPath)
  await page.goto(app.url + app.personalPath)
  const result = await metadata
  expect(result.status()).toBe(200)
  expect(await result.json()).not.toHaveProperty('recurrence')
  await expect(page.getByRole('grid')).toBeVisible()
  await expect(page.getByLabel('Repeat', { exact: true })).toHaveCount(0)
  await pickSlot(page, page)
  await expect(page.getByRole('button', { name: 'Confirm booking', exact: true })).toBeVisible()
  await expect(page.getByLabel('Repeat', { exact: true })).toHaveCount(0)
  await expect(page.getByLabel('Number of occurrences', { exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Preview dates', exact: true })).toHaveCount(0)
})

test.describe('public recurring booking', () => {
  test.use({ recurringBookingsEnabled: true })

  for (const kind of ['personal', 'team'] as const) {
    test(`an anonymous invitee previews and confirms a ${kind} series`, async ({
      page,
      app,
    }, info) => {
      await app.configureRecurrence()
      if (info.project.name === 'mobile') await page.setViewportSize({ width: 320, height: 700 })
      const publicPath = kind === 'personal' ? app.personalPath : app.roundRobinPath
      const apiPath = app.url + (kind === 'personal' ? personalApiPath : teamApiPath)
      const createUrl = `${apiPath}/booking-series`
      await page.goto(app.url + publicPath)
      const repeat = page.getByLabel('Repeat', { exact: true })
      await expect(repeat).toBeInViewport({ ratio: 1 })
      await repeat.selectOption({ label: 'Weekly' })
      await page.getByLabel('Number of occurrences', { exact: true }).selectOption('3')
      await pickSlot(page, page)

      const pendingPreview = waitForPost(page, `${apiPath}/series-preview`)
      await page.getByRole('button', { name: 'Preview dates', exact: true }).click()
      const previewResponse = await pendingPreview
      expect(previewResponse.status()).toBe(200)
      const preview: components['schemas']['BookingSeriesPreview'] = await previewResponse.json()
      expect(preview.canBook).toBe(true)
      expect(preview.rule).toEqual({ pattern: 'weekly', count: 3 })
      await expect(page.getByText('All dates are available.', { exact: true })).toBeVisible()
      const rows = page.getByRole('list', { name: 'Series dates' }).getByRole('listitem')
      await expect(rows).toHaveCount(3)
      for (const [index, date] of preview.occurrences.entries()) {
        await expect(rows.nth(index).locator(`time[datetime="${date.start}"]`)).toBeVisible()
      }
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= document.documentElement.clientWidth,
        ),
      ).toBe(true)

      await fillInvitee(page)
      const confirm = page.getByRole('button', { name: 'Confirm series', exact: true })
      let firstAttempt: { key: string | undefined; body: string | null } | undefined
      let matchesFirstAttempt = false
      let committedSeriesId: string | undefined
      if (kind === 'team') {
        // Lose the reply after the real server commits, then let the browser retry the same request.
        await page.route(createUrl, async (route) => {
          const request = route.request()
          const current = { key: request.headers()['idempotency-key'], body: request.postData() }
          if (firstAttempt) {
            matchesFirstAttempt =
              Boolean(current.key) &&
              current.key === firstAttempt.key &&
              current.body === firstAttempt.body
            await route.continue()
            return
          }
          firstAttempt = current
          const committed = await route.fetch({ maxRedirects: 0 })
          if (committed.status() === 201) {
            const receipt: components['schemas']['BookingSeriesCreation'] = await committed.json()
            committedSeriesId = receipt.seriesId
          }
          await route.abort('connectionreset')
        })
        await confirm.click()
        await expect.poll(() => Boolean(committedSeriesId)).toBe(true)
        await expect(confirm).toBeEnabled()
      }

      const pendingCreation = waitForPost(page, createUrl)
      await confirm.click()
      const creationResponse = await pendingCreation
      expect(creationResponse.status()).toBe(kind === 'personal' ? 201 : 200)
      const created: components['schemas']['BookingSeriesCreation'] = await creationResponse.json()
      expect(created.occurrences.map(interval)).toEqual(preview.occurrences.map(interval))
      expect(await app.rows()).toEqual(
        Array.from({ length: 3 }, () => ({ source: 'web', status: 'confirmed' })),
      )
      await expect(
        page.getByRole('heading', { name: 'Series confirmed', exact: true }),
      ).toBeVisible()
      const manage = page.getByRole('link', { name: 'Manage series', exact: true })
      if (kind === 'team') {
        expect(matchesFirstAttempt).toBe(true)
        expect(created.seriesId).toBe(committedSeriesId)
        expect(created.replayed).toBe(true)
        expect(created.manageToken === null).toBe(true)
        await expect(manage).toHaveCount(0)
        await expect(
          page.getByText('Check your confirmation email for the link to manage your series.'),
        ).toBeVisible()
      } else {
        expect(created.replayed).toBe(false)
        await expect(manage).toBeVisible()
        const href = new URL((await manage.getAttribute('href')) ?? '', app.url)
        expect(href.origin === app.url && href.pathname === '/series/manage' && !href.search).toBe(
          true,
        )
        expect(Boolean(created.manageToken) && href.hash.slice(1) === created.manageToken).toBe(
          true,
        )
        const managed = page.waitForResponse(
          (response) => response.url() === `${app.url}/api/v1/booking-series/manage`,
        )
        await manage.click()
        const managedResult = await managed
        expect(managedResult.status()).toBe(200)
        const detail: components['schemas']['BookingSeriesDetail'] = await managedResult.json()
        expect(detail.seriesId).toBe(created.seriesId)
        expect(detail.occurrences.map(({ bookingId }) => bookingId)).toEqual(
          created.occurrences.map(({ bookingId }) => bookingId),
        )
        await expect.poll(() => page.url() === `${app.url}/series/manage`).toBe(true)
        for (const { ordinal } of created.occurrences) {
          await expect(
            page.getByRole('heading', { name: `Occurrence ${ordinal} of 3`, exact: true }),
          ).toBeVisible()
        }
      }
    })
  }
})
