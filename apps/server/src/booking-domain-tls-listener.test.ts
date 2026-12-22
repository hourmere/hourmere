import { once } from 'node:events'
import { request } from 'node:http'
import { text } from 'node:stream/consumers'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { createTlsAskServer } from './booking-domain-tls-listener.ts'

const prefix = '/internal/tls/ask?domain='
const valid = `${prefix}Meet.Customer.ORG`

async function listen(peer = '127.0.0.1', now?: () => number) {
  const ask = vi.fn<Parameters<typeof createTlsAskServer>[1]>().mockResolvedValue(204)
  const server = createTlsAskServer(peer, ask, now)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  onTestFinished(() => server[Symbol.asyncDispose]())
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('No loopback port')
  const send = async (path = valid, method = 'GET') => {
    const req = request({
      host: '127.0.0.1',
      port: address.port,
      method,
      path,
      headers: { 'x-forwarded-for': peer, forwarded: `for=${peer}`, 'x-real-ip': peer },
    })
    req.end()
    const [res] = await once(req, 'response')
    expect(await text(res)).toBe('')
    expect(res.headers['cache-control']).toBe('no-store')
    expect(res.headers.location).toBeUndefined()
    expect(res.headers['set-cookie']).toBeUndefined()
    return res.statusCode
  }
  return { ask, send }
}

describe('private TLS approval listener', () => {
  it('rejects a different socket peer even with spoofed forwarding headers', async () => {
    const { ask, send } = await listen('192.0.2.10')
    expect(await send()).toBe(403)
    expect(ask).not.toHaveBeenCalled()
  })

  it('requires a single literal peer and recognizes its IPv4-mapped form', async () => {
    for (const peer of ['', 'proxy', '127.0.0.0/8', 'fe80::1%eth0'])
      expect(() => createTlsAskServer(peer, async () => 204)).toThrow()
    const { ask, send } = await listen('::ffff:127.0.0.1')
    expect(await send()).toBe(204)
    expect(ask).toHaveBeenCalledExactlyOnceWith('meet.customer.org')
  })

  it('rejects ambiguous names and targets without looking them up', async () => {
    const { ask, send } = await listen()
    for (const name of [
      '',
      '127.0.0.1',
      '127.1',
      '[::1]',
      'customer.org',
      'meet.example.org',
      'tenant.github.io',
      'meet.example.invalid',
      'Meet.Customer.ORG.',
      'meet..customer.org',
      '-meet.customer.org',
      'meet-.customer.org',
      'meet.customer.org:443',
      'xn--caf-dma.customer.org',
      'caf%C3%A9.customer.org',
      '%E2%84%AA.customer.org',
      'meet%2ecustomer.org',
      'a%2Fmeet.customer.org',
      'meet.customer.org%00',
      'meet.customer.org&domain=meet.customer.org',
      'meet.customer.org&other=1',
    ])
      expect(await send(prefix + name), name).toBe(403)
    for (const path of ['/internal/tls/ask', `/x/..${valid}`, `http://customer.org${valid}`])
      expect(await send(path)).toBe(403)
    for (const method of ['HEAD', 'POST']) expect(await send(valid, method)).toBe(403)
    expect(ask).not.toHaveBeenCalled()
  })

  it('returns empty decisions and fails closed on lookup errors', async () => {
    const { ask, send } = await listen()
    ask
      .mockResolvedValueOnce(403)
      .mockResolvedValueOnce(429)
      .mockRejectedValueOnce(new Error('private'))
    expect(await send()).toBe(403)
    expect(await send()).toBe(429)
    expect(await send()).toBe(503)
    expect(await send()).toBe(204)
  })

  it('opens after five unavailable decisions and allows one recovery probe after 30s', async () => {
    let now = 0
    const { ask, send } = await listen('127.0.0.1', () => now)
    ask.mockResolvedValue(503)
    for (let i = 0; i < 4; i++) expect(await send()).toBe(503)
    ask.mockResolvedValueOnce(403)
    expect(await send()).toBe(403)
    for (let i = 0; i < 5; i++) expect(await send()).toBe(503)
    expect(ask).toHaveBeenCalledTimes(10)
    now = 29_999
    expect(await send(`${prefix}other.customer.org`)).toBe(503)
    expect(ask).toHaveBeenCalledTimes(10)
    now++
    const recovery = Promise.withResolvers<204>()
    const started = Promise.withResolvers<void>()
    ask.mockImplementationOnce(() => {
      started.resolve()
      return recovery.promise
    })
    const first = send()
    await started.promise
    expect(await send()).toBe(503)
    expect(ask).toHaveBeenCalledTimes(11)
    recovery.resolve(204)
    expect(await first).toBe(204)
    ask.mockResolvedValue(204)
    expect(await send()).toBe(204)
    expect(ask).toHaveBeenCalledTimes(12)
  })

  it('bounds stalled lookups even after their response deadlines', async () => {
    const { ask, send } = await listen()
    const stalled = Promise.withResolvers<204>()
    ask.mockReturnValue(stalled.promise)
    try {
      const replies = await Promise.all(Array.from({ length: 9 }, () => send()))
      expect(replies.filter((status) => status === 503)).toHaveLength(8)
      expect(await send()).toBe(429)
      expect(ask).toHaveBeenCalledTimes(8)
    } finally {
      stalled.resolve(204)
    }
  })
})
