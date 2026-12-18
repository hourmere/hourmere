import { type Selectable, sql, type Transaction } from 'kysely'
import type { BookingDomains, DB } from './tables.ts'

type Trx = Transaction<DB>
type Claim = Selectable<BookingDomains>
type Challenge = { generation: string; challengeDigest: string }
type Version = { id: string; revision: number; generation: string }
type Expected = Version & { organizationId: string }
type Action =
  | { type: 'verify' | 'promote' | 'unknown' | 'failed' | 'suspend' | 'retire' }
  | { type: 'activate'; notAfter: Date }
  | { type: 'release'; cleanupComplete?: true }

export class BookingDomainConflict extends Error {
  constructor() {
    super('booking_domain_conflict')
  }
}

function requireClaim(row: Claim | undefined) {
  if (!row) throw new BookingDomainConflict()
  return row
}

// Never expose the competing organization or the conflicting index value.
// Let the caller roll back the whole transaction, including any audit writes.
function conflict(error: unknown): never {
  if (
    error instanceof Error &&
    'code' in error &&
    error.code === '23505' &&
    'constraint' in error &&
    (error.constraint === 'booking_domains_live_organization' ||
      error.constraint === 'booking_domains_held_name')
  )
    throw new BookingDomainConflict()
  throw error
}

async function lockOrganization(trx: Trx, organizationId: string) {
  const org = await trx
    .selectFrom('auth.organization')
    .select('id')
    .where('id', '=', organizationId)
    .forUpdate()
    .executeTakeFirst()
  if (!org) throw new BookingDomainConflict()
  // A fresh statement snapshot after waiting for the deletion transaction.
  const frozen = await trx
    .selectFrom('deletion_barriers')
    .select('generation')
    .where('scope', '=', 'organization')
    .where('subject_id', '=', org.id)
    .executeTakeFirst()
  if (frozen) throw new BookingDomainConflict()
}

async function lockClaim(trx: Trx, expected: Expected) {
  await lockOrganization(trx, expected.organizationId)
  return requireClaim(
    await trx
      .selectFrom('booking_domains')
      .selectAll()
      .where('organization_id', '=', expected.organizationId)
      .where('id', '=', expected.id)
      .where('generation', '=', expected.generation)
      .where('revision', '=', expected.revision)
      .forUpdate()
      .executeTakeFirst(),
  )
}

// Use a single database instant per write, after both locks. Never use the
// transaction's start time for decisions about a challenge or a lease.
const now = sql<Date>`statement_timestamp()`
const challengeExpiry = sql<Date>`${now} + interval '48 hours'`
const clearStaged = { staged_generation: null, staged_digest: null, staged_expires_at: null }

/** The caller owns grant checks under the organization lock, canonical name
 * admission and generation-bound SHA-256 computation. No plaintext TXT enters storage. */
export async function createBookingDomain(
  trx: Trx,
  input: Challenge & { organizationId: string; name: string },
) {
  await lockOrganization(trx, input.organizationId)
  return trx
    .insertInto('booking_domains')
    .values({
      organization_id: input.organizationId,
      name: input.name,
      generation: input.generation,
      challenge_digest: input.challengeDigest,
      challenge_expires_at: challengeExpiry,
      next_check_at: now,
    })
    .returningAll()
    .executeTakeFirstOrThrow()
    .catch(conflict)
}

/** Replacing a pending challenge invalidates it immediately. A held name
 * retains the original generation and cap until a fresh proof is promoted. */
export async function rotateBookingDomain(trx: Trx, expected: Expected, next: Challenge) {
  const claim = await lockClaim(trx, expected)
  if (
    claim.state === 'retiring' ||
    next.generation === claim.generation ||
    next.generation === claim.staged_generation ||
    next.challengeDigest === claim.challenge_digest ||
    next.challengeDigest === claim.staged_digest
  )
    throw new BookingDomainConflict()
  const challenge =
    claim.state === 'pending'
      ? {
          generation: next.generation,
          challenge_digest: next.challengeDigest,
          challenge_expires_at: challengeExpiry,
          last_checked_at: null,
          last_check_outcome: null,
        }
      : {
          staged_generation: next.generation,
          staged_digest: next.challengeDigest,
          staged_expires_at: challengeExpiry,
        }
  return trx
    .updateTable('booking_domains')
    .where('id', '=', claim.id)
    .set({ ...challenge, revision: claim.revision + 1, next_check_at: now })
    .returningAll()
    .executeTakeFirstOrThrow()
}

/** Record the result of work performed outside this transaction. Only the
 * positive two-view result may verify or promote. Release deletes the row and
 * returns its previous contents for the caller's transactional audit. */
