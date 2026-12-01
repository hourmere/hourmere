import { createHmac, timingSafeEqual } from 'node:crypto'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { openApiDocument } from '../../apps/server/src/openapi-document.ts'
import { WEBHOOK_EVENTS } from '../../packages/webhooks/src/service.ts'
import {
  EVENTS,
  TIMESTAMP_TOLERANCE_SECONDS,
  verifiedEvent,
} from './nodes/HourmereTrigger/signature'

vi.mock('node:crypto', async (original) => {
  const actual = await original<typeof import('node:crypto')>()
  return { ...actual, timingSafeEqual: vi.fn(actual.timingSafeEqual) }
})

const supportsTriggerEvent = (event: string) => event !== 'workflow.executed'

type Schema = {
  $ref?: string
  properties?: Record<string, Schema>
  items?: Schema
  enum?: string[]
}
type Operation = {
  parameters?: { in: string; name: string }[]
  requestBody?: { content: { 'application/json': { schema: Schema } } }
  responses: Record<string, { content?: { 'application/json': { schema: Schema } } }>
}
let document: {
  paths: Record<string, Record<string, Operation>>
  components: { schemas: Record<string, Schema> }
}
beforeAll(async () => {
  document = (await openApiDocument()) as typeof document
})
function required<T>(value: T | undefined, label: string): T {
  expect(value, label).toBeDefined()
  if (value === undefined) throw new Error(`Missing OpenAPI ${label}`)
  return value
}
function resolve(schema: Schema): Schema {
  if (!schema.$ref) return schema
  const name = required(schema.$ref.split('/').at(-1), 'reference name')
  return required(document.components.schemas[name], schema.$ref)
}
function operation(path: string, method: string): Operation {
  return required(document.paths[`/api/v1${path}`]?.[method], `${method} ${path}`)
}
function response(op: Operation, status = '200'): Schema {
  return required(op.responses[status]?.content?.['application/json']?.schema, `response ${status}`)
}
function request(op: Operation): Schema {
  return required(op.requestBody?.content['application/json'].schema, 'request body')
}
function fields(schema: Schema, names: string[]) {
  for (const path of names) {
    let current = schema
    for (const part of path.split('.')) {
      const value = resolve(current)
      current = required(part === '[]' ? value.items : value.properties?.[part], `field ${path}`)
      expect(current, `OpenAPI field ${path}`).toBeDefined()
    }
  }
}
it('keeps all action and credential endpoints and consumed fields in generated OpenAPI', () => {
  const get = operation
  get('/profile', 'get')
  fields(response(get('/event-types', 'get')), ['data'])
  const bookings = get('/bookings', 'get')
  for (const name of ['from', 'to', 'endAfter', 'endTo', 'cursor', 'status', 'order', 'limit'])
    expect(bookings.parameters).toContainEqual(expect.objectContaining({ in: 'query', name }))
  fields(response(bookings), ['data', 'nextCursor'])
  get('/bookings/{id}', 'get')
  fields(request(get('/bookings/{id}/cancel', 'post')), ['reason'])
  fields(request(get('/bookings/{id}/reschedule', 'post')), ['start', 'durationMinutes'])
  for (const prefix of ['/public', '/public/teams']) {
    const slots = get(`${prefix}/{handle}/{slug}/slots`, 'get')
    for (const name of ['handle', 'slug', 'start', 'end', 'durationMinutes'])
      expect(slots.parameters).toContainEqual(expect.objectContaining({ name }))
    fields(response(slots), ['data.[].start', 'data.[].end'])
    const create = get(`${prefix}/{handle}/{slug}/bookings`, 'post')
    expect(create.parameters).toContainEqual(
      expect.objectContaining({ name: 'idempotency-key', in: 'header' }),
    )
    fields(request(create), [
      'start',
      'durationMinutes',
      'invitee.name',
      'invitee.email',
      'invitee.timeZone',
      'responses',
      'guests.[].name',
      'guests.[].email',
    ])
  }
})
it('matches the server webhook event source of truth', () => {
  expect([...EVENTS]).toEqual(WEBHOOK_EVENTS.filter(supportsTriggerEvent))
})
describe('rotation signature verification', () => {
  const id = '00000000-0000-4000-8000-000000000001'
  const raw = Buffer.from(JSON.stringify({ id, type: 'booking.created', data: {} }))
  const timestamp = '1800000000'
  const now = (Number(timestamp) + TIMESTAMP_TOLERANCE_SECONDS) * 1000
  const current = 'synthetic-current'
  const previous = 'synthetic-previous'
  const sign = (secret: string) =>
    `v1=${createHmac('sha256', secret).update(`${timestamp}.`).update(raw).digest('hex')}`
  const currentSignature = sign(current)
  const previousSignature = sign(previous)
  const header = `${currentSignature},${previousSignature}`

  it('accepts either signing secret during rotation within the existing timestamp window', () => {
    expect(verifiedEvent(raw, timestamp, header, current, now)?.id).toBe(id)
    expect(verifiedEvent(raw, timestamp, header, previous, now)?.id).toBe(id)
    expect(verifiedEvent(raw, timestamp, header, 'unrelated', now)).toBeUndefined()
    expect(verifiedEvent(raw, timestamp, header, previous, now + 1)).toBeUndefined()
    expect(
      verifiedEvent(raw, timestamp, `${currentSignature},${previousSignature}x`, previous, now),
    ).toBeUndefined()
    const fillers = Array.from({ length: 7 }, (_, index) => sign(`synthetic-other-${index}`)).join(
      ',',
    )
    expect(
      verifiedEvent(raw, timestamp, `${fillers},${previousSignature}`, previous, now)?.id,
    ).toBe(id)
    expect(
      verifiedEvent(raw, timestamp, `${previousSignature},${fillers},`, previous, now),
    ).toBeUndefined()
  })

  it.each([
    ['a duplicated match', `${currentSignature}, \t${currentSignature}`],
    ['duplicate nonmatches after a match', `${header}, \t${previousSignature}`],
  ])('rejects %s before comparing any digest', (_case, signature) => {
    vi.mocked(timingSafeEqual).mockClear()
    expect(verifiedEvent(raw, timestamp, signature, current, now)).toBeUndefined()
    expect(timingSafeEqual).not.toHaveBeenCalled()
  })

  it('uses the native constant-time comparison for decoded digests', () => {
    const compare = vi.mocked(timingSafeEqual)
    compare.mockClear()
    expect(
      verifiedEvent(raw, timestamp, `v2=unsupported, v1=ff, ${header}`, previous, now)?.id,
    ).toBe(id)
    const expected = Buffer.from(previousSignature.slice(3), 'hex')
    expect(compare.mock.calls).toEqual([
      [expected, Buffer.from(currentSignature.slice(3), 'hex')],
      [expected, expected],
    ])
  })
})
it('keeps trigger registration and lifecycle contracts in generated OpenAPI', () => {
  const list = operation('/webhooks', 'get')
  fields(response(list), ['[].id', '[].url', '[].events', '[].isActive'])
  const create = operation('/webhooks', 'post')
  const body = request(create)
  fields(body, ['url', 'events', 'isActive'])
  const items = required(required(resolve(body).properties?.events, 'events').items, 'event items')
  const events = required(resolve(items).enum, 'subscription event enum')
  expect(events.filter(supportsTriggerEvent)).toEqual([...EVENTS])
  fields(response(create, '201'), ['webhook.id', 'secret'])
  operation('/webhooks/{id}', 'delete')
})
