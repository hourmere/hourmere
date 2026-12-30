import '@hono/zod-openapi'
import { randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, rmdir, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { countDeletionData } from '@hourmere/db'
import {
  acquireBookingDomainIssuance,
  advanceBookingDomain,
  BookingDomainConflict,
  createBookingDomain,
} from '@hourmere/db/booking-domains'
import { createTestTeam, createTestUser } from '@hourmere/scheduling/testing'
import { sql } from 'kysely'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { prepareAccountLockout } from './account-deletion.ts'
import { bookingTlsSettings, createTlsAdmission } from './booking-domain-tls-policy.ts'
import { loadConfig } from './config.ts'
import { createDomainTest, publicUrl, secret, version } from './custom-domain-testing.ts'
import { claimPurge, drainPurge } from './deletion-purge.ts'
import { prepareTeamLockout } from './team-deletion.ts'

describe.skipIf(!process.env.DATABASE_URL)('booking domain deletion barriers', () => {
  let test: Awaited<ReturnType<typeof createDomainTest>>
  beforeAll(async () => {
    test = await createDomainTest()
  })
  afterAll(async () => {
    await test?.fixture.drop()
  })

  it.each(['account', 'organization'] as const)(
    'freezes %s names and renewals, restores no approvals and detaches only cleanup records',
    async (scope) => {
      const { db, bind, fixture } = test
      const config = loadConfig({
        DATABASE_URL: fixture.url,
        PUBLIC_URL: publicUrl,
        BETTER_AUTH_SECRET: secret,
        CUSTOM_DOMAINS_ENABLED: 'true',
        CUSTOM_DOMAINS_TARGET: 'domains.hourmere.app',
      })
      const tls = bookingTlsSettings(config, {
        CUSTOM_DOMAINS_ASK_ADDRESS: '127.0.0.1',
        CUSTOM_DOMAINS_PROXY_IP: '127.0.0.1',
      })
      if (!tls) throw new Error('Expected TLS settings')
      const { ask } = createTlsAdmission(db, tls)
      const user = await createTestUser(db)
      const team = scope === 'organization'
      const org = team
        ? (await createTestTeam(db, [{ user, role: 'owner' }])).as(user).organization
        : user.principal.organization
      const other = await bind(
        (await createTestUser(db)).principal.organization.id,
        `other-${scope}.studio.org`,
      )
      const lockout = {
        db,
        secret,
        queue: { enqueue: async () => randomUUID() },
        notify: async () => {},
      }
      const prepare = (action: 'initiate' | 'cancel', target = org.slug) => {
        const input = { action, userId: user.id, mailbox: user.email, target }
        return team
          ? prepareTeamLockout(lockout, input, org.id)
          : prepareAccountLockout(lockout, input)
      }
      const read = (id: string) =>
        db.selectFrom('booking_domains').selectAll().where('id', '=', id).executeTakeFirst()
      const target = {
        scope,
        organizationId: org.id,
        userId: team ? null : user.id,
        email: team ? null : user.email,
        generation: randomUUID(),
      }
      const count = () => db.transaction().execute((trx) => countDeletionData(trx, target))
      const before = await prepare('initiate')
      const baseline = await count()
      const old = await bind(org.id, `old-${scope}.studio.org`)
      expect(await count()).toBe(baseline + 1)
      await expect(before.confirm('verified-lockout', org.slug)).rejects.toMatchObject({
        code: 'deletion_lockout_denied',
      })
      const retired = await db
        .transaction()
        .execute((trx) => advanceBookingDomain(trx, version(old), { type: 'retire' }))
      const pending = await db.transaction().execute((trx) =>
        createBookingDomain(trx, {
          name: `pending-${scope}.studio.org`,
          organizationId: org.id,
          generation: randomUUID(),
          challengeDigest: randomBytes(32).toString('hex'),
        }),
      )
      const first = await (await prepare('initiate')).confirm('verified-lockout', org.slug)
      expect(await read(pending.id)).toBeUndefined()
      expect(await read(retired.id)).toMatchObject({
        state: 'retiring',
        tls_not_after: null,
        proof_expires_at: null,
      })
      await (await prepare('cancel', first.receipt)).confirm('verified-lockout', first.receipt)
      expect(await read(retired.id)).toMatchObject({
        challenge_digest: null,
        proof_expires_at: null,
      })
      const active = await bind(org.id, `active-${scope}.studio.org`)
      const approval = await prepare('initiate')
      if (team) expect(approval.summary).toMatchObject({ integrations: 1 })
      // Reverification changes the revision, not the resources in the preview.
      const fresh = await db
        .transaction()
        .execute((trx) => advanceBookingDomain(trx, version(active), { type: 'verify' }))
      const lease = await db.transaction().execute((trx) =>
        acquireBookingDomainIssuance(trx, version(fresh), {
          secret,
          account: 'test',
          registrableDomain: 'studio.org',
        }),
      )
      if (!lease) throw new Error('Expected renewal')
      expect(await ask(active.name)).toBe(204)
      const second = await approval.confirm('verified-lockout', org.slug)
      expect(await ask(active.name)).toBe(403)
      expect(await read(active.id)).toMatchObject({
        state: 'suspended',
        challenge_digest: null,
        proof_expires_at: null,
        tls_not_after: null,
      })
      expect(
        await db
          .selectFrom('booking_domain_issuance')
          .select('token')
          .where('claim_id', '=', active.id)
          .execute(),
      ).toEqual([])
      await (await prepare('cancel', second.receipt)).confirm('verified-lockout', second.receipt)
      expect(await ask(active.name)).toBe(403)
      await expect(
        db.transaction().execute((trx) =>
          advanceBookingDomain(trx, version(fresh), {
            type: 'activate',
            token: lease.token,
            notAfter: new Date(Date.now() + 86400000),
          }),
        ),
      ).rejects.toBeInstanceOf(BookingDomainConflict)

      const final = await (await prepare('initiate')).confirm('verified-lockout', org.slug)
      const {
        rows: [request],
      } = await sql<{
        generation: string
      }>`UPDATE deletion_requests SET requested_at=t,cancel_before=t+interval '672 hours',purge_before=t+interval '720 hours'
        FROM (SELECT date_trunc('milliseconds',clock_timestamp())-interval '673 hours' AS t) a WHERE receipt=${final.receipt} RETURNING generation`.execute(
        db,
      )
      if (!request) throw new Error('Missing deletion request')
      const directory = await mkdtemp(join(tmpdir(), 'hourmere-domain-exclusions-'))
      const purge = { db, secret, publicUrl, directory, enabled: true }
      try {
        const claim = await claimPurge(purge, request.generation)
        if (!claim) throw new Error('Expected purge lease')
        expect(await drainPurge(purge, claim)).toBe('complete')
      } finally {
        await unlink(join(directory, `${final.receipt}.excluded`)).catch((error) => {
          if (error.code !== 'ENOENT') throw error
        })
        await rmdir(directory)
      }
      for (const item of [retired, active]) {
        expect(await read(item.id)).toMatchObject({
          name: item.name,
          generation: item.generation,
          state: 'retiring',
          organization_id: null,
          challenge_digest: null,
          proof_expires_at: null,
          last_check_outcome: null,
          tls_not_after: null,
          quarantine_until: item.quarantine_until ?? expect.any(Date),
          cleanup_completed_at: null,
        })
        expect(await ask(item.name)).toBe(403)
      }
      expect(await read(other.id)).toEqual(other)
      expect(await ask(other.name)).toBe(204)
    },
  )
})
