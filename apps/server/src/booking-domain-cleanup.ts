// Offline maintenance only. The web and worker processes never mount Caddy's keys.
import { createPrivateKey, X509Certificate } from 'node:crypto'
import { lstat, open, readdir, readFile, realpath, unlink } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import '@hono/zod-openapi'
import { createDb, createPool, type Db } from '@hourmere/db'
import { advanceBookingDomain } from '@hourmere/db/booking-domains'
import { sql } from 'kysely'
import { bookingDomainName } from './booking-domain-name.ts'
import { loadConfig } from './config.ts'
import { customDomainReservedZones } from './custom-domain-policy.ts'
import { withDeletionTerminal } from './deletion-terminal.ts'

const issuer = 'acme-v02.api.letsencrypt.org-directory'

function refuse(): never {
  throw new Error('Unsafe booking certificate cleanup')
}

async function directories(parent: string) {
  const entries = await readdir(parent, { withFileTypes: true })
  return entries.map((entry) => (entry.isDirectory() ? entry.name : refuse()))
}

// CertMagic's FileStorage layout in Caddy 2.11. Check the entire leaf inventory
// for shared certificates, even those stored under some other name or issuer.
// Never open a neighboring private key or follow a storage symlink.
async function inventory(root: string, main: string) {
  const store = join(root, 'certificates')
  if ((await realpath(store)) !== resolve(store)) refuse()
  const sites = []
  for (const ca of await directories(store)) {
    const parent = join(store, ca)
    for (const name of await directories(parent)) {
      const dir = join(parent, name)
      const files = await readdir(dir)
      if (!files.length) continue
      for (const file of files) {
        const info = await lstat(join(dir, file))
        if (
          !info.isFile() ||
          info.nlink !== 1 ||
          !['key', 'json', 'crt'].some((ext) => file === `${name}.${ext}`)
        )
          refuse()
      }
      const cert = new X509Certificate(await readFile(join(dir, `${name}.crt`)))
      sites.push({ ca, name, dir, files, cert })
    }
  }
  // An empty or wrong mount cannot attest to an absent certificate.
  if (!sites.some((s) => s.name === main && s.cert.subjectAltName === `DNS:${main}`)) refuse()
  return sites
}

async function removal(sites: Awaited<ReturnType<typeof inventory>>, name: string) {
  const matches = sites.filter(
    (s) => s.name === name || s.cert.checkHost(name, { subject: 'never' }),
  )
  if (!matches.length) return
  const [site] = matches
  if (
    !site ||
    matches.length !== 1 ||
    site.name !== name ||
    site.ca !== issuer ||
    site.cert.subjectAltName !== `DNS:${name}`
  )
    refuse()
  const path = (ext: string) => join(site.dir, `${name}.${ext}`)
  const has = (ext: string) => site.files.includes(`${name}.${ext}`)
  if (has('json')) {
    const { sans } = JSON.parse(await readFile(path('json'), 'utf8'))
    if (!Array.isArray(sans) || sans.length !== 1 || sans[0] !== name) refuse()
  }
  if (has('key') && !site.cert.checkPrivateKey(createPrivateKey(await readFile(path('key')))))
    refuse()
  return async () => {
    // Keep the leaf as ownership evidence until last. An interrupted pass
    // can resume safely with just that certificate remaining.
    const dir = await open(site.dir, 'r')
    try {
      for (const ext of ['key', 'json', 'crt']) if (has(ext)) await unlink(path(ext))
      await dir.sync()
    } finally {
      await dir.close()
    }
  }
}

interface Maintenance {
  root: string
  main: string
  heldNames: readonly string[]
  reservedZones: readonly string[]
  dryRun: boolean
}

