import { createServer } from 'node:http'
import { BlockList, isIP } from 'node:net'
import { bookingDomainName } from './booking-domain-name.ts'

type Decision = 204 | 403 | 429 | 503

/** Private ingress only. Never mount this on the public app or infer the peer from headers. */
export function createTlsAskServer(
  peer: string,
  ask: (name: string) => Promise<Decision>,
  now = () => performance.now(),
) {
  if (!isIP(peer) || peer.includes('%')) throw new Error('Expected one TLS proxy IP address')
  // Match the exact address even on a dual-stack socket with IPv4-mapped peers.
  const trusted = new BlockList()
  trusted.addAddress(peer, isIP(peer) === 6 ? 'ipv6' : 'ipv4')
  let pending = 0
  let failures = 0
  let retryAt = 0
  // Reject before touching the database. After a cooldown let one query test
  // recovery. The queue can trigger it through a pinned probe on an idle edge.
  const blocked = () => now() < retryAt
  const server = createServer(
    {
      headersTimeout: 2000,
      requestTimeout: 2000,
      connectionsCheckingInterval: 500,
      maxHeaderSize: 4096,
    },
    async (req, res) => {
      const reply = (status: Decision) => {
        if (res.writableEnded || res.destroyed) return
        res.writeHead(status, { 'Cache-Control': 'no-store' }).end()
      }
      const address = req.socket.remoteAddress
      if (!address || !trusted.check(address, isIP(address) === 6 ? 'ipv6' : 'ipv4'))
        return reply(403)
      if (
        req.method !== 'GET' ||
        req.headers['transfer-encoding'] !== undefined ||
        (req.headers['content-length'] ?? '0') !== '0'
      )
        return reply(403)
      // Match raw origin-form before any decoding, path normalization or Unicode case folding.
      const name = /^\/internal\/tls\/ask\?domain=([A-Za-z0-9.-]+)$/
        .exec(req.url ?? '')?.[1]
        ?.toLowerCase()
      if (!name || bookingDomainName(name, []) !== name) return reply(403)
      if (pending >= 8) return reply(429)
      if (blocked()) return reply(503)
      if (retryAt) retryAt = Number.POSITIVE_INFINITY
      let answered = false
      const finish = (status: Decision) => {
        if (answered) return
        answered = true
        if (status === 503) {
          if (++failures >= 5) retryAt = now() + 30_000
        } else if (!retryAt || retryAt === Number.POSITIVE_INFINITY) {
          retryAt = 0
          failures = 0
        }
        reply(status)
      }

      // Keep charging the slot for a slow query even after the edge has received a refusal.
      pending++
      const deadline = setTimeout(() => finish(503), 500)
      try {
        const status = await ask(name)
        finish(status === 204 || status === 403 || status === 429 ? status : 503)
      } catch {
        finish(503)
      } finally {
        clearTimeout(deadline)
        pending--
      }
    },
  )
  server.maxConnections = 64
  return Object.assign(server, { blocked })
}
