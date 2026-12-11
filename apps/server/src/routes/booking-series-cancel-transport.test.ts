import '@hono/zod-openapi'
import { randomBytes, randomUUID } from 'node:crypto'
import type { Db } from '@hourmere/db'
import { DomainError, MAX_RECURRING_OCCURRENCES } from '@hourmere/scheduling'
import { expect, it, vi } from 'vitest'
import { createApp } from '../app.ts'
import { bookingRoutes } from './bookings.ts'
import { openApiDocument, productApp, responseAndRequestStrictness } from './test-app.ts'

const hostPath = '/api/v1/booking-series/{id}/cancel'
const managedPath = '/api/v1/booking-series/manage/cancel'
const input = { scope: 'all', expectedRevision: '1' }

function post(body: unknown = input, headers?: Record<string, string>): RequestInit {
  return {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'idempotency-key': randomUUID(),
      ...headers,
    },
    body: JSON.stringify(body),
  }
}

it('publishes both cancellation writes with a private header and bounded response schemas', async () => {
  const db = {} as Db
  const doc = await openApiDocument(productApp(db, undefined, [bookingRoutes({ db })]))
  for (const [path, operationId, security] of [
    [hostPath, 'cancelHostBookingSeries', [{ apiKey: [] }, { session: [] }]],
    [managedPath, 'cancelManagedBookingSeries', [{}, { apiKey: [] }]],
  ] as const) {
    expect(doc.paths[path]?.post).toMatchObject({
      operationId,
      security,
      description: expect.stringContaining(
        'New recurring series are refused unless the operator sets RECURRING_BOOKINGS_ENABLED=true, and existing series remain readable, manageable and cancellable regardless.',
      ),
      parameters: expect.arrayContaining([
        expect.objectContaining({ name: 'idempotency-key', in: 'header', required: true }),
      ]),
      responses: {
        200: {
          content: {
            'application/json': {
              schema: { $ref: '#/components/schemas/BookingSeriesCancellation' },
            },
          },
        },
        403: { description: expect.stringContaining('insufficient_scope') },
        404: { description: expect.stringContaining('series_not_found') },
        429: { headers: { 'Retry-After': { schema: { type: 'integer', minimum: 1 } } } },
      },
    })
  }
  expect(doc.paths[managedPath]?.post?.parameters).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ name: 'x-series-manage-token', in: 'header' }),
    ]),
  )
  expect(doc.components.schemas.CancelBookingSeries?.properties).toEqual({
    scope: expect.any(Object),
    fromOrdinal: expect.any(Object),
    expectedRevision: expect.any(Object),
    reason: expect.any(Object),
  })
  expect(doc.components.schemas.BookingSeriesCancellation?.properties).toEqual({
    seriesId: expect.any(Object),
    revision: expect.any(Object),
    replayed: expect.any(Object),
    affected: expect.objectContaining({ maxItems: MAX_RECURRING_OCCURRENCES }),
    unchanged: expect.objectContaining({ maxItems: MAX_RECURRING_OCCURRENCES }),
  })
  expect(doc.components.schemas.BookingSeriesCancellationMember?.properties).toEqual({
    id: expect.any(Object),
    ordinal: expect.any(Object),
    bookingId: expect.any(Object),
    start: expect.any(Object),
    end: expect.any(Object),
    status: expect.any(Object),
  })
  expect(responseAndRequestStrictness(doc, [hostPath, managedPath])).toEqual({
    closedResponses: [],
    openRequests: [],
  })
})

it('counts malformed cancellation requests against the ordinary manage cancel address budget', async () => {
  const db = {} as Db
  const app = productApp(db, undefined, [
    bookingRoutes({ db, rateLimits: { manage: { limit: 1, windowSeconds: 60 } } }),
  ])
  const address = (remoteAddress: string) => ({ incoming: { socket: { remoteAddress } } })
  const sameIp = address('192.0.2.19')
  const rejected = await app.request(managedPath, post({ ...input, expectedRevision: 1 }), sameIp)
  expect(rejected.status).toBe(400)
  expect(await rejected.json()).toEqual({ error: 'invalid_request' })
  const throttled = await app.request('/api/v1/bookings/manage/cancel', post({}), sameIp)
  expect(throttled.status).toBe(429)
  expect(throttled.headers.get('retry-after')).toMatch(/^\d+$/)
  expect(await throttled.json()).toEqual({ error: 'rate_limited' })
  const invalidKey = await app.request(
    managedPath,
    post(input, { 'idempotency-key': 'invalid key' }),
    address('192.0.2.20'),
  )
  expect(invalidKey.status).toBe(400)
  expect(await invalidKey.json()).toEqual({ error: 'invalid_idempotency_key' })
})

it('keeps a managed cancellation capability out of error bodies and logs', async () => {
  const db = {} as Db
  const token = randomBytes(32).toString('base64url')
  const app = createApp({
    checkDb: async () => {},
    authHandler: async () => new Response(null, { status: 404 }),
    resolveCaller: async (headers) => {
      const capability = headers.get('x-series-manage-token')
      throw new DomainError('not_found', 'series_not_found', `Detail ${capability}`, {
        cause: new Error(`Diagnostic ${capability}`),
      })
    },
    publicUrl: 'https://app.example.test',
    routes: [bookingRoutes({ db })],
  })
  const diagnostics = vi.spyOn(console, 'error').mockImplementation(() => {})
  const requestLogs = vi.spyOn(console, 'log').mockImplementation(() => {})
  try {
    const failures = [
      {
        request: post(input, {
          'x-series-manage-token': token,
          authorization: 'Bearer synthetic-key',
        }),
        status: 404,
        error: 'series_not_found',
      },
      {
        request: post({ ...input, [token]: token }),
        status: 400,
        error: 'invalid_request',
      },
    ]
    for (const { request, status, error } of failures) {
      const response = await app.request(`${managedPath}?token=${token}`, request)
      expect(response.status).toBe(status)
      expect(await response.json()).toEqual({ error })
      expect(response.headers.get('cache-control')).toBe('no-store')
      expect(response.headers.get('referrer-policy')).toBe('no-referrer')
    }
    expect(JSON.stringify([diagnostics.mock.calls, requestLogs.mock.calls]).includes(token)).toBe(
      false,
    )
    expect(diagnostics).toHaveBeenCalledWith(
      expect.stringContaining('series manage request failed'),
    )
  } finally {
    diagnostics.mockRestore()
    requestLogs.mockRestore()
  }
})
