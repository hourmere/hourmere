import { EventEmitter } from 'node:events'
import { inspect } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'

const network = vi.hoisted(() => ({ lookup: vi.fn(), request: vi.fn() }))
vi.mock('node:dns/promises', () => ({ lookup: network.lookup }))
vi.mock('node:https', () => ({ request: network.request }))

import { parseWebhookPrivateTargets } from '@hourmere/webhooks/private-targets'
import { createCalDavDiscovery } from './caldav-discovery.ts'
import { redactCalDavRequest, sendCalDav } from './caldav-transport.ts'

const input = () => ({
  url: 'https://dav.example.com/',
  body: '<propfind/>',
  authorization: 'Basic mock',
  depth: '0' as const,
  signal: new AbortController().signal,
  privateTargets: [],
})
afterEach(() => {
  vi.resetAllMocks()
  vi.restoreAllMocks()
  vi.useRealTimers()
})
function reply(body = 'ok', status = 207) {
  network.request.mockImplementation((_url, _options, callback) => {
    const req = new EventEmitter() as EventEmitter & { end: () => void }
    req.end = () => {
      const res = new EventEmitter() as EventEmitter & {
        headers: object
        statusCode: number
        destroy: () => void
      }
      Object.assign(res, { headers: {}, statusCode: status, destroy: vi.fn() })
      callback(res)
      res.emit('data', Buffer.from(body))
      res.emit('end')
    }
    return req
  })
}
describe('CalDAV pinned transport', () => {
  it.each([
    (value: unknown) => JSON.stringify(value),
    (value: unknown) => inspect(value),
    (value: unknown) => String(value),
  ])('redacts request authorization in %s', async (render) => {
    const request = redactCalDavRequest(input())
    expect(redactCalDavRequest(request)).toBe(request)
    const output = render(request)
    expect(output).toContain('[REDACTED]')
    expect(output).not.toContain('Basic mock')
    network.lookup.mockResolvedValue([{ address: '8.8.8.8', family: 4 }])
    reply()
    await sendCalDav(request)
    expect(network.request.mock.calls[0]?.[1].headers.authorization).toBe('Basic mock')
  })
  it.each([
    ['spread', (value: object) => ({ ...value })],
    ['structuredClone', (value: object) => structuredClone(value)],
  ] as const)('omits authorization from request %s copies', (_name, copy) => {
    const request = redactCalDavRequest(input())
    const copied = copy(request)
    expect(copied).not.toHaveProperty('authorization')
    expect(JSON.stringify(copied)).not.toContain('Basic mock')
    expect(request.authorization).toBe('Basic mock')
  })
  it.each([
    '127.0.0.1',
    '10.0.0.1',
    '169.254.169.254',
    '100.100.100.200',
    'fe80::1',
    '::ffff:127.0.0.1',
    'fd00:ec2::254',
  ])('rejects DNS special-use address %s', async (address) => {
    network.lookup.mockResolvedValue([{ address, family: address.includes(':') ? 6 : 4 }])
    await expect(sendCalDav(input())).rejects.toMatchObject({ code: 'destination_refused' })
    expect(network.request).not.toHaveBeenCalled()
  })
  it('rejects a special-use hostname before DNS or HTTPS', async () => {
    network.lookup.mockResolvedValue([{ address: '8.8.8.8', family: 4 }])
    reply()
    await expect(sendCalDav({ ...input(), url: 'https://dav.alt/' })).rejects.toMatchObject({
      code: 'destination_refused',
    })
    expect(network.lookup).not.toHaveBeenCalled()
    expect(network.request).not.toHaveBeenCalled()
  })
  it('rejects mixed public/private DNS rather than choosing a safe answer', async () => {
    network.lookup.mockResolvedValue([
      { address: '8.8.8.8', family: 4 },
      { address: '10.0.0.1', family: 4 },
    ])
    await expect(sendCalDav(input())).rejects.toMatchObject({ code: 'destination_refused' })
  })
  it.each([
    { address: '10.0.0.2', family: 4 },
    { address: '127.0.0.1', family: 4 },
    { address: 'fe80::1', family: 6 },
  ])('keeps preset shard requests public-only when DNS returns $address', async (answer) => {
    const shard = 'p01-caldav.icloud.com'
    network.lookup
      .mockResolvedValueOnce([{ address: '8.8.8.8', family: 4 }])
      .mockResolvedValueOnce([answer])
    network.request.mockImplementationOnce((_url, _options, callback) => {
      const req = new EventEmitter() as EventEmitter & { end: () => void }
      req.end = () => {
        const res = new EventEmitter()
        callback(
          Object.assign(res, {
            statusCode: 301,
            headers: { location: `https://${shard}/dav/` },
          }),
        )
        res.emit('end')
      }
      return req
    })
    const discovery = createCalDavDiscovery(undefined, {
      privateTargets: parseWebhookPrivateTargets(`${shard}:443`),
    })
    await expect(
      discovery.discover({
        serverUrl: 'https://caldav.icloud.com/',
        icloud: {},
        username: 'fixture-user',
        password: 'fixture-password',
      }),
    ).rejects.toMatchObject({ code: 'destination_refused' })
    expect(network.lookup).toHaveBeenNthCalledWith(2, shard, { all: true, verbatim: true })
    expect(network.request).toHaveBeenCalledTimes(1)
  })
  it('pins approved DNS with TLS checks and no pooled/proxy request', async () => {
    network.lookup.mockResolvedValue([{ address: '8.8.8.8', family: 4 }])
    reply()
    expect(await sendCalDav(input())).toEqual({ status: 207, body: 'ok', location: undefined })
    const options = network.request.mock.calls[0]?.[1]
    expect(options).toMatchObject({
      method: 'PROPFIND',
      agent: false,
      rejectUnauthorized: true,
      servername: 'dav.example.com',
      family: 4,
      maxHeaderSize: 16384,
    })
    const callback = vi.fn()
    options.lookup('dav.example.com', {}, callback)
    expect(callback).toHaveBeenCalledWith(null, '8.8.8.8', 4)
    expect(network.lookup).toHaveBeenCalledTimes(1)
  })
  it('sends calendar content and conditional write headers over the pinned transport', async () => {
    network.lookup.mockResolvedValue([{ address: '8.8.8.8', family: 4 }])
    reply('', 201)
    await sendCalDav({
      ...input(),
      method: 'PUT',
      body: 'BEGIN:VCALENDAR',
      contentType: 'text/calendar; charset=utf-8',
      ifNoneMatch: '*',
    })
    expect(network.request.mock.calls[0]?.[1].headers).toMatchObject({
      'content-type': 'text/calendar; charset=utf-8',
      'if-none-match': '*',
      'content-length': '15',
    })
    reply('', 204)
    await sendCalDav({ ...input(), method: 'DELETE', body: '', ifMatch: '"version"' })
    expect(network.request.mock.calls[1]?.[1]).toMatchObject({
      method: 'DELETE',
      headers: { 'if-match': '"version"' },
    })
  })
  it('permits exact operator private destination and refuses metadata even with host allowlist', async () => {
    const privateTargets = parseWebhookPrivateTargets('dav.internal:443')
    network.lookup.mockResolvedValue([{ address: '10.0.0.2', family: 4 }])
    reply()
    await expect(
      sendCalDav({ ...input(), url: 'https://dav.internal', privateTargets }),
    ).resolves.toMatchObject({ status: 207 })
    network.lookup.mockResolvedValue([{ address: '169.254.169.254', family: 4 }])
    await expect(
      sendCalDav({ ...input(), url: 'https://dav.internal', privateTargets }),
    ).rejects.toMatchObject({ code: 'destination_refused' })
  })
  it('rejects oversized response and never returns provider network errors', async () => {
    network.lookup.mockResolvedValue([{ address: '8.8.8.8', family: 4 }])
    reply('x'.repeat(1_048_577))
    await expect(sendCalDav(input())).rejects.toMatchObject({ code: 'invalid_response' })
    network.lookup.mockRejectedValue(Error('secret'))
    await expect(sendCalDav(input())).rejects.toMatchObject({ message: 'CalDAV transport_failed' })
  })
  it('interrupts stalled DNS on cancellation', async () => {
    network.lookup.mockReturnValue(new Promise(() => {}))
    const controller = new AbortController()
    const promise = sendCalDav({ ...input(), signal: controller.signal })
    controller.abort()
    await expect(promise).rejects.toMatchObject({ code: 'timeout' })
    expect(network.request).not.toHaveBeenCalled()
  })
  it('does not let private CIDR allowlist enable public custom ports', async () => {
    network.lookup.mockResolvedValue([{ address: '8.8.8.8', family: 4 }])
    const privateTargets = parseWebhookPrivateTargets('10.0.0.0/8:8443')
    await expect(
      sendCalDav({ ...input(), url: 'https://dav.example.com:8443/', privateTargets }),
    ).rejects.toMatchObject({ code: 'destination_refused' })
    expect(network.request).not.toHaveBeenCalled()
  })
  it.each(
    [
      [],
      Array.from({ length: 33 }, () => ({ address: '8.8.8.8', family: 4 })),
      [{ address: '8.8.8.8', family: 6 }],
    ].map((addresses) => ({ addresses })),
  )('rejects empty/excess/mismatched DNS candidates', async ({ addresses }) => {
    network.lookup.mockResolvedValue(addresses)
    await expect(sendCalDav(input())).rejects.toMatchObject({ code: 'destination_refused' })
    expect(network.request).not.toHaveBeenCalled()
  })
  it('enforces the ten-second absolute DNS deadline', async () => {
    vi.useFakeTimers()
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      const c = new AbortController()
      setTimeout(() => c.abort(), ms)
      return c.signal
    })
    network.lookup.mockReturnValue(new Promise(() => {}))
    const assertion = expect(sendCalDav(input())).rejects.toMatchObject({ code: 'timeout' })
    expect(timeout).toHaveBeenCalledWith(10000)
    await vi.advanceTimersByTimeAsync(10000)
    await assertion
  })
  it('enforces the same absolute deadline while a response body stalls', async () => {
    vi.useFakeTimers()
    vi.spyOn(AbortSignal, 'timeout').mockImplementation((ms) => {
      const c = new AbortController()
      setTimeout(() => c.abort(), ms)
      return c.signal
    })
    network.lookup.mockResolvedValue([{ address: '8.8.8.8', family: 4 }])
    network.request.mockImplementation((_url, options, callback) => {
      const req = new EventEmitter() as EventEmitter & { end: () => void }
      req.end = () => {
        callback(Object.assign(new EventEmitter(), { headers: {}, statusCode: 207 }))
        options.signal.addEventListener('abort', () => req.emit('error', Error('abort')))
      }
      return req
    })
    const assertion = expect(sendCalDav(input())).rejects.toMatchObject({ code: 'timeout' })
    await vi.advanceTimersByTimeAsync(10000)
    await assertion
  })
})
