import { createHmac, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { runInNewContext } from 'node:vm'
import { afterAll, assert, describe, expect, it, type MockInstance, vi } from 'vitest'
import { verifyWebhookSignature } from '../packages/webhooks/src/crypto.ts'

vi.mock('node:crypto', async (original) => {
  const actual = await original<typeof import('node:crypto')>()
  return { ...actual, timingSafeEqual: vi.fn(actual.timingSafeEqual) }
})

const require = createRequire(import.meta.url)
const nodeCrypto: typeof import('node:crypto') = require('node:crypto')
const zapierCompare = vi.spyOn(nodeCrypto, 'timingSafeEqual')
const zapierPerform = require('../tools/zapier-hourmere/index.js').triggers.booking_created
  .operation.perform
afterAll(() => zapierCompare.mockRestore())

type Verify = (
  raw: Buffer,
  timestamp: string,
  signature: string,
  secret: string,
  now: number,
) => boolean | Promise<boolean>

const guide = readFileSync(
  new URL('../apps/site/src/content/docs/docs/webhooks.md', import.meta.url),
  'utf8',
)
const example = guide.match(
  /### Node\.js verification example\n[\s\S]*?```js\n([\s\S]*?)\n```/,
)?.[1]
assert(example, 'The published guide must contain the executable verification example')
const verifyExample: Verify = runInNewContext(`${example}\nverifyWebhookSignature`, {
  Buffer,
  require: (specifier: string) => {
    assert.equal(specifier, 'node:crypto')
    return { createHmac, timingSafeEqual }
  },
})

const id = '00000000-0000-4000-8000-000000000001'
const raw = Buffer.from(
  JSON.stringify({ id, type: 'booking.created', data: { bookingId: id }, note: '预约' }, null, 2),
)
const now = 1_800_000_000_000
const timestamp = String(now / 1000)
const current = 'synthetic-current-key'
const previous = 'synthetic-previous-key'
const sign = (secret: string) =>
  `v1=${createHmac('sha256', secret).update(`${timestamp}.`).update(raw).digest('hex')}`
const currentSignature = sign(current)
const previousSignature = sign(previous)
const header = `${currentSignature}, ${previousSignature}`

const verifyZapier: Verify = async (body, time, signature, secret, receivedAt) => {
  const date = vi.spyOn(Date, 'now').mockReturnValue(receivedAt)
  try {
    const z = { console: { log: vi.fn() }, cache: { set: vi.fn().mockResolvedValue(true) } }
    const result = await zapierPerform(z, {
      subscribeData: { id, secret },
      rawRequest: {
        content: body.toString('utf8'),
        headers: { 'Http-Webhook-Timestamp': time, 'Http-Webhook-Signature': signature },
      },
    })
    return result.length === 1
  } finally {
    date.mockRestore()
  }
}

const receivers: { name: string; verify: Verify; compare: MockInstance<typeof timingSafeEqual> }[] =
  [
    {
      name: 'the published Node.js example',
      verify: verifyExample,
      compare: vi.mocked(timingSafeEqual),
    },
    {
      name: 'the signature helper',
      verify: (body, time, signature, secret) =>
        verifyWebhookSignature(secret, time, body, signature),
      compare: vi.mocked(timingSafeEqual),
    },
    { name: 'Zapier', verify: verifyZapier, compare: zapierCompare },
  ]

describe.each(receivers)('$name', ({ verify, compare }) => {
  it.each([
    ['a duplicated match', `${currentSignature}, \t${currentSignature}`],
    ['duplicate nonmatches after a match', `${header}, \t${previousSignature}`],
  ])('rejects %s before comparing any digest', async (_case, signature) => {
    compare.mockClear()
    expect(await verify(raw, timestamp, signature, current, now)).toBe(false)
    expect(compare).not.toHaveBeenCalled()
  })

  it('uses the native constant-time comparison for decoded digests', async () => {
    compare.mockClear()
    expect(await verify(raw, timestamp, `v2=unsupported, v1=ff, ${header}`, previous, now)).toBe(
      true,
    )
    const expected = Buffer.from(previousSignature.slice(3), 'hex')
    expect(compare.mock.calls).toEqual([
      [expected, Buffer.from(currentSignature.slice(3), 'hex')],
      [expected, expected],
    ])
  })
})

it('documents verification with either secret and authenticates exact body bytes', async () => {
  for (const secret of [current, previous]) {
    expect(await verifyExample(raw, timestamp, header, secret, now)).toBe(true)
    const tampered = Buffer.concat([raw, Buffer.from(' ')])
    expect(await verifyExample(tampered, timestamp, header, secret, now)).toBe(false)
  }
})

it.each([
  ['an overlong digest', `${currentSignature}0`],
  ['an oversized list', `${currentSignature},${','.repeat(7)}v2=unsupported`],
])('rejects %s in the published Node.js example', async (_case, signature) => {
  expect(await verifyExample(raw, timestamp, signature, current, now)).toBe(false)
})

it.each([
  ['the published Node.js example', verifyExample, 300],
  ['Zapier', verifyZapier, 3600],
] as const)('enforces the established timestamp window for %s', async (_name, verify, seconds) => {
  const boundary = now + seconds * 1000
  expect(await verify(raw, timestamp, header, previous, boundary)).toBe(true)
  expect(await verify(raw, timestamp, header, previous, boundary + 1)).toBe(false)
})
