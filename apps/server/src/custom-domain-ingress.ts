import type { HttpBindings } from '@hono/node-server'
import { CLIENT_IP_HEADER } from '@hourmere/auth'
import type { Context } from 'hono'
import { bookingDomainName } from './booking-domain-name.ts'
import { createTrustedProxyCheck } from './client-ip.ts'

type Ingress =
  | { kind: 'main' }
  | { kind: 'reject' }
  | { kind: 'custom'; name: string; path: string | undefined }

function incoming(c: Context) {
  const env: Partial<HttpBindings> | undefined = c.env
  return env?.incoming
}

function localListener(c: Context) {
  const socket = incoming(c)?.socket
  const peer = socket?.remoteAddress
  return (
    (peer === '127.0.0.1' || peer === '::ffff:127.0.0.1' || peer === '::1') &&
    c.req.header('host') === `127.0.0.1:${socket?.localPort}`
  )
}

/** Without an ingress target, retain the existing local listener for direct
 * self-hosted use. External HTTPS traffic still cannot fall through to the SPA. */
export function singleHostRequest(c: Context) {
  const req = incoming(c)
  return (!req?.url && !(req?.socket && c.req.header('host'))) || localListener(c)
}

/** Node's Fetch adapter may already have collapsed literal or encoded dot segments. */
export function rawRequestPath(c: Context): string | undefined {
  const url = new URL(c.req.url)
  const target = incoming(c)?.url ?? url.pathname
  const path = target.split('?', 1)[0]
  if (path !== url.pathname || target.includes('#') || url.hash || path.includes('%')) return
  return path
}

/** The public listener is HTTP/1 behind the edge. Require a single real Host on the wire. */
function requestHost(c: Context, url: URL) {
  const req = incoming(c)
  const host = c.req.header('host')
  if (!req) return host ?? url.host // Fetch without a socket carries its authority in the URL.
  if (req.url !== undefined && !req.url.startsWith('/')) return // absolute-form request
  const raw = req.rawHeaders
  if (raw) {
    let seen = false
    for (let i = 0; i < raw.length; i += 2) {
      const key = raw[i]?.toLowerCase()
      if (key === ':authority') return
      if (key !== 'host') continue
      if (seen || raw[i + 1] !== host) return
      seen = true
    }
    if (!seen) return
  }
  return host
}

export function createDomainIngress(
  publicUrl: string,
  trustedProxies: readonly string[],
  reservedZones: readonly string[] | undefined,
) {
  const main = new URL(publicUrl)
  const trusted = createTrustedProxyCheck(trustedProxies)
  // TLS terminates at the proxy. The upstream request URL can be HTTP even for port 443.
  const authority = (value: string) =>
    value.toLowerCase().replace(main.protocol === 'https:' ? /:443$/ : /:80$/, '')
  const reject = { kind: 'reject' } as const
  return (c: Context): Ingress => {
    const url = new URL(c.req.url)
    const host = requestHost(c, url)
    if (!host || authority(host) !== authority(url.host)) return reject
    const socket = incoming(c)?.socket
    const peer = socket?.remoteAddress
    const fromEdge = trusted(peer)
    const headers = c.req.raw.headers
    // Forwarded host is never a second routing authority, including from a trusted proxy.
    headers.delete('forwarded')
    headers.delete('x-forwarded-host')
    headers.delete('x-forwarded-port')
    headers.delete(CLIENT_IP_HEADER)
    if (!fromEdge) {
      headers.delete('x-forwarded-for')
      headers.delete('x-forwarded-proto')
    }
    if (authority(host) === main.host) return { kind: 'main' }
    // Docker probes the private listener directly, with its actual port and no proxy.
    if (
      localListener(c) &&
      (c.req.method === 'GET' || c.req.method === 'HEAD') &&
      rawRequestPath(c) === '/api/health'
    )
      return { kind: 'main' }
    if (!reservedZones || !fromEdge || headers.get('x-forwarded-proto') !== 'https') return reject
    const name = bookingDomainName(authority(host), reservedZones)
    if (!name) return reject
    headers.delete('cookie')
    headers.delete('authorization')
    return { kind: 'custom', name, path: rawRequestPath(c) }
  }
}
