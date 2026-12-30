// Offline check of the actual TCP gate. No published ports, DNS, CA or application.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { connect, createServer, type Socket } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { connect as tls } from 'node:tls'
import { fileURLToPath } from 'node:url'

if (process.argv[2] !== 'fixture') {
  const config = readFileSync(new URL('../haproxy.custom-domains.cfg', import.meta.url), 'utf8')
  const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8' }).trim()
  // Exercise the real rules with reduced thresholds and a short cool-down.
  const gate = docker(
    'run',
    '-d',
    '--network',
    'none',
    '--pull',
    'never',
    '-e',
    'CADDY_IP=127.0.0.1',
    '-e',
    'PUBLIC_URL=https://Main.Edge.Test',
    '-e',
    `CONFIG=${config
      .replace('gt 60', 'gt 4')
      .replace('gt 20 }', 'gt 2 }')
      .replace('gt 200', 'gt 8')
      .replace('expire 10s', 'expire 2s')}`,
    'haproxy:3.2-alpine',
    'sh',
    '-c',
    'printf "%s\\n" "$CONFIG" > /tmp/test.cfg && exec haproxy -db -f /tmp/test.cfg',
  )
  try {
    const script = fileURLToPath(import.meta.url)
    console.log(
      docker(
        'run',
        '--rm',
        '--network',
        `container:${gate}`,
        '--pull',
        'never',
        '-v',
        `${script}:/check.ts:ro`,
        'node:26-slim',
        'node',
        '/check.ts',
        'fixture',
      ),
    )
  } finally {
    docker('rm', '-f', gate)
  }
} else {
  // Record the actual ClientHello to drive the TCP gate with the native TLS stack.
  async function hello(servername: string) {
    const loop = createServer().listen(0, '127.0.0.1')
    await once(loop, 'listening')
    const address = loop.address()
    assert(address && typeof address !== 'string')
    const client = tls({ host: '127.0.0.1', port: address.port, servername })
    client.on('error', () => {})
    const [peer] = await once(loop, 'connection')
    const [hello] = await once(peer, 'data')
    peer.destroy()
    client.destroy()
    loop.close()
    return hello
  }
  const personal = await hello('meet.customer.org')
  const primary = await hello('main.edge.test')
  const sockets = new Set<Socket>()
  const backend = createServer((peer) => {
    sockets.add(peer)
    peer.on('error', () => {})
    peer.once('close', () => sockets.delete(peer))
    peer.on('readable', function readHeader() {
      const data = peer.read(20)
      if (!data) return
      peer.off('readable', readHeader)
      peer.resume()
      // v2 PROXY TCP4, originating address. Return a synthetic admission marker.
      assert.equal(data.subarray(0, 14).toString('hex'), '0d0a0d0a000d0a515549540a2111')
      peer.write(data.subarray(16, 20))
    })
  }).listen(443, '127.0.0.1')
  await once(backend, 'listening')
  async function attempt(last: number, admitted: boolean, main = false, hold = false) {
    const socket = connect({ host: '127.0.0.1', port: 8443, localAddress: `127.0.0.${last}` })
    await once(socket, 'connect')
    const result = new Promise<boolean>((resolve) => {
      socket.on('readable', () => {
        const data = socket.read(4)
        if (data) resolve(data.join('.') === `127.0.0.${last}`)
      })
      socket.once('close', () => resolve(false))
    })
    socket.write(main ? primary : personal)
    socket.on('error', () => {})
    socket.setTimeout(1500, () => socket.destroy())
    assert.equal(await result, admitted, `source ${last}, main ${main}`)
    if (!hold) {
      socket.destroy()
      // Let HAProxy retire this connection before measuring the next rate.
      await delay(10)
    }
    return socket
  }
  try {
    const a = await attempt(2, true, false, true)
    const b = await attempt(2, true, false, true)
    await attempt(2, false)
    a.destroy()
    b.destroy()
    await delay(2100)
    for (let i = 0; i < 4; i++) await attempt(3, true)
    await attempt(3, false)
    for (let i = 0; i < 4; i++) await attempt(4, true)
    await attempt(5, false)
    await attempt(5, true, true)
    await delay(1200)
    await attempt(6, false)
    await delay(1100)
    await attempt(6, true)
    console.log(
      'PASS: per-IP concurrency and rate, global breaker, main SNI, recovery and client IP',
    )
  } finally {
    backend.close()
    for (const peer of sockets) peer.destroy()
  }
}
