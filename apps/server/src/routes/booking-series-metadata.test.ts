import { randomUUID } from 'node:crypto'
import { createDb, type Db } from '@hourmere/db'
import { createTestDatabase, type TestDatabase } from '@hourmere/db/testing'
import { createTestUser } from '@hourmere/scheduling/testing'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { components } from '../../../web/src/api/schema.d.ts'
import {
  createMemberFixture,
  expectError,
  post,
  seriesHeader,
} from '../../test/fixtures/booking-series-member.ts'
import { bookingRoutes } from './bookings.ts'
import { openApiDocument, productApp } from './test-app.ts'

const path = '/api/v1/bookings'
const manage = `${path}/manage`
type Booking = components['schemas']['Booking']
type BookingPage = components['schemas']['BookingPage']
type BookingWithToken = components['schemas']['BookingWithToken']

it('publishes nullable series metadata on the shared Booking contract', async () => {
  const doc = await openApiDocument(productApp({} as Db))
  expect(doc.components.schemas.Booking).toMatchObject({
    required: expect.arrayContaining(['series']),
    properties: {
      series: {
        type: ['object', 'null'],
        required: ['id', 'ordinal', 'count'],
        properties: {
          id: { type: 'string', format: 'uuid' },
          ordinal: { type: 'integer', minimum: 1 },
          count: { type: 'integer', minimum: 2 },
        },
      },
    },
  })
  expect(doc.components.schemas.BookingWithToken?.properties).toMatchObject({
    booking: { $ref: '#/components/schemas/Booking' },
  })
})

const serverUrl = process.env.DATABASE_URL
describe.skipIf(!serverUrl)('series metadata on existing booking routes', () => {
  let owned: TestDatabase
  let db: Db

  beforeAll(async () => {
    owned = await createTestDatabase(serverUrl as string, undefined, { tag: 'series_meta' })
    db = createDb(owned.pool)
  })
  afterAll(async () => owned?.drop())

  it('keeps each member’s series identity across reads, moves and cancellations', async () => {
    const f = await createMemberFixture(db)
    const other = await createTestUser(db)
    const app = productApp(
      db,
      new Map([
        ['host', f.ctx.principal],
        ['other', other.principal],
      ]),
      [bookingRoutes({ db, now: f.ctx.now })],
    )
    const host = { authorization: 'Bearer host' }
    const outsider = { authorization: 'Bearer other' }
    const token = f.series.manageToken
    if (!token) throw new Error('Missing series capability')
    const headers = seriesHeader(token)
    const metadata = (ordinal: number) => ({ id: f.series.seriesId, ordinal, count: 2 })
    async function ok<T = unknown>(response: Response | Promise<Response>): Promise<T> {
      const result = await response
      expect(result.status).toBe(200)
      return (await result.json()) as T
    }

    for (const { bookingId, ordinal } of f.series.occurrences) {
      const series = metadata(ordinal)
      expect(await ok(app.request(`${path}/${bookingId}`, { headers: host }))).toMatchObject({
        id: bookingId,
        series,
      })
      expect(await ok(app.request(`${manage}?ordinal=${ordinal}`, { headers }))).toMatchObject({
        id: bookingId,
        series,
      })
      await expectError(
        await app.request(`${path}/${bookingId}`, { headers: outsider }),
        404,
        'booking_not_found',
      )
    }
    expect(await ok(app.request(path, { headers: outsider }))).toEqual({
      data: [],
      nextCursor: null,
    })

    const requested = await ok<Booking>(
      app.request(
        `${path}/${f.first.bookingId}/request-reschedule`,
        post({ idempotencyKey: randomUUID() }, host),
      ),
    )
    expect(requested.series).toEqual(metadata(1))

    const hostedMove = await ok<BookingWithToken>(
      app.request(
        `${path}/${f.first.bookingId}/reschedule`,
        post({ start: '2027-03-02T11:00:00Z' }, host),
      ),
    )
    const managedMove = await ok<BookingWithToken>(
      f.move({
        start: '2027-03-09T11:00:00Z',
        ordinal: 2,
        expectedRevision: await f.revision(),
      }),
    )
    expect(hostedMove.booking).toMatchObject({
      rescheduledFromId: f.first.bookingId,
      series: metadata(1),
    })
    expect(managedMove.booking).toMatchObject({
      rescheduledFromId: f.second.bookingId,
      series: metadata(2),
    })
    expect(await ok(app.request(`${manage}?ordinal=2`, { headers }))).toMatchObject({
      id: managedMove.booking.id,
      series: metadata(2),
    })
    const page = await ok<BookingPage>(app.request(path, { headers: host }))
    expect(page.data.map(({ id, series }) => ({ id, series }))).toEqual([
      { id: f.first.bookingId, series: metadata(1) },
      { id: hostedMove.booking.id, series: metadata(1) },
      { id: f.second.bookingId, series: metadata(2) },
      { id: managedMove.booking.id, series: metadata(2) },
    ])

    const hostedCancel = await ok(
      app.request(`${path}/${hostedMove.booking.id}/cancel`, post({}, host)),
    )
    const managedCancel = await ok(f.cancel({ ordinal: 2, expectedRevision: await f.revision() }))
    expect(hostedCancel).toMatchObject({ status: 'cancelled', series: metadata(1) })
    expect(managedCancel).toMatchObject({ status: 'cancelled', series: metadata(2) })
  })
})
