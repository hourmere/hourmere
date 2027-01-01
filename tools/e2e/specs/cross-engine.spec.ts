import { openAuditPage } from '../audit-pages.ts'
import {
  eventRow,
  LONG_BOOKING_SLUG,
  measureEventRow,
  SHORT_BOOKING_SLUG,
  useLongBookingSlug,
} from '../event-types-table.ts'
import { expect, test } from '../fixtures.ts'

// Nested flexible text sizes differently between engines: the row must keep its controls apart
// and its link on one clipped line in WebKit and Firefox too.
test('event-types list beside a long booking link', { tag: '@cross-engine' }, async ({
  page,
  app,
}) => {
  await openAuditPage(page, app, 'event-types')
  const width = page.viewportSize()?.width ?? 0
  const whole = await measureEventRow(eventRow(page, SHORT_BOOKING_SLUG))
  expect(whole.slugOverflow).toBe(false)
  expect(whole.linkLines).toBe(1)
  await useLongBookingSlug(page, app)
  for (const size of width >= 1024 ? [1024, 1280, 1440] : [width]) {
    await page.setViewportSize({ width: size, height: 900 })
    const row = eventRow(page, LONG_BOOKING_SLUG)
    const geometry = await measureEventRow(row)
    const handleOverflow = await row
      .locator('.booking-link-handle')
      .evaluate((handle) => handle.scrollWidth > handle.clientWidth + 1)
    expect(geometry.linkLines).toBe(1)
    // The handle gives way first. Beside the sidebar the slug is cut as well; a wide window can
    // have room for all of it, depending on the font.
    expect(handleOverflow).toBe(true)
    if (size <= 1024) expect(geometry.slugOverflow).toBe(true)
    expect(geometry.slugStartVisible).toBe(true)
    expect(geometry.fullUrlTitle).toBe(true)
    expect(geometry.controlsAligned).toBe(true)
    expect(geometry.overlap).toBe(false)
    expect(geometry.documentOverflow).toBe(false)
  }
})
