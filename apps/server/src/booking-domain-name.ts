import { isPublicHttpsUrl } from '@hourmere/outbound'
import { parse } from 'tldts'

export const txtPrefix = '_hourmere-booking.'
export const maxBookingDomainLength = 253 - txtPrefix.length
const options = { allowPrivateDomains: true }
const reserved = new Set(['example.com', 'example.net', 'example.org'])

/** Check ASCII before case folding or URL parsing can turn ambiguous input into a host. */
export function publicDnsName(input: string) {
  if (
    input.length > 253 ||
    !/^(?:(?!xn--)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(input)
  )
    return
  const name = input.toLowerCase()
  const { domain, subdomain, isIcann, isPrivate } = parse(name, options)
  if (
    !domain ||
    (!isIcann && !isPrivate) ||
    reserved.has(domain) ||
    name.endsWith('.arpa') ||
    !isPublicHttpsUrl(new URL(`https://${name}`))
  )
    return
  return { name, subdomain }
}

/** Customer claims must be below the registrable domain, including on private suffixes. */
export function bookingDomainName(input: string, zones: readonly string[]) {
  if (input.length > maxBookingDomainLength) return
  const parsed = publicDnsName(input)
  if (!parsed?.subdomain) return
  const { name } = parsed
  for (const zone of zones) {
    const root = parse(zone, options).domain ?? zone
    if (name === root || name.endsWith(`.${root}`)) return
  }
  return name
}
