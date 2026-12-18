import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { Resolver } from 'node:dns/promises'
import { isIP } from 'node:net'
import type { BookingDomains } from '@hourmere/db'
import { isPublicAddress, isPublicHttpsUrl, MAX_DNS_ANSWERS } from '@hourmere/outbound'
import type { Selectable } from 'kysely'
import { parse } from 'tldts'

const prefix = 'hourmere-booking='
const txtOwner = (name: string) => `_hourmere-booking.${name}`
const timeout = 5_000

export function bookingDomainDigest(
  instance: string,
  organizationId: string,
  name: string,
  generation: string,
  txtValue: string,
) {
  return createHash('sha256')
    .update(
      JSON.stringify([
        'hourmere-booking',
        new URL(instance).origin,
        organizationId,
        name,
        generation,
        txtValue,
      ]),
    )
    .digest('hex')
}

/** Only generation and challengeDigest go to createBookingDomain / rotateBookingDomain.
 * Return the TXT to the authorized caller once, never to a worker payload. */
export function issueBookingDomainProof(instance: string, organizationId: string, name: string) {
  const generation = randomUUID()
  const txtValue = prefix + randomBytes(32).toString('base64url')
  return {
    generation,
    challengeDigest: bookingDomainDigest(instance, organizationId, name, generation, txtValue),
    txtName: txtOwner(name),
    txtValue,
  }
}

export interface BookingDomainAnswers {
  txt: string[][]
  txtAliases: string[]
  cname: string[]
  targetAliases: string[]
  ipv4: string[]
  ipv6: string[]
}

export interface BookingDomainResolver {
  id: string
  lookup(name: string, target: string, signal: AbortSignal): Promise<BookingDomainAnswers>
}

export interface BookingDomainDnsConfig {
  instance: string
  target: string
  ingress: readonly string[]
  heldNames?: readonly string[]
  reservedZones?: readonly string[]
  resolvers: readonly [BookingDomainResolver, BookingDomainResolver]
}

function address(ip: string) {
  if (isIP(ip) === 4) return ip
  if (isIP(ip) === 6 && !ip.includes('%')) {
    const host = new URL(`https://[${ip}]/`).hostname
    return host.slice(1, -1)
  }
  throw new Error('Invalid DNS address')
}

function missing(error: unknown): never[] {
  if (
    error &&
    typeof error === 'object' &&
    'code' in error &&
    (error.code === 'ENOTFOUND' || error.code === 'ENODATA')
  )
    return []
  throw new Error('DNS lookup unavailable')
}

/** The operator supplies two independent validating recursive servers. Pin each
 * view to one address, use absolute queries and never resolve a returned alias. */
export function bookingDomainResolver(server: string): BookingDomainResolver {
  const id = address(server)
  if (id.startsWith('::ffff:')) throw new Error('Invalid DNS server')
  return {
    id,
    async lookup(name, target, signal) {
      const resolver = new Resolver({ timeout, tries: 1 })
      resolver.setServers([id])
      const cancel = () => resolver.cancel()
      signal.addEventListener('abort', cancel, { once: true })
      try {
        signal.throwIfAborted()
        const owner = `${txtOwner(name)}.`
        const ingress = `${target}.`
        const [txt, txtAliases, cname, targetAliases, ipv4, ipv6] = await Promise.all([
          resolver.resolveTxt(owner).catch(missing),
          resolver.resolveCname(owner).catch(missing),
          resolver.resolveCname(`${name}.`).catch(missing),
          resolver.resolveCname(ingress).catch(missing),
          resolver.resolve4(ingress).catch(missing),
          resolver.resolve6(ingress).catch(missing),
        ])
        return { txt, txtAliases, cname, targetAliases, ipv4, ipv6 }
      } finally {
        signal.removeEventListener('abort', cancel)
        cancel()
      }
    },
  }
}

const reserved = new Set(['example.org', 'example.net', 'example.com'])
function publicName(name: string) {
  const { domain, isIcann, isPrivate } = parse(name, { allowPrivateDomains: true })
  return (
    !!domain &&
    (isIcann === true || isPrivate === true) &&
    !reserved.has(domain) &&
    !name.endsWith('.arpa') &&
    name.length <= 253 &&
    /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/.test(name) &&
    !/(^|\.)xn--/.test(name) &&
    isPublicHttpsUrl(new URL(`https://${name}/`))
  )
}