export async function reconcileBookingCertificates(db: Db, options: Maintenance) {
  const result = { inspected: 0, certificates: 0, receipts: 0, released: 0, refused: 0 }
  const claims = await db
    .selectFrom('booking_domains')
    .select(['id', 'generation', 'revision', 'organization_id as organizationId', 'name'])
    .where('state', 'in', ['suspended', 'retiring'])
    .execute()
  const sites = await inventory(options.root, options.main)
  for (const expected of claims) {
    try {
      const { name, organizationId, generation, id, revision } = expected
      if (bookingDomainName(name, [options.main, ...options.reservedZones]) !== name) refuse()
      const held = options.heldNames.includes(name)
      const remove = await removal(sites, name)
      const outcome = await db.transaction().execute(async (trx) => {
        // Use the normal lock order, but permit offline eviction even while
        // deletion is pending. A frozen claim cannot be released or receipted.
        if (organizationId) {
          await trx
            .selectFrom('auth.organization')
            .select('id')
            .where('id', '=', organizationId)
            .forUpdate()
            .executeTakeFirstOrThrow()
        }
        const frozen =
          organizationId &&
          (await trx
            .selectFrom('deletion_barriers')
            .select('generation')
            .where('scope', '=', 'organization')
            .where('subject_id', '=', organizationId)
            .executeTakeFirst())
        const claim = await trx
          .selectFrom('booking_domains')
          .select([
            'state',
            'cleanup_completed_at',
            sql<boolean>`tls_not_after > statement_timestamp() AND proof_expires_at > statement_timestamp()
              AND retired_at + interval '24 hours' > statement_timestamp()`.as('redirectWindow'),
            sql<boolean>`quarantine_until <= statement_timestamp()`.as('quarantinedLongEnough'),
          ])
          .where('id', '=', id)
          .where('generation', '=', generation)
          .where('revision', '=', revision)
          .where('name', '=', name)
          .where('organization_id', organizationId === null ? 'is' : '=', organizationId)
          .where('state', 'in', ['suspended', 'retiring'])
          .forUpdate()
          .executeTakeFirstOrThrow()
        if (claim.redirectWindow && !held) return
        if (remove && !options.dryRun) await remove()
        const retired = claim.state === 'retiring' && !frozen
        const receipt = retired && !claim.cleanup_completed_at
        const release = retired && !held && claim.quarantinedLongEnough
        if (!options.dryRun) {
          const cleaned = receipt
            ? await advanceBookingDomain(trx, expected, { type: 'cleanup' })
            : expected
          // Reconcile again even with a receipt. An order approved before
          // retirement might have landed after an earlier storage sweep.
          if (release)
            await advanceBookingDomain(
              trx,
              { ...expected, revision: cleaned.revision },
              { type: 'release' },
            )
        }
        return { receipt, release }
      })
      if (!outcome) continue
      result.inspected++
      if (remove) result.certificates++
      if (outcome.receipt) result.receipts++
      if (outcome.release) result.released++
    } catch {
      result.refused++
    }
  }
  return result
}

if (import.meta.main) {
  process.exitCode = await withDeletionTerminal(async (io) => {
    try {
      const command = process.argv[2]
      if (process.argv.length !== 3 || (command !== 'dry-run' && command !== 'offline')) return 1
      const config = loadConfig()
      const main = new URL(config.PUBLIC_URL)
      if (main.protocol !== 'https:') return 1
      if (
        command === 'offline' &&
        (await io.ask(
          'Type offline after stopping all proxies and writers / 停止所有代理和写入进程后输入 offline',
        )) !== 'offline'
      )
        return 1
      const db = createDb(createPool(config.DATABASE_URL))
      try {
        const result = await reconcileBookingCertificates(db, {
          root: '/data/caddy',
          main: main.hostname,
          heldNames: config.CUSTOM_DOMAINS_HELD_NAMES,
          reservedZones: customDomainReservedZones(config),
          dryRun: command === 'dry-run',
        })
        io.show(result)
        return result.refused ? 1 : 0
      } finally {
        await db.destroy()
      }
    } catch {
      return 1
    }
  })
  if (process.exitCode)
    console.error('Cleanup incomplete. Check the offline store. / 清理未完成，请检查离线存储。')
}
