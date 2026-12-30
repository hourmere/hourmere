import { randomUUID } from 'node:crypto'
import { createDb } from '@hourmere/db'
import { createTestDatabase } from '@hourmere/db/testing'
import { createTestUser } from '@hourmere/scheduling/testing'
import { expect, it } from 'vitest'
import { loadConfig } from './config.ts'
import { customDomainPolicy, resolveCustomDomainGrant } from './custom-domain-policy.ts'
import { entitlementDiscovery } from './entitlement-discovery.ts'

const base = { DATABASE_URL: 'postgres://localhost/unused', BETTER_AUTH_SECRET: 'x'.repeat(32) }
const enabled = {
  ...base,
  PUBLIC_URL: 'https://hourmere.app',
  CUSTOM_DOMAINS_ENABLED: 'true',
  CUSTOM_DOMAINS_TARGET: 'Domains.Hourmere.App',
}

it('requires explicit opt-in, an HTTPS origin and a distinct public ingress hostname', () => {
  for (const value of [undefined, '', 'false']) {
    const config = loadConfig({ ...base, CUSTOM_DOMAINS_ENABLED: value })
    expect(config.CUSTOM_DOMAINS_ENABLED).toBe(false)
    expect(customDomainPolicy(config, false)).toBeUndefined()
  }
  for (const invalid of [
    { CUSTOM_DOMAINS_ENABLED: 'on' },
    { CUSTOM_DOMAINS_HELD_NAMES: '*.customer.org' },
    { CUSTOM_DOMAINS_HELD_NAMES: 'customer.org' },
    { CUSTOM_DOMAINS_HELD_NAMES: 'meet.customer.org,' },
    { PUBLIC_URL: undefined },
    { PUBLIC_URL: 'http://localhost' },
    { PUBLIC_URL: 'https://user@hourmere.app' },
    { CUSTOM_DOMAINS_RESERVED_ZONES: 'admin.example.com,*.example.org' },
    ...[
      undefined,
      'HOURMERE.APP',
      '127.0.0.1',
      'domains.local',
      'domains.example.net',
      'edge.customer.in-addr.arpa',
      'co.uk',
      'domains.example.org.',
      'https://edge.example.org',
      'edge.example.org:443',
      'xn--caf-dma.org',
    ].map((CUSTOM_DOMAINS_TARGET) => ({ CUSTOM_DOMAINS_TARGET })),
  ])
    expect(() => loadConfig({ ...enabled, ...invalid })).toThrow(/CUSTOM_DOMAINS|PUBLIC_URL/)
  const config = loadConfig({
    ...enabled,
    MAIL_FROM: 'Hourmere <bookings@Mail.Example.org>',
    SMTP_URL: 'smtps://smtp.example.com',
    CALENDAR_REPLY_DOMAIN: 'reply.example.net',
    CUSTOM_DOMAINS_RESERVED_ZONES: 'Admin.Operator.com, ops.operator.org',
    CUSTOM_DOMAINS_HELD_NAMES: 'Meet.Customer.org, meet.customer.org',
  })
  expect(customDomainPolicy(config, false)).toMatchObject({
    target: 'domains.hourmere.app',
    heldNames: ['meet.customer.org'],
    reservedZones: expect.arrayContaining([
      'hourmere.app',
      'domains.hourmere.app',
      'admin.operator.com',
      'ops.operator.org',
      'mail.example.org',
      'smtp.example.com',
      'reply.example.net',
    ]),
  })
})

const url = process.env.DATABASE_URL
it.skipIf(!url)(
  'uses the discovery ceiling and refuses missing and deletion-pending owners',
  async () => {
    const test = await createTestDatabase(url as string)
    try {
      const db = createDb(test.pool)
      const {
        principal: { organization },
      } = await createTestUser(db)
      const { id } = organization
      const cloud = loadConfig({
        ...enabled,
        HOURMERE_DEPLOYMENT: 'cloud',
        SIGNUP: 'open',
        CLOUD_DEFAULT_PLAN: 'team',
        FOLLOW_UP_HOST_NOTES_ENABLED: 'false',
      })
      const self = loadConfig(enabled)
      const disabled = loadConfig(base)
      async function check(config: typeof cloud, expected: boolean) {
        const policy = customDomainPolicy(config, false)
        expect(await resolveCustomDomainGrant(db, policy, id)).toBe(expected)
        expect(await entitlementDiscovery(db, config, false)(organization)).toMatchObject({
          features: { 'domain.custom': expected },
        })
      }
      await check(cloud, false)
      await check(disabled, false)
      await check(self, true)
      await db
        .insertInto('organization_entitlements')
        .values({ organization_id: id, plan: 'pro' })
        .execute()
      await check(cloud, true)
      await db
        .updateTable('organization_entitlements')
        .set({ revision: 2, overrides: { 'domain.custom': false } })
        .where('organization_id', '=', id)
        .execute()
      await check(cloud, false)
      await check(self, true)
      const policy = customDomainPolicy(self, false)
      expect(await resolveCustomDomainGrant(db, policy, randomUUID())).toBe(false)
      await test.pool.query(
        `WITH request AS (
         INSERT INTO deletion_requests(generation,scope,subject_id,requested_by,requested_at,cancel_before,purge_before)
         VALUES ($1,'organization',$2,$3,now()-interval '700 hours',now()-interval '28 hours',now()+interval '20 hours')
         RETURNING scope,subject_id,generation
       ) INSERT INTO deletion_barriers SELECT * FROM request`,
        [randomUUID(), id, randomUUID()],
      )
      expect(await resolveCustomDomainGrant(db, policy, id.toUpperCase())).toBe(false)
    } finally {
      await test.drop()
    }
  },
)
