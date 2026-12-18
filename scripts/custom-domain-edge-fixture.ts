// Executed only inside the isolated Compose rehearsal, as the upstream or a public client.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, request as http } from 'node:http'
import { connect as http2 } from 'node:http2'
import { request as https } from 'node:https'
import { text } from 'node:stream/consumers'
import { setTimeout as delay } from 'node:timers/promises'
import { connect } from 'node:tls'

const main = 'main.edge.test'
const customer = 'meet.customer.org'
const denied = 'denied.customer.org'
const booking = '/team/Acme/demo'
const ask = `/internal/tls/ask?domain=${customer}`
const mode = process.argv[2]

async function serve() {
  const { createTlsAskServer } = await import('../apps/server/src/booking-domain-tls-listener.ts')
  const { CUSTOM_DOMAINS_PROXY_IP: peer, CUSTOM_DOMAINS_ASK_ADDRESS: bind } = process.env
  assert(peer && bind)
  const approval = createTlsAskServer(peer, async (name) => {
    console.log(name === customer ? 'allowed' : 'refused')
    return name === customer ? 204 : 403
  }).listen(9081, bind)
  await once(approval, 'listening')
  // Even from the web container, forged forwarding cannot impersonate the edge.
  assert.equal(
    (await fetch(`http://${bind}:9081${ask}`, { headers: { 'X-Forwarded-For': peer } })).status,
    403,
  )
  createServer((req, res) => {
    const { headers, url } = req
    if (url?.startsWith('/fail/')) return req.socket.destroy()
    if (url?.startsWith('/internal/tls/ask')) return res.writeHead(500).end()
    if (headers.host === main)
      return res.writeHead(200, { 'Set-Cookie': 'main-only' }).end('healthy')
    if (headers.host !== customer || url?.split('?')[0] !== booking) return res.writeHead(404).end()
    res.writeHead(200, { 'Set-Cookie': 'must-not-escape' }).end(JSON.stringify({ url, headers }))
  }).listen(3000)
}

async function exercise() {
  const ca = await text(process.stdin)
  async function certificate(servername: string) {
    const socket = connect({ host: 'proxy', port: 443, servername, ca })
    try {
      await once(socket, 'secureConnect', { signal: AbortSignal.timeout(3000) })
      const cert = socket.getPeerX509Certificate()
      assert.equal(cert?.subjectAltName, `DNS:${servername}`)
      return { serial: cert.serialNumber, expiry: cert.validToDate.getTime() }
    } finally {
      socket.destroy()
    }
  }
  async function send(host: string, path: string, servername = host, method = 'GET') {
    const request = servername ? https : http
    const req = request({
      host: 'proxy',
      port: servername ? 443 : 80,
      servername,
      ca,
      method,
      path,
      agent: false,
      signal: AbortSignal.timeout(3000),
      headers: {
        host,
        cookie: 'private-cookie',
        authorization: 'Bearer private-credential',
        forwarded: 'host=spoof',
        'x-forwarded-host': 'spoof',
        'x-forwarded-port': '123',
        'x-forwarded-for': '192.0.2.222',
        'x-forwarded-proto': 'http',
        'x-hourmere-client-ip': 'spoof',
        'x-hourmere-booking-context': 'private-context',
      },
    })
    req.end()
    const [res] = await once(req, 'response')
    return { status: res.statusCode, headers: res.headers, body: await text(res) }
  }
  const health = await send(main, '/api/health')
  assert.equal(health.status, 200)
  assert.equal(health.body, 'healthy')
  assert.deepEqual(health.headers['set-cookie'], ['main-only'])
  const first = await certificate(customer)
  if (mode !== 'issue') {
    assert.equal(first.serial, process.argv[3], 'cold load must reuse the persisted certificate')
    if (mode === 'cold') return
    while (Date.now() < first.expiry) {
      await delay(500)
      const next = await certificate(customer)
      if (next.serial !== first.serial) {
        assert(next.expiry > first.expiry && Date.now() < first.expiry, 'renew before expiry')
        return
      }
    }
    assert.fail('no renewal before expiry')
  }
  assert.equal((await send(main, '/internal/demo')).status, 200)
  await assert.rejects(certificate(denied), /alert internal error|handshake failure/i)
  for (const port of [9081, 2019]) {
    await assert.rejects(
      fetch(`http://proxy:${port}${ask}`, { signal: AbortSignal.timeout(2000) }),
      (error: Error) => (error.cause as NodeJS.ErrnoException)?.code === 'ECONNREFUSED',
    )
  }
  // A client on a reused HTTP/2 connection must not switch to main via :authority.
  const session = http2('https://proxy', { servername: customer, ca })
  try {
    const stream = session.request({ ':authority': main, ':path': booking })
    const [response] = await once(stream, 'response', { signal: AbortSignal.timeout(3000) })
    assert.equal(response[':status'], 421)
  } finally {
    session.destroy()
  }
  assert.equal((await send(main, booking, customer)).status, 421)
  assert.equal((await send(customer, booking, main)).status, 421)
  assert.equal((await send(`${customer}:444`, booking, customer)).status, 421)
  assert.equal((await send(customer, `https://${customer}${booking}`)).status, 421)
  for (const host of [customer, main]) {
    assert.equal((await send(host, ask)).status, 403)
    assert.equal((await send(host, ask, '')).status, 403)
  }
  const path = `${booking}?language=zh-CN&start=private-query`
  const page = await send(customer, path)
  assert.equal(page.status, 200)
  assert.equal(page.headers['set-cookie'], undefined)
  const forwarded = JSON.parse(page.body)
  assert.equal(forwarded.url, path)
  assert.equal(forwarded.headers.host, customer)
  assert.equal(forwarded.headers['x-forwarded-proto'], 'https')
  assert(
    forwarded.headers['x-forwarded-for'] && forwarded.headers['x-forwarded-for'] !== '192.0.2.222',
  )
  for (const name of [
    'cookie',
    'authorization',
    'forwarded',
    'x-forwarded-host',
    'x-forwarded-port',
    'x-hourmere-client-ip',
    'x-hourmere-booking-context',
  ]) {
    assert.equal(forwarded.headers[name], undefined, name)
  }
  assert.equal(
    (await send(main, '/api/health', '')).headers.location.toLowerCase(),
    `https://${main}/api/health`,
  )
  for (const method of ['GET', 'HEAD']) {
    const upgrade = await send(customer, path, '', method)
    assert.equal(upgrade.status, 302)
    assert.equal(upgrade.headers['set-cookie'], undefined)
    assert.equal(upgrade.headers.location, `https://${customer}${booking}#`)
  }
  for (const response of [
    await send(denied, booking, ''),
    await send(customer, '/api/health', ''),
    await send(customer, booking, '', 'POST'),
    await send(customer, '/team/Acme/%64emo', ''),
  ]) {
    assert.equal(response.status, 421)
    assert.equal(response.headers.location, undefined)
  }
  assert.equal((await send(customer, '/fail/private-path?private-query')).status, 502)
  console.log(first.serial)
}

if (mode === 'serve') await serve()
else if (mode === 'issue' || mode === 'renew' || mode === 'cold') await exercise()
else throw new Error('Unexpected fixture role')