export async function advanceBookingDomain(
  trx: Trx,
  expected: Expected | (Version & { organizationId: null }),
  action: Action,
) {
  // Only exact, completed cleanup can touch a detached hold. There is no
  // remaining tenant root to lock. DELETE checks the version under its row lock.
  if (expected.organizationId === null) {
    if (action.type !== 'release' || !action.cleanupComplete) throw new BookingDomainConflict()
    return requireClaim(
      await trx
        .deleteFrom('booking_domains')
        .where('organization_id', 'is', null)
        .where('state', '=', 'retiring')
        .where('id', '=', expected.id)
        .where('generation', '=', expected.generation)
        .where('revision', '=', expected.revision)
        .where('quarantine_until', '<=', now)
        .returningAll()
        .executeTakeFirst(),
    )
  }
  const claim = await lockClaim(trx, expected)
  const { id, state } = claim
  if (action.type === 'release') {
    const remove = trx.deleteFrom('booking_domains').where('id', '=', id)
    if (state === 'pending') return remove.returningAll().executeTakeFirstOrThrow()
    if (state !== 'retiring' || !action.cleanupComplete) throw new BookingDomainConflict()
    return requireClaim(
      await remove.where('quarantine_until', '<=', now).returningAll().executeTakeFirst(),
    )
  }
  let update = trx
    .updateTable('booking_domains')
    .where('id', '=', id)
    .set({ revision: claim.revision + 1 })
  const serving = state === 'active' || state === 'verified'
  const check = { last_checked_at: now, last_check_outcome: action.type }
  switch (action.type) {
    case 'verify':
    case 'promote': {
      const promote = action.type === 'promote'
      if (promote) {
        if (!claim.staged_generation || !claim.staged_digest) throw new BookingDomainConflict()
        update = update.where('staged_expires_at', '>', now).set({
          ...clearStaged,
          generation: claim.staged_generation,
          challenge_digest: claim.staged_digest,
          suspended_at: null,
        })
      } else if (state === 'pending') {
        update = update.where('challenge_expires_at', '>', now).set({ challenge_expires_at: null })
      } else if (!serving) throw new BookingDomainConflict()
      if (serving) update = update.where('proof_expires_at', '>', now)
      if (state === 'active') update = update.where('tls_not_after', '>', now)
      const renew = serving && !promote
      const cap = renew
        ? sql<Date>`generation_expires_at`
        : sql<Date>`${now} + interval '8760 hours'`
      update = update.set({
        state: state === 'active' ? 'active' : 'verified',
        last_checked_at: now,
        last_check_outcome: 'positive',
        generation_expires_at: cap,
        proof_expires_at: sql<Date>`least(${cap}, ${now} + interval '24 hours')`,
        next_check_at:
          state === 'active'
            ? sql<Date>`least(${now} + interval '6 hours', ${cap}, tls_not_after)`
            : now,
      })
      break
    }
    case 'activate':
      if (
        !serving ||
        claim.last_check_outcome !== 'positive' ||
        !Number.isFinite(action.notAfter.getTime())
      )
        throw new BookingDomainConflict()
      if (state === 'active') update = update.where('tls_not_after', '>', now)
      update = update
        .where('proof_expires_at', '>', now)
        .where(sql<boolean>`${action.notAfter}::timestamptz > ${now}`)
        .set({
          state: 'active',
          tls_checked_at: now,
          tls_not_after: action.notAfter,
          next_check_at: sql<Date>`least(last_checked_at + interval '6 hours', proof_expires_at, ${action.notAfter}::timestamptz)`,
        })
      break
    case 'unknown':
    case 'failed':
    case 'suspend':
      if (action.type !== 'suspend') update = update.set(check)
      if (
        ((state === 'pending' || (state === 'suspended' && claim.staged_generation)) &&
          action.type !== 'suspend') ||
        (serving && action.type === 'unknown')
      ) {
        update = update.set({
          next_check_at: sql<Date>`least(${now} + interval '5 minutes',
          challenge_expires_at, staged_expires_at, proof_expires_at, tls_not_after)`,
        })
      } else if (serving) {
        update = update.set({
          ...clearStaged,
          state: 'suspended',
          suspended_at: now,
          challenge_digest: null,
          proof_expires_at: null,
          generation_expires_at: null,
          tls_checked_at: null,
          tls_not_after: null,
          next_check_at: sql<Date>`${now} + interval '168 hours'`,
        })
      } else throw new BookingDomainConflict()
      break
    case 'retire':
      if (!serving && state !== 'suspended') throw new BookingDomainConflict()
      update = update.set({
        ...clearStaged,
        state: 'retiring',
        suspended_at: null,
        retired_at: now,
        next_check_at: now,
        quarantine_until: sql<Date>`${now} + interval '168 hours'`,
      })
      break
  }
  return requireClaim(await update.returningAll().executeTakeFirst().catch(conflict))
}
