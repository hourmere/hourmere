import { Hono } from 'hono'
import { describe, expect, it } from 'vitest'
import { createDomainIngress } from './custom-domain-ingress.ts'

const primary = 'hourmere.app'
const customer = 'book.customer.org'
const edge = '192.0.2.7'
const booking = '/team/Acme/demo'
const reject = { kind: 'reject' }

function listener(enabled = true) {
  const classify = createDomainIngress(
    `https://${primary}`,
    [edge, 'fd00::/64'],
    enabled ? [primary, 'operator.net'] : undefined,
  )
  const app = new Hono()
  app.all('*', (c) => {
    const result = classify(c)
    const kept = [...c.req.raw.headers.keys()].sort()
    return c.json({ result, kept })
  })
  return async ({
    target = booking,
    host = customer,
    authority = host,
    rawHeaders = ['Host', host],
    peer = edge,
    proto = 'https',
    method = 'GET',
  }: {
    target?: string
    host?: string
    authority?: string
    rawHeaders?: string[]
    peer?: string
    proto?: string
    method?: string
  } = {}) => {
    const url = new URL(target, `http://${authority}`)
    const response = await app.request(
      url.href,
      {
        method,
        headers: {
          host,
          forwarded: `host=${primary};proto=https`,
          'x-forwarded-host': primary,
          'x-forwarded-port': '443',
          'x-forwarded-for': edge,
          'x-forwarded-proto': proto,
          'x-hourmere-client-ip': edge,
          cookie: 'session=dummy',
          authorization: 'Bearer dummy',
        },
      },
      { incoming: { rawHeaders, url: target, socket: { remoteAddress: peer, localPort: 3000 } } },
    )
    return (await response.json()) as { result: unknown; kept: string[] }
  }
}

describe('custom domain ingress', () => {
  const request = listener()
  it('trusts only the socket peer, requires a single HTTPS protocol and strips credentials', async () => {
    for (const peer of [edge, `::ffff:${edge}`, 'fd00::1']) {
      expect(await request({ host: 'Book.Customer.org:443', peer })).toEqual({
        result: { kind: 'custom', name: customer, path: booking },
        kept: ['host', 'x-forwarded-for', 'x-forwarded-proto'],
      })
    }
    for (const peer of ['', '192.0.2.8', 'fd00:1::1'])
      expect((await request({ peer })).result).toEqual(reject)
    for (const proto of ['', 'http', 'https, https', 'http, https'])
      expect((await request({ proto })).result).toEqual(reject)
    expect((await listener(false)()).result).toEqual(reject)
  })

  it('drops untrusted forwarding and internal headers on main and preserves ordinary credentials', async () => {
    expect(await request({ host: primary, peer: '192.0.2.8' })).toEqual({
      result: { kind: 'main' },
      kept: ['authorization', 'cookie', 'host'],
    })
  })

  it('rejects missing, repeated, conflicting and malformed authority before dispatch', async () => {
    for (const rawHeaders of [
      [],
      ['Host', customer, 'HOST', customer],
      ['Host', customer, 'host', primary],
      ['host', primary],
      ['Host', customer, ':authority', primary],
    ])
      expect((await request({ rawHeaders })).result).toEqual(reject)
    for (const host of [
      '',
      primary,
      `${customer}:80`,
      `${customer}.`,
      `user@${customer}`,
      `${customer}, ${primary}`,
    ])
      expect((await request({ host, authority: customer })).result).toEqual(reject)
    for (const host of [
      `${customer}:8443`,
      `${customer}.`,
      'login.operator.net',
      'other.hourmere.app',
      'customer.org',
    ])
      expect((await request({ host })).result).toEqual(reject)
    expect((await request({ target: `https://${customer}${booking}` })).result).toEqual(reject)
    expect((await request({ target: `https://${primary}/app`, host: primary })).result).toEqual(
      reject,
    )
  })

  it('checks the original request target even when the Fetch path looks canonical', async () => {
    for (const target of [
      `/app/..${booking}`,
      `/a/%2e%2e${booking}`,
      '/team/Acme%2fdemo',
      '/team/Acme%255cdemo',
      '/team/Acme\\demo',
      `${booking}#x`,
    ])
      expect((await request({ target })).result).toEqual({ kind: 'custom', name: customer })
    expect((await request({ target: `${booking}?start=15%3A30` })).result).toEqual({
      kind: 'custom',
      name: customer,
      path: booking,
    })
  })

  it('keeps the exact Docker health probe on loopback only', async () => {
    const probe = { target: '/api/health', host: '127.0.0.1:3000', peer: '::ffff:127.0.0.1' }
    expect((await request(probe)).result).toEqual({ kind: 'main' })
    expect((await request({ ...probe, target: '/app' })).result).toEqual(reject)
    expect((await request({ ...probe, peer: edge })).result).toEqual(reject)
    expect((await request({ ...probe, method: 'POST' })).result).toEqual(reject)
    expect((await request({ ...probe, host: '127.0.0.1:3001' })).result).toEqual(reject)
  })
})
