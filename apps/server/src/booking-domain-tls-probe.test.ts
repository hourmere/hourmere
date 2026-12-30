import { execFileSync } from 'node:child_process'
import { X509Certificate } from 'node:crypto'
import { once } from 'node:events'
import { type ConnectionOptions, createServer } from 'node:tls'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { probeBookingDomainTls } from './booking-domain-tls-probe.ts'

const edge = vi.hoisted(() => ({ port: 0, ca: '', dial: vi.fn() }))
vi.mock('node:tls', async (original) => {
  const tls = await original<typeof import('node:tls')>()
  return {
    ...tls,
    connect(options: ConnectionOptions) {
      edge.dial(options)
      if (options.host !== '127.0.0.1') throw new Error('Loopback only')
      return tls.connect({ ...options, port: edge.port, ca: edge.ca })
    },
  }
})

const name = 'meet.example.org'
const failure = /^Booking domain TLS probe failed$/
// Keep the short-lived fixture identity in memory. Only the port and trust
// anchor are substituted, so Node performs a real TLS handshake and validation.
const pem = execFileSync(
  'openssl',
  [
    'req',
    '-x509',
    '-newkey',
    'ec',
    '-pkeyopt',
    'ec_paramgen_curve:P-256',
    '-nodes',
    '-keyout',
    '-',
    '-out',
    '-',
    '-days',
    '365',
    '-subj',
    `/CN=${name}`,
    '-addext',
    `subjectAltName=DNS:${name},DNS:*.other.example.org`,
  ],
  { stdio: ['ignore', 'pipe', 'ignore'] },
)
const cert = new X509Certificate(pem)
const server = createServer({ key: pem, cert: pem })

beforeAll(async () => {
  edge.ca = cert.toString()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing test port')
  edge.port = address.port
})

afterEach(() => {
  vi.restoreAllMocks()
  edge.ca = cert.toString()
  edge.dial.mockClear()
})

afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())))

it('dials only the configured IP with the claim SNI and returns the actual expiry', async () => {
  await expect(probeBookingDomainTls('127.0.0.1', name)).resolves.toEqual(cert.validToDate)
  expect(edge.dial).toHaveBeenCalledExactlyOnceWith({
    host: '127.0.0.1',
    port: 443,
    servername: name,
    rejectUnauthorized: true,
  })
})

it('refuses to resolve a name or parse a URL as the ingress address', async () => {
  for (const address of [name, 'https://127.0.0.1', '127.0.0.1:443', 'fe80::1%eth0']) {
    await expect(probeBookingDomainTls(address, name)).rejects.toThrow(failure)
  }
  expect(edge.dial).not.toHaveBeenCalled()
})

it('rejects an untrusted chain, another name, and a shared wildcard without leaking details', async () => {
  for (const other of ['another.example.org', 'meet.other.example.org']) {
    await expect(probeBookingDomainTls('127.0.0.1', other)).rejects.toThrow(failure)
  }
  edge.ca = ''
  await expect(probeBookingDomainTls('127.0.0.1', name)).rejects.toThrow(failure)
})

it('rejects the certificate at the expiry boundary', async () => {
  vi.spyOn(Date, 'now').mockReturnValue(cert.validToDate.getTime())
  await expect(probeBookingDomainTls('127.0.0.1', name)).rejects.toThrow(failure)
})

it('aborts and closes the socket when the absolute deadline elapses', async () => {
  const controller = new AbortController()
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal)
  const probe = probeBookingDomainTls('127.0.0.1', name)
  controller.abort()
  await expect(probe).rejects.toThrow(failure)
  expect(timeout).toHaveBeenCalledWith(15_000)
})
