import { createHash, randomUUID } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  type BookingDomainAnswers,
  type BookingDomainDnsConfig,
  bookingDomainResolver,
  checkBookingDomainDns,
  isBookingDomainDnsConfigured,
  issueBookingDomainProof,
} from './booking-domain-dns.ts'

const dns = vi.hoisted(() => ({
  constructors: vi.fn(),
  setServers: vi.fn(),
  resolveTxt: vi.fn(),
  resolveCname: vi.fn(),
  resolve4: vi.fn(),
  resolve6: vi.fn(),
  cancel: vi.fn(),
}))
vi.mock('node:dns/promises', () => ({
  lookup: vi.fn(() => {
    throw new Error('Unexpected system resolver')
  }),
  Resolver: class {
    constructor(options: unknown) {
      dns.constructors(options)
    }
    setServers = dns.setServers
    resolveTxt = dns.resolveTxt
    resolveCname = dns.resolveCname
    resolve4 = dns.resolve4
    resolve6 = dns.resolve6
    cancel = dns.cancel
  },
}))

const instance = 'https://app.hourmere.com'
const target = 'domains.hourmere.app'
const organizationId = randomUUID()
const name = 'meet.customer-site.org'
const issue = () => issueBookingDomainProof(instance, organizationId, name)
const current = issue()
const next = issue()
const claim = {
  organization_id: organizationId,
  name,
  generation: current.generation,
  challenge_digest: current.challengeDigest,
  staged_generation: next.generation,
  staged_digest: next.challengeDigest,
}
const valid: BookingDomainAnswers = {
  txt: [[current.txtValue]],
  txtAliases: [],
  cname: [target],
  targetAliases: [],
  ipv4: ['8.8.8.8'],
  ipv6: ['2606:4700:4700::1111'],
}

function config(a: Partial<BookingDomainAnswers> = {}, b = a): BookingDomainDnsConfig {
  return {
    instance,
    target,
    ingress: [...valid.ipv4, ...valid.ipv6],
    reservedZones: ['mail.operator.net'],
    resolvers: [
      { id: 'first', lookup: vi.fn(async () => ({ ...valid, ...a })) },
      { id: 'second', lookup: vi.fn(async () => ({ ...valid, ...b })) },
    ],
  }
}

afterEach(() => {
  vi.useRealTimers()
  vi.resetAllMocks()
})

