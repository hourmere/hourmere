import { createServer } from 'node:http'
import { BlockList, isIP } from 'node:net'
import { tlsRegistrableDomain } from './booking-domain-tls-policy.ts'

type Decision = 204 | 403 | 429 | 503

/** Private ingress only. Never mount this on the public app or infer the peer from headers. */
export function createTlsAskServer(peer: string, ask: (name: string) => Promise<Decision>) {
  if (!isIP(peer) || peer.includes('%')) throw new Error('Expected one TLS proxy IP address')
  // Match the exact address even on a dual-stack socket with IPv4-mapped peers.
  const trusted = new BlockList()
  trusted.addAddress(peer, isIP(peer) === 6 ? 'ipv6' : 'ipv4')
  let pending = 0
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
      if (!name || !tlsRegistrableDomain(name)) return reply(403)
      if (pending >= 8) return reply(429)

      // Keep charging the slot for a slow query even after the edge has received a refusal.
      pending++
      const deadline = setTimeout(() => reply(503), 500)
      try {
        const status = await ask(name)
        reply(status === 204 || status === 403 || status === 429 ? status : 503)
      } catch {
        reply(503)
      } finally {
        clearTimeout(deadline)
        pending--
      }
    },
  )
  server.maxConnections = 64
  return server
}