export function isBookingDomainDnsConfigured({
  instance,
  target,
  ingress,
  resolvers,
}: BookingDomainDnsConfig) {
  const main = URL.parse(instance)
  return (
    main?.protocol === 'https:' &&
    main.hostname !== target &&
    publicName(target) &&
    ingress.length > 0 &&
    ingress.length <= MAX_DNS_ANSWERS &&
    ingress.every((ip) => !ip.includes('%') && isPublicAddress(ip)) &&
    new Set(ingress.map(address)).size === ingress.length &&
    resolvers.length === 2 &&
    !!resolvers[0].id &&
    !!resolvers[1].id &&
    resolvers[0].id !== resolvers[1].id
  )
}

// Bound both the native adapter and injected views before joining or comparing.
// Unrelated TXT records and chunk boundaries do not affect agreement.
function normalized({ txt, txtAliases, cname, targetAliases, ipv4, ipv6 }: BookingDomainAnswers) {
  let bytes = 0
  if (
    [txt, txtAliases, cname, targetAliases, ipv4, ipv6].some(
      (records) => records.length > MAX_DNS_ANSWERS,
    )
  )
    throw new Error('Too many DNS answers')
  const proofs = txt
    .map((record) => {
      if (record.length > 32 || record.some((chunk) => Buffer.byteLength(chunk) > 255))
        throw new Error('Invalid DNS chunks')
      const value = record.join('')
      bytes += Buffer.byteLength(value)
      if (bytes > 16_384) throw new Error('Oversized DNS response')
      return value
    })
    .filter((value) => value.startsWith(prefix))
    .sort()
  const names = (records: string[]) =>
    records
      .map((value) => {
        if (value.length > 254 || !/^[\x21-\x7e]+$/.test(value)) throw new Error('Invalid DNS name')
        return value.replace(/\.$/, '').toLowerCase()
      })
      .sort()
  return {
    proofs,
    txtAliases: names(txtAliases),
    cname: names(cname),
    targetAliases: names(targetAliases),
    ipv4: ipv4.map(address).sort(),
    ipv6: ipv6.map(address).sort(),
  }
}

type Proof = Pick<
  Selectable<BookingDomains>,
  | 'name'
  | 'organization_id'
  | 'generation'
  | 'challenge_digest'
  | 'staged_generation'
  | 'staged_digest'
>
let inFlight = 0

/** DNS runs outside locks. The caller checks the persisted version, grant and
 * deadlines again under lock, even after two agreeing positive observations. */
export async function checkBookingDomainDns(
  claim: Proof,
  config: BookingDomainDnsConfig,
): Promise<'verify' | 'promote' | 'unknown' | 'failed'> {
  const { instance, target, ingress, resolvers } = config
  const { organization_id: organizationId, name } = claim
  if (!organizationId || !isBookingDomainDnsConfigured(config) || inFlight >= 4) return 'unknown'
  const parsed = parse(name, { allowPrivateDomains: true })
  const operatorZones = [new URL(instance).hostname, target, ...(config.reservedZones ?? [])].map(
    (host) => parse(host, { allowPrivateDomains: true }).domain ?? host,
  )
  if (
    !publicName(name) ||
    txtOwner(name).length > 253 ||
    !parsed.subdomain ||
    operatorZones.some((zone) => name === zone || name.endsWith(`.${zone}`))
  )
    return 'failed'

  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout> | undefined
  inFlight++
  try {
    const [a, b] = await Promise.race([
      Promise.all(resolvers.map((r) => r.lookup(name, target, controller.signal).then(normalized))),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('DNS deadline')), timeout)
      }),
    ])
    if (!a || !b || JSON.stringify(a) !== JSON.stringify(b)) return 'unknown'
    const [value] = a.proofs
    if (
      !value ||
      a.proofs.length !== 1 ||
      a.txtAliases.length ||
      a.targetAliases.length ||
      a.cname.length !== 1 ||
      a.cname[0] !== target ||
      a.ipv4.some((ip) => isIP(ip) !== 4) ||
      a.ipv6.some((ip) => isIP(ip) !== 6) ||
      [...a.ipv4, ...a.ipv6].sort().join(',') !== ingress.map(address).sort().join(',')
    )
      return 'failed'
    const matches = (generation: string, digest: string) =>
      timingSafeEqual(
        Buffer.from(bookingDomainDigest(instance, organizationId, name, generation, value), 'hex'),
        Buffer.from(digest, 'hex'),
      )
    if (
      claim.staged_generation &&
      claim.staged_digest &&
      matches(claim.staged_generation, claim.staged_digest)
    )
      return 'promote'
    if (claim.challenge_digest && matches(claim.generation, claim.challenge_digest)) return 'verify'
    return 'failed'
  } catch {
    return 'unknown'
  } finally {
    clearTimeout(timer)
    controller.abort()
    inFlight--
  }
}
