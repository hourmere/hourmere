import { createHash, randomUUID } from 'node:crypto'
import { advanceBookingDomain } from '@hourmere/db/booking-domains'
import type { PoolClient } from 'pg'
import sharp from 'sharp'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { bookingFrames } from './custom-domain-frame.ts'
import { createDomainTest, publicUrl, secret, version } from './custom-domain-testing.ts'
import { PublicBookingResult } from './routes/public.ts'

const body = {
  start: '2027-03-02T09:00:00Z',
  invitee: { name: 'Booker', email: 'booker@example.test', timeZone: 'UTC' },
}
const slots = '/slots?start=2027-03-02T09:00:00Z&end=2027-03-02T10:00:00Z'

async function denied(response: Response, status = 404) {
  expect(response.status).toBe(status)
  expect(response.headers.get('x-hourmere-frame-invalid')).toBe('1')
  expect(response.headers.get('cache-control')).toBe('no-store')
  expect(response.headers.get('referrer-policy')).toBe('no-referrer')
  expect(response.headers.has('set-cookie')).toBe(false)
  expect(await response.text()).toBe('')
}

describe.skipIf(!process.env.DATABASE_URL)('custom booking service binding', () => {
  let test: Awaited<ReturnType<typeof createDomainTest>>
  beforeAll(async () => {
    test = await createDomainTest('cloud')
  })
  afterAll(async () => {
    await test?.fixture.drop()
  })

  async function setup(handle: string) {
    const { f, db, bind, context } = test
    const { organizationId, userId } = await f.host({ handle, timeZone: 'UTC' })
    await f.schedule(userId, { timeZone: 'UTC' })
    await db
      .insertInto('organization_entitlements')
      .values({ organization_id: organizationId, plan: 'pro' })
      .execute()
    const eventId = await f.eventType(organizationId, userId, { slug: 'intro', title: handle })
    const name = `meet.${handle}.org`
    const claim = await bind(organizationId, name)
    const path = `/${handle}/intro`
    const token = await context(name, path)
    const retire = () =>
      db
        .transaction()
        .execute((trx) => advanceBookingDomain(trx, version(claim), { type: 'retire' }))
    return {
      organizationId,
      userId,
      eventId,
      name,
      claim,
      path,
      token,
      retire,
      base: `/api/v1/public${path}`,
    }
  }

  it('isolates matching slugs and even identical logo hashes after a main cache fill', async () => {
    const { db, request, afterAdmissionOnce } = test
    const first = await setup('florence')
    const second = await setup('dorothy')
    const data = await sharp({ create: { width: 2, height: 2, channels: 4, background: 'white' } })
      .png()
      .toBuffer()
    const hash = createHash('sha256').update(data).digest('hex')
    async function logo({ organizationId, base, token }: Awaited<ReturnType<typeof setup>>) {
      await db
        .insertInto('organization_brand_logos')
        .values({ organization_id: organizationId, hash, data })
        .execute()
      await db
        .insertInto('organization_branding')
        .values({ organization_id: organizationId, brand_logo: hash })
        .execute()
      const main = (await (await request(base)).json()) as { branding: { logoUrl: string } }
      expect(await (await request(base, token)).json()).toEqual(main)
      return main.branding.logoUrl
    }
    const own = await logo(first)
    const other = await logo(second)
    expect(own).not.toEqual(other)
    expect(own.split('/').at(-1)).toBe(other.split('/').at(-1))
    const cached = await request(own)
    expect(cached.headers.get('cache-control')).toContain('immutable')
    expect(cached.headers.get('vary')).toContain('X-Hourmere-Booking-Context')
    const image = await request(own, first.token)
    expect(image.status).toBe(200)
    expect(image.headers.get('cache-control')).toBe('no-store')
    expect(await image.arrayBuffer()).toEqual(await cached.arrayBuffer())
    await denied(await request(other, first.token))
    // A logo removed between the event and image reads is optional. The binding
    // and other event reads must still work, without revealing what changed.
    await db
      .deleteFrom('organization_branding')
      .where('organization_id', '=', second.organizationId)
      .execute()
    const missing = await request(other, second.token)
    expect(missing.status).toBe(404)
    expect(missing.headers.has('x-hourmere-frame-invalid')).toBe(false)
    expect(missing.headers.get('cache-control')).toBe('no-store')
    expect(missing.headers.get('referrer-policy')).toBe('no-referrer')
    expect(await missing.text()).toBe('')
    expect((await request(second.base + slots, second.token)).status).toBe(200)
    await denied(await request(other, first.token))
    await denied(await request(second.base, first.token))
    await denied(await request(second.base + slots, first.token))
    await denied(await request(`${second.base}/bookings`, first.token, body))
    afterAdmissionOnce(first.retire)
    await denied(await request(own, first.token))
    expect((await request(own)).status).toBe(200)
  })

  it('pins the signed organization and hostname as well as claim, generation and event', async () => {
    const { name, path, claim, eventId, base } = await setup('katherine')
    const page = { ...version(claim), eventId, name, listed: true, paid: false }
    const frames = bookingFrames(secret, publicUrl)
    for (const change of [
      { name: 'meet.unrelated.org' },
      { organizationId: randomUUID() },
      { id: randomUUID() },
    ]) {
      const token = frames.issue({ ...page, ...change }, path, '')
      await denied(await test.request(base, token))
    }
    expect((await test.request(base, frames.issue(page, path, ''))).status).toBe(200)
  })

  it.each(['details', 'slots', 'booking'])(
    'refuses %s when a disconnected address is reused by another space',
    async (kind) => {
      const { db, f, request, afterAdmissionOnce } = test
      const { base, token, retire, userId, eventId } = await setup(`reuse-${kind}`)
      const replacement = await f.organization(`other-${kind}`)
      await f.member(userId, replacement, 'owner')
      afterAdmissionOnce(async () => {
        await retire()
        await db.updateTable('event_types').set({ slug: 'old' }).where('id', '=', eventId).execute()
        await f.eventType(replacement, userId, { slug: 'intro', title: 'New owner' })
      })
      const url = kind === 'slots' ? base + slots : kind === 'booking' ? `${base}/bookings` : base
      await denied(await request(url, token, kind === 'booking' ? body : undefined))
      expect(await (await request(base)).json()).toMatchObject({ title: 'New owner' })
      expect((await request(base + slots)).status).toBe(200)
      await denied(await request(base, token))
    },
  )

  it('refuses a replacement event under the same live claim during a slot read', async () => {
    const { db, f, request, afterAdmissionOnce } = test
    const { userId, organizationId, eventId, base, token } = await setup('mary')
    const available = await request(base + slots, token)
    expect(available.status).toBe(200)
    const result = await available.json()
    expect(result).toMatchObject({
      data: [{ start: expect.any(String) }, { start: expect.any(String) }],
    })
    expect(await (await request(base + slots)).json()).toEqual(result)
    afterAdmissionOnce(async () => {
      await db.updateTable('event_types').set({ slug: 'old' }).where('id', '=', eventId).execute()
      await f.eventType(organizationId, userId, { slug: 'intro', title: 'Replacement' })
    })
    await denied(await request(base + slots, token))
    expect(await (await request(base)).json()).toMatchObject({ title: 'Replacement' })
  })

  async function race(
    lock: (holder: PoolClient) => Promise<unknown>,
    submit: () => Promise<Response>,
    change: (holder: PoolClient) => Promise<unknown>,
  ) {
    const { fixture } = test
    const holder = await fixture.pool.connect()
    let pending: Promise<Response> | undefined
    try {
      await holder.query('BEGIN')
      await lock(holder)
      pending = submit()
      await vi.waitFor(
        async () => {
          const waiters = await holder.query(
            'SELECT FROM pg_locks WHERE NOT granted AND pg_backend_pid()=ANY(pg_blocking_pids(pid))',
          )
          expect(waiters.rowCount).toBeGreaterThan(0)
        },
        { interval: 10 },
      )
      await change(holder)
      await holder.query('COMMIT')
      await denied(await pending)
    } finally {
      await holder.query('ROLLBACK')
      holder.release()
      await pending
    }
  }

  it('rejects a frame that expires while queuing for waitlist admission', async () => {
    const { db, request } = test
    const { eventId, base, token } = await setup('queued')
    await db
      .updateTable('event_types')
      .set({ waitlist_enabled: true })
      .where('id', '=', eventId)
      .execute()
    const clock = vi.spyOn(Date, 'now')
    try {
      await race(
        (holder) => holder.query('SELECT pg_advisory_xact_lock(1752658796, 1633969261)'),
        () => request(`${base}/waitlist/resend`, token, { email: body.invitee.email }),
        async () => {
          clock.mockReturnValue(Date.now() + 16 * 60_000)
        },
      )
    } finally {
      clock.mockRestore()
    }
    expect(
      await db
        .selectFrom('waitlist_verification_requests')
        .select('id')
        .where('event_type_id', '=', eventId)
        .execute(),
    ).toEqual([])
  })

  it('rechecks the grant after a competing downgrade wins the booking organization lock', async () => {
    const { request, db } = test
    const { organizationId, eventId, base, token } = await setup('race')
    // No key, so only the write transaction can block on the organization lock.
    await race(
      (holder) =>
        holder.query('SELECT id FROM auth.organization WHERE id=$1 FOR UPDATE', [organizationId]),
      () => request(`${base}/bookings`, token, body),
      (holder) =>
        holder.query(
          "UPDATE organization_entitlements SET plan='free',revision=revision+1 WHERE organization_id=$1",
          [organizationId],
        ),
    )
    expect(
      await db.selectFrom('bookings').select('id').where('event_type_id', '=', eventId).execute(),
    ).toEqual([])
    expect((await request(`${base}/bookings`, undefined, body)).status).toBe(201)
  })

  it('denies an exact replay retired after HTTP admission while preserving main retries', async () => {
    const { request, afterAdmissionOnce } = test
    const { base, token, retire } = await setup('retry')
    const headers = { 'idempotency-key': randomUUID() }
    const book = (context?: string) => request(`${base}/bookings`, context, body, headers)
    const created = await book(token)
    expect(created.status).toBe(201)
    const { booking, manageToken } = PublicBookingResult.parse(await created.json())
    expect(manageToken).toBeTruthy()
    const replay = await book(token)
    expect(replay.status).toBe(200)
    expect(await replay.json()).toMatchObject({ booking: { id: booking.id }, manageToken: null })
    afterAdmissionOnce(retire)
    await denied(await book(token))
    const main = await book()
    expect(main.status).toBe(200)
    expect(await main.json()).toMatchObject({ booking: { id: booking.id }, manageToken: null })
  })

  it('withholds required question details from an unkeyed stale write', async () => {
    const { base, token, eventId, retire } = await setup('questions')
    await test.db
      .updateTable('event_types')
      .set({
        questions: JSON.stringify([
          { id: 'topic', label: 'Topic', type: 'short_text', required: true },
        ]),
      })
      .where('id', '=', eventId)
      .execute()
    test.afterAdmissionOnce(retire)
    await denied(await test.request(`${base}/bookings`, token, body))
    expect((await test.request(`${base}/bookings`, undefined, body)).status).toBe(400)
  })

  it('keeps unknown policy neutral after HTTP admission', async () => {
    const { base, token, organizationId } = await setup('policy')
    test.afterAdmissionOnce(() =>
      test.fixture.pool.query(
        'UPDATE organization_entitlements SET overrides=$1, revision=revision+1 WHERE organization_id=$2',
        [{ 'embed.origins': ['https://NOT-CANONICAL.example'] }, organizationId],
      ),
    )
    await denied(await test.request(base, token), 503)
  })
})
