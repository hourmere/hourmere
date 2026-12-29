import { createHash, randomBytes, randomUUID } from 'node:crypto'
import type { Route } from '@playwright/test'
import sharp from 'sharp'
import {
  acquireBookingDomainIssuance,
  advanceBookingDomain,
  createBookingDomain,
} from '../../packages/db/src/booking-domains.ts'
import type { Db } from '../../packages/db/src/index.ts'

const name = 'meet.customer.org'

export async function seedBookingDomain(db: Db, organizationId: string) {
  const pending = await db.transaction().execute((trx) =>
    createBookingDomain(trx, {
      organizationId,
      name,
      generation: randomUUID(),
      challengeDigest: randomBytes(32).toString('hex'),
    }),
  )
  const version = ({ id, revision, generation }: typeof pending) => ({
    id,
    revision,
    generation,
    organizationId,
  })
  const verified = await db
    .transaction()
    .execute((trx) => advanceBookingDomain(trx, version(pending), { type: 'verify' }))
  const lease = await db.transaction().execute((trx) =>
    acquireBookingDomainIssuance(trx, version(verified), {
      secret: randomBytes(32).toString('hex'),
      account: 'fixture',
      registrableDomain: 'customer.org',
    }),
  )
  if (!lease) throw new Error('Missing fixture issuance lease')
  await db.transaction().execute((trx) =>
    advanceBookingDomain(trx, version(verified), {
      type: 'activate',
      token: lease.token,
      notAfter: new Date(Date.now() + 86_400_000),
    }),
  )
  const data = await sharp({
    create: { width: 96, height: 32, channels: 4, background: '#006B54' },
  })
    .png()
    .toBuffer()
  const hash = createHash('sha256').update(data).digest('hex')
  await db
    .insertInto('organization_brand_logos')
    .values({ organization_id: organizationId, hash, data })
    .execute()
  await db
    .insertInto('organization_branding')
    .values({ organization_id: organizationId, brand_logo: hash, brand_primary_color: '#006B54' })
    .execute()
}

// The browser sees distinct HTTPS sites. No DNS or TLS service is involved. The
// production ingress rejects localhost claims, so translate only the synthetic
// claim authority at the edge and its exact frame-ancestors source on return.
export function bookingEdge(upstream: string) {
  const main = upstream.replace('http:', 'https:')
  const shell = main.replace('127.0.0.1', 'localhost')
  const denied = main.replace('127.0.0.1', 'denied.localhost')
  return {
    main,
    shell,
    denied,
    async serve(route: Route, url: URL) {
      if (![main, shell, denied].includes(url.origin)) return false
      const response = await route.fetch({
        url: upstream + url.pathname + url.search,
        maxRedirects: 0,
        headers: {
          ...route.request().headers(),
          host: url.origin === main ? url.host : name,
          'x-forwarded-proto': 'https',
        },
      })
      const headers = response.headers()
      if (url.pathname.startsWith('/booking/frame/') && response.status() === 200) {
        const csp = headers['content-security-policy'] ?? ''
        const ancestor = `frame-ancestors https://${name}`
        if (!csp.split(';').some((directive) => directive.trim() === ancestor))
          throw new Error('Expected only the active claim as frame ancestor')
        headers['content-security-policy'] = csp.replace(ancestor, `frame-ancestors ${shell}`)
      }
      await route.fulfill({ response, headers })
      return true
    },
  }
}
