import { execFileSync } from 'node:child_process'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createDb, type Db } from '@hourmere/db'
import {
  acquireBookingDomainIssuance,
  advanceBookingDomain,
  createBookingDomain,
} from '@hourmere/db/booking-domains'
import { createTestDatabase, type TestDatabase } from '@hourmere/db/testing'
import { sql } from 'kysely'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { reconcileBookingCertificates } from './booking-domain-cleanup.ts'

const main = 'hourmere.app'
const customer = 'meet.customer.org'
const neighbor = 'other.customer.org'
const issuer = 'acme-v02.api.letsencrypt.org-directory'
const admin = process.env.DATABASE_URL

describe.skipIf(!admin)('offline Caddy 2.11 booking certificate maintenance', () => {
  let fixture: TestDatabase
  let db: Db
  let root: string

  const directory = (name: string) => join(root, 'certificates', issuer, name)
  async function certificate(name: string, sans = [name]) {
    const dir = directory(name)
    await mkdir(dir, { recursive: true })
    execFileSync(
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
        join(dir, `${name}.key`),
        '-out',
        join(dir, `${name}.crt`),
        '-days',
        '7',
        '-subj',
        `/CN=${name}`,
        '-addext',
        `subjectAltName=${sans.map((s) => `DNS:${s}`).join(',')}`,
      ],
      { stdio: 'ignore' },
    )
    await writeFile(join(dir, `${name}.json`), JSON.stringify({ sans }))
  }
  const files = (name: string) => readdir(directory(name))
  async function contents(name: string) {
    const hash = createHash('sha256')
    for (const file of (await files(name)).sort())
      hash.update(await readFile(join(directory(name), file)))
    return hash.digest('hex')
  }
  const reconcile = (heldNames: string[] = [], dryRun = false) =>
    reconcileBookingCertificates(db, { root, main, heldNames, reservedZones: [], dryRun })
  const read = () =>
    db.selectFrom('booking_domains').selectAll().where('name', '=', customer).executeTakeFirst()
  async function verify() {
    const organizationId = randomUUID()
    await fixture.pool.query(
      'INSERT INTO auth.organization(id,name,slug,"createdAt") VALUES ($1,\'Studio\',$2,now())',
      [organizationId, `studio-${organizationId}`],
    )
    return db.transaction().execute(async (trx) => {
      const claim = await createBookingDomain(trx, {
        organizationId,
        name: customer,
        generation: randomUUID(),
        challengeDigest: randomBytes(32).toString('hex'),
      })
      return {
        ...(await advanceBookingDomain(trx, { ...claim, organizationId }, { type: 'verify' })),
        organizationId,
      }
    })
  }

  beforeAll(async () => {
    fixture = await createTestDatabase(admin as string)
    db = createDb(fixture.pool)
  })
  afterAll(async () => {
    await fixture?.drop()
  })
  beforeEach(async () => {
    await sql`TRUNCATE booking_domains`.execute(db)
    root = await realpath(await mkdtemp(join(tmpdir(), 'hourmere-offline-')))
    await certificate(main)
    await certificate(customer)
  })
  afterEach(async () => {
    await rm(root, { recursive: true, force: true })
  })

  it('drains only the purged name, reconciles late material and releases after quarantine and operator hold', async () => {
    const claim = await verify()
    await certificate(neighbor)
    const before = [await contents(main), await contents(neighbor)]
    await mkdir(join(root, 'acme'))
    const account = join(root, 'acme', 'account')
    await writeFile(account, 'untouched')
    await db.deleteFrom('auth.organization').where('id', '=', claim.organizationId).execute()
    expect(await read()).toMatchObject({
      organization_id: null,
      cleanup_completed_at: null,
      generation: claim.generation,
    })
    expect(await reconcile([], true)).toMatchObject({
      certificates: 1,
      receipts: 1,
      released: 0,
      refused: 0,
    })
    expect(await files(customer)).toHaveLength(3)
    expect((await read())?.cleanup_completed_at).toBeNull()
    expect(await reconcile()).toMatchObject({
      certificates: 1,
      receipts: 1,
      released: 0,
      refused: 0,
    })
    expect(await files(customer)).toEqual([])
    expect((await read())?.cleanup_completed_at).toBeInstanceOf(Date)
    // Age just this fixture without weakening either cleanup or release checks.
    await db.transaction().execute(async (trx) => {
      await sql`ALTER TABLE booking_domains DISABLE TRIGGER booking_domains_guard`.execute(trx)
      await sql`UPDATE booking_domains SET retired_at=now()-interval '168 hours', quarantine_until=now()
        WHERE id=${claim.id}`.execute(trx)
      await sql`ALTER TABLE booking_domains ENABLE TRIGGER booking_domains_guard`.execute(trx)
    })
    expect(await reconcile([customer])).toMatchObject({ released: 0, refused: 0 })
    expect(await read()).toBeDefined()
    await certificate(customer)
    expect(await reconcile()).toMatchObject({
      certificates: 1,
      receipts: 0,
      released: 1,
      refused: 0,
    })
    expect(await read()).toBeUndefined()
    expect(await files(customer)).toEqual([])
    expect([await contents(main), await contents(neighbor)]).toEqual(before)
    expect(await readFile(account, 'utf8')).toEqual('untouched')
    const successor = await verify()
    expect(successor.generation).not.toBe(claim.generation)
    await certificate(customer)
    expect(await reconcile()).toMatchObject({ certificates: 0, released: 0 })
    expect(await files(customer)).toHaveLength(3)
  })

  it('preserves a live redirect window and evicts immediately for an operator hold', async () => {
    const claim = await verify()
    await db.transaction().execute(async (trx) => {
      const lease = await acquireBookingDomainIssuance(trx, claim, {
        secret: randomUUID(),
        account: 'test',
        registrableDomain: 'customer.org',
      })
      if (!lease) throw new Error('Missing issuance window')
      const active = await advanceBookingDomain(trx, claim, {
        type: 'activate',
        token: lease.token,
        notAfter: new Date(Date.now() + 86400000),
      })
      await advanceBookingDomain(
        trx,
        { ...active, organizationId: claim.organizationId },
        { type: 'retire' },
      )
    })
    expect(await reconcile()).toMatchObject({ certificates: 0, receipts: 0, refused: 0 })
    expect(await files(customer)).toHaveLength(3)
    expect(await reconcile([customer])).toMatchObject({
      certificates: 1,
      receipts: 1,
      released: 0,
      refused: 0,
    })
    expect(await files(customer)).toEqual([])
  })

  it('evicts a frozen organization’s material without releasing the claim before purge', async () => {
    const claim = await verify()
    await fixture.pool.query(
      `WITH request AS (
        INSERT INTO deletion_requests(generation,scope,subject_id,requested_by,requested_at,cancel_before,purge_before)
        VALUES ($1,'organization',$2,$3,now(),now()+interval '672 hours',now()+interval '720 hours')
        RETURNING scope,subject_id,generation
      ) INSERT INTO deletion_barriers SELECT * FROM request`,
      [randomUUID(), claim.organizationId, randomUUID()],
    )
    expect(await reconcile()).toMatchObject({
      certificates: 1,
      receipts: 0,
      released: 0,
      refused: 0,
    })
    expect(await files(customer)).toHaveLength(0)
    expect(await read()).toMatchObject({
      state: 'suspended',
      generation: claim.generation,
      cleanup_completed_at: null,
    })
  })

  it('refuses shared certificates and symlinks without writing cleanup evidence', async () => {
    const claim = await verify()
    await db.transaction().execute((trx) => advanceBookingDomain(trx, claim, { type: 'retire' }))
    await certificate(customer, [customer, neighbor])
    const before = await contents(customer)
    expect(await reconcile()).toMatchObject({ certificates: 0, receipts: 0, refused: 1 })
    expect(await contents(customer)).toEqual(before)
    await certificate(customer)
    await certificate(neighbor, [neighbor, customer])
    expect(await reconcile()).toMatchObject({ certificates: 0, receipts: 0, refused: 1 })
    await symlink(directory(main), directory('unexpected.customer.org'))
    await expect(reconcile()).rejects.toThrow('Unsafe booking certificate cleanup')
    expect((await read())?.cleanup_completed_at).toBeNull()
    expect(await files(customer)).toHaveLength(3)
  })
})
