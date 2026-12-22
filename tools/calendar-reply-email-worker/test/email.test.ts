import { afterEach, expect, it, vi } from 'vitest'
import worker from '../src/index.ts'

const env = {
  HOURMERE_INGRESS_URL: 'https://app.example.test/api/inbound/calendar-replies',
  CALENDAR_REPLY_INGRESS_SECRET: 'synthetic-current-calendar-ingress-key',
}
const cap = 1024 * 1024
function mail(size = 32) {
  return {
    rawSize: size,
    raw: new Blob([new Uint8Array(size)]).stream(),
    to: 'rsvp+Alias@Example.test',
    from: '',
    setReject: vi.fn(),
  }
}

function mockIngress(status: number) {
  const send = vi.fn(async (_request: Request) => new Response(null, { status }))
  vi.stubGlobal('fetch', send)
  return send
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

it.each([202, 301, 307, 400, 401, 404, 413, 422])(
  'accepts without bouncing on %i',
  async (status) => {
    const send = mockIngress(status)
    const message = mail()
    await worker.email(message, env, {})
    expect(message.setReject).not.toHaveBeenCalled()
    expect(send).toHaveBeenCalledTimes(1)
    const request = send.mock.calls[0]?.[0]
    expect(request).toMatchObject({
      url: env.HOURMERE_INGRESS_URL,
      method: 'POST',
      redirect: 'manual',
    })
    expect(request?.headers.get('Hourmere-Envelope-From')).toBe('')
    expect(request?.headers.get('Hourmere-Envelope-To')).toBe(message.to)
  },
)

it.each([429, 500, 503, 599, 'offline'])(
  'signals a redacted temporary failure on %s',
  async (status) => {
    const send = mockIngress(202)
    if (typeof status === 'string') send.mockRejectedValueOnce(new Error(mail().to))
    else send.mockResolvedValueOnce(new Response(null, { status }))
    await expect(worker.email(mail(), env, {})).rejects.toThrow(
      /^Calendar reply ingress temporarily unavailable$/,
    )
  },
)

it.each([
  ['missing URL', { CALENDAR_REPLY_INGRESS_SECRET: env.CALENDAR_REPLY_INGRESS_SECRET }],
  ['malformed URL', { ...env, HOURMERE_INGRESS_URL: 'invalid-url-with-private-data' }],
  ['non-HTTPS URL', { ...env, HOURMERE_INGRESS_URL: 'http://app.example.test/private' }],
  [
    'URL with credentials',
    { ...env, HOURMERE_INGRESS_URL: 'https://user:private@app.example.test/' },
  ],
  ['missing secret', { HOURMERE_INGRESS_URL: env.HOURMERE_INGRESS_URL }],
  ['short secret', { ...env, CALENDAR_REPLY_INGRESS_SECRET: 'x'.repeat(31) }],
  ['oversized secret', { ...env, CALENDAR_REPLY_INGRESS_SECRET: 'x'.repeat(1025) }],
  [
    'secret with whitespace',
    { ...env, CALENDAR_REPLY_INGRESS_SECRET: `${env.CALENDAR_REPLY_INGRESS_SECRET} x` },
  ],
] as const)('temp-fails with a redacted diagnostic for %s', async (_, bindings) => {
  const send = mockIngress(202)
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  for (const MODE of [undefined, 'forward'] as const) {
    const message = mail()
    await expect(worker.email(message, { ...bindings, MODE }, {})).rejects.toThrow(
      /^Calendar reply ingress temporarily unavailable$/,
    )
    expect(log.mock.calls).toEqual([['Calendar reply ingress configuration invalid']])
    log.mockClear()
    expect(message.setReject).not.toHaveBeenCalled()
    expect(send).not.toHaveBeenCalled()
  }
})

it('drops invalid or oversized mail even when forwarding is misconfigured', async () => {
  const send = mockIngress(202)
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const broken = { ...env, HOURMERE_INGRESS_URL: '' }
  for (const message of [mail(0), mail(cap + 1), { ...mail(), to: 'a\r\nb' }]) {
    await worker.email(message, broken, {})
    expect(message.setReject).not.toHaveBeenCalled()
  }
  expect(send).not.toHaveBeenCalled()
  expect(log).not.toHaveBeenCalled()
})

it('allows exactly one MiB and stops on streaming overflow even if rawSize lies', async () => {
  const send = mockIngress(202)
  await worker.email(mail(cap), env, {})
  expect((await send.mock.calls[0]?.[0].arrayBuffer())?.byteLength).toBe(cap)
  const cancel = vi.fn()
  const raw = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(cap))
      controller.enqueue(new Uint8Array(1))
    },
    cancel,
  })
  await worker.email({ ...mail(), raw }, env, {})
  expect(cancel).toHaveBeenCalledOnce()
  expect(send).toHaveBeenCalledOnce()
})

it('drops unsafe or oversized envelopes and declared oversize before reading in either mode', async () => {
  const send = mockIngress(202)
  const put = vi.fn()
  const capture = {
    MODE: 'capture',
    CAPTURE_BUCKET: { put },
    CAPTURE_KEY: btoa('x'.repeat(32)),
  } as const
  for (const fields of [
    { rawSize: cap + 1 },
    { from: 'a'.repeat(8100) },
    { to: 'a\r\nb' },
    { from: 'é@test' },
    { to: '' },
  ]) {
    const message = { ...mail(), ...fields }
    const read = vi.spyOn(message.raw, 'getReader')
    await worker.email(message, env, {})
    await worker.email(message, capture, {})
    expect(read).not.toHaveBeenCalled()
    expect(message.setReject).not.toHaveBeenCalled()
  }
  expect(send).not.toHaveBeenCalled()
  expect(put).not.toHaveBeenCalled()
})

it('never forwards captures, even on R2 failure, and redacts exceptions', async () => {
  const send = mockIngress(202)
  const put = vi.fn().mockResolvedValueOnce({}).mockRejectedValueOnce(new Error(mail().to))
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const capture = {
    ...env,
    MODE: 'capture',
    CAPTURE_BUCKET: { put },
    CAPTURE_KEY: btoa('x'.repeat(32)),
  } as const
  await worker.email(mail(), capture, {})
  await worker.email(mail(), capture, {})
  expect(put).toHaveBeenCalledTimes(2)
  expect(send).not.toHaveBeenCalled()
  expect(log.mock.calls).toEqual([['Calendar reply preparation failed']])
})