describe('booking domain DNS', () => {
  it('issues a fresh TXT with purpose, main origin, organization, host and generation binding', async () => {
    expect(current.txtName).toBe(`_hourmere-booking.${name}`)
    expect(current.txtValue).toMatch(/^hourmere-booking=[\w-]{43}$/)
    expect(current.generation).not.toBe(next.generation)
    expect(current.txtValue).not.toBe(next.txtValue)
    expect(current.challengeDigest).toBe(
      createHash('sha256')
        .update(
          JSON.stringify([
            'hourmere-booking',
            instance,
            organizationId,
            name,
            current.generation,
            current.txtValue,
          ]),
        )
        .digest('hex'),
    )
    for (const changes of [
      { name: 'other.customer-site.org' },
      { organization_id: randomUUID() },
      { generation: randomUUID() },
    ])
      expect(await checkBookingDomainDns({ ...claim, ...changes }, config())).toBe('failed')
    expect(
      await checkBookingDomainDns(claim, { ...config(), instance: 'https://other.hourmere.com' }),
    ).toBe('failed')
    expect(
      await checkBookingDomainDns(
        {
          ...claim,
          generation: next.generation,
          challenge_digest: next.challengeDigest,
          staged_generation: null,
          staged_digest: null,
        },
        config(),
      ),
    ).toBe('failed')
  })

  it('requires two agreeing views, joining chunks per record and ignoring unrelated TXT', async () => {
    const old = {
      txt: [['unrelated'], [current.txtValue.slice(0, 8), current.txtValue.slice(8)]],
      cname: ['DOMAINS.Hourmere.App.'],
      ipv6: ['2606:4700:4700:0:0:0:0:1111'],
    }
    const fresh = { txt: [[next.txtValue]] }
    expect(await checkBookingDomainDns(claim, config(old, valid))).toBe('verify')
    expect(await checkBookingDomainDns(claim, config(fresh))).toBe('promote')
    expect(await checkBookingDomainDns(claim, config(old, fresh))).toBe('unknown')
    expect(await checkBookingDomainDns(claim, config(valid, { txt: [] }))).toBe('unknown')
    expect(
      await checkBookingDomainDns(
        claim,
        config({ cname: [] }, { cname: ['other.customer-site.org'] }),
      ),
    ).toBe('unknown')
    expect(await checkBookingDomainDns(claim, config(valid, { ipv6: [] }))).toBe('unknown')
    const {
      resolvers: [one],
    } = config()
    expect(await checkBookingDomainDns(claim, { ...config(), resolvers: [one, one] })).toBe(
      'unknown',
    )
    expect(one.lookup).not.toHaveBeenCalled()
  })

  it('rejects ambiguous or indirect proof, flattening, loops and unexpected target addresses', async () => {
    for (const answers of [
      { txt: [] },
      { txt: [[current.txtValue], [current.txtValue]] },
      { txt: [[current.txtValue], ['hourmere-booking=other']] },
      { txt: [[current.txtValue.slice(0, 8)], [current.txtValue.slice(8)]] },
      { txtAliases: ['other.customer-site.org'] },
      { targetAliases: [name] },
      { cname: [] },
      { cname: [name] },
      { cname: [target, name] },
      { cname: [`${target}..`] },
      { cname: ['fake.customer-site.org'] },
      { ipv4: [] },
      { ipv4: ['8.8.8.8', '10.0.0.1'] },
      { ipv4: ['1.1.1.1'] },
      { ipv6: ['::ffff:127.0.0.1'] },
      { ipv6: ['::1'] },
    ])
      expect(await checkBookingDomainDns(claim, config(answers))).toBe('failed')
  })

  it('never queries local, operator-owned or registrable names (including private suffixes)', async () => {
    const deps = config()
    for (const blocked of [
      'meet.org',
      'meet.example.com',
      'meet.example.org',
      'meet.example.net',
      'meet.operator.net',
      'book.home.arpa',
      'tenant.github.io',
      'meet.lan.local',
      'meet.hourmere.com',
      'sub.domains.hourmere.app',
      'meet.mail.operator.net',
      'xn--meet.customer-site.org',
      '127.0.0.1',
    ]) {
      expect(await checkBookingDomainDns({ ...claim, name: blocked }, deps)).toBe('failed')
    }
    for (const invalid of [
      { target: 'proxy.internal' },
      { target: 'app.hourmere.com' },
      { target: '127.0.0.1' },
      { ingress: ['127.0.0.1'] },
      { ingress: ['2001:db8::1'] },
    ]) {
      expect(isBookingDomainDnsConfigured({ ...deps, ...invalid })).toBe(false)
      expect(await checkBookingDomainDns(claim, { ...deps, ...invalid })).toBe('unknown')
    }
    for (const server of deps.resolvers) expect(server.lookup).not.toHaveBeenCalled()
  })

  it('treats oversized responses as unknown', async () => {
    for (const answers of [
      { txt: Array.from({ length: 33 }, () => ['unrelated']) },
      { txt: [Array.from({ length: 33 }, () => '')] },
      { txt: [['a'.repeat(256)]] },
      { txt: Array.from({ length: 3 }, () => Array.from({ length: 32 }, () => 'a'.repeat(255))) },
      { ipv4: Array.from({ length: 33 }, () => '1.1.1.1') },
    ])
      expect(await checkBookingDomainDns(claim, config(answers))).toBe('unknown')
  })

  it('pins each recursive server and queries only the absolute record owners', async () => {
    const deps: BookingDomainDnsConfig = {
      ...config(),
      ingress: valid.ipv4,
      resolvers: [bookingDomainResolver('10.0.0.1'), bookingDomainResolver('10.0.0.2')],
    }
    dns.resolveTxt.mockResolvedValue(valid.txt)
    dns.resolveCname.mockImplementation(async (owner: string) => {
      if (owner === `${name}.`) return [target]
      throw Object.assign(new Error(), { code: 'ENODATA' })
    })
    dns.resolve4.mockResolvedValue(valid.ipv4)
    dns.resolve6.mockRejectedValue({ code: 'ENODATA' })
    expect(await checkBookingDomainDns(claim, deps)).toBe('verify')
    expect(dns.setServers.mock.calls).toEqual([[['10.0.0.1']], [['10.0.0.2']]])
    expect(dns.constructors).toHaveBeenCalledWith({ timeout: 5000, tries: 1 })
    expect(dns.resolveTxt).toHaveBeenCalledWith(`${current.txtName}.`)
    for (const owner of [current.txtName, name, target])
      expect(dns.resolveCname).toHaveBeenCalledWith(`${owner}.`)
    expect(dns.resolve4.mock.calls).toEqual([[`${target}.`], [`${target}.`]])
    expect(dns.resolve6.mock.calls).toEqual([[`${target}.`], [`${target}.`]])
    expect(dns.cancel).toHaveBeenCalledTimes(2)
    dns.resolveTxt.mockRejectedValue({ code: 'ENOTFOUND' })
    expect(await checkBookingDomainDns(claim, deps)).toBe('failed')
    dns.resolveTxt.mockRejectedValue({ code: 'ESERVFAIL' })
    expect(await checkBookingDomainDns(claim, deps)).toBe('unknown')
    for (const server of [
      'dns.customer-site.org',
      '127.0.0.1:54',
      '::ffff:127.0.0.1',
      'fe80::1%en1',
    ])
      expect(() => bookingDomainResolver(server)).toThrow()
    expect(bookingDomainResolver('2001:db8::1').id).toBe(bookingDomainResolver('2001:0DB8:0::1').id)
  })

  it('cancels a stalled pair, limits parallel claims and frees the slots', async () => {
    vi.useFakeTimers()
    const deps = config()
    const abort = vi.fn()
    for (const server of deps.resolvers)
      server.lookup = async (_, __, signal) => {
        signal.addEventListener('abort', () => abort())
        return new Promise(() => {})
      }
    const pending = Array.from({ length: 4 }, () => checkBookingDomainDns(claim, deps))
    expect(await checkBookingDomainDns(claim, config())).toBe('unknown')
    await vi.advanceTimersByTimeAsync(5000)
    expect(await Promise.all(pending)).toEqual(Array(4).fill('unknown'))
    expect(abort).toHaveBeenCalledTimes(8)
    expect(await checkBookingDomainDns(claim, config())).toBe('verify')
  })
})
