import { type Selectable, sql, type Transaction } from 'kysely'
import { consumeBookingDomainQuota } from './booking-domain-quotas.ts'
import type { BookingDomainIssuance, BookingDomains, DB } from './tables.ts'

export {
  consumeBookingDomainQuota,
  purgeExpiredBookingDomainQuotas,
} from './booking-domain-quotas.ts'

type Trx = Transaction<DB>
type Claim = Selectable<BookingDomains>
type Challenge = { generation: string; challengeDigest: string }
type Version = { id: string; revision: number; generation: string }
type Expected = Version & { organizationId: string }
type Action =
  | { type: 'verify' | 'promote' | 'unknown' | 'failed'; delaySeconds?: number }
  | { type: 'suspend' | 'retire' | 'expire_stage' }
  | { type: 'activate'; notAfter: Date; token: string }
  | { type: 'cleanup' | 'release' }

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

export async function lockBookingDomain(
  trx: Trx,
  expected: Version & { organizationId: string | null },
) {
  if (expected.organizationId !== null) await lockOrganization(trx, expected.organizationId)
  return requireClaim(
    await trx
      .selectFrom('booking_domains')
      .selectAll()
      .where(
        'organization_id',
        expected.organizationId === null ? 'is' : '=',
        expected.organizationId,
      )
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
  const claim = await lockBookingDomain(trx, expected)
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
  if (expected.organizationId === null && action.type !== 'cleanup' && action.type !== 'release')
    throw new BookingDomainConflict()
  const claim = await lockBookingDomain(trx, expected)
  const { id, state } = claim
  if (action.type === 'release') {
    const remove = trx.deleteFrom('booking_domains').where('id', '=', id)
    if (state === 'pending') return remove.returningAll().executeTakeFirstOrThrow()
    if (state !== 'retiring' || !claim.cleanup_completed_at) throw new BookingDomainConflict()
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
  const delay = 'delaySeconds' in action ? action.delaySeconds : undefined
  if (delay !== undefined && (!Number.isInteger(delay) || delay < 1 || delay > 24_000))
    throw new BookingDomainConflict()
  switch (action.type) {
    case 'expire_stage':
      update = update.where('staged_expires_at', '<=', now).set({
        ...clearStaged,
        next_check_at: serving ? now : sql<Date>`suspended_at + interval '168 hours'`,
      })
      break
    case 'cleanup':
      if (state !== 'retiring' || claim.cleanup_completed_at) throw new BookingDomainConflict()
      update = update.set({
        cleanup_completed_at: now,
        next_check_at: sql<Date>`quarantine_until`,
        challenge_digest: null,
        proof_expires_at: null,
        generation_expires_at: null,
        tls_checked_at: null,
        tls_not_after: null,
      })
      break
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
          delay !== undefined
            ? sql<Date>`least(${now} + ${delay} * interval '1 second', ${cap}, tls_not_after,
                ${promote ? sql`null` : sql`staged_expires_at`},
                case when ${cap} - interval '720 hours' > ${now} then ${cap} - interval '720 hours' end)`
            : state === 'active'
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
        .where((eb) =>
          eb.exists(
            eb
              .selectFrom('booking_domain_issuance')
              .select('claim_id')
              .where('claim_id', '=', id)
              .where('generation', '=', claim.generation)
              .where('revision', '=', claim.revision)
              .where('token', '=', action.token)
              .where('expires_at', '>', now),
          ),
        )
        .where(sql<boolean>`${action.notAfter}::timestamptz > ${now}`)
        .set({
          state: 'active',
          tls_checked_at: now,
          tls_not_after: action.notAfter,
          // Preserve the verifier's jitter and earlier rotation or warning deadlines.
          next_check_at: sql<Date>`least(next_check_at, proof_expires_at, ${action.notAfter}::timestamptz)`,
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
          next_check_at: sql<Date>`least(${now} + ${delay ?? 300} * interval '1 second',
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
        // Only a previously active HTTPS service can ever redirect. The
        // verifier must confirm DNS again without renewing this proof.
        ...(state !== 'active' && {
          challenge_digest: null,
          proof_expires_at: null,
          generation_expires_at: null,
        }),
        suspended_at: null,
        retired_at: now,
        next_check_at: now,
        quarantine_until: sql<Date>`${now} + interval '168 hours'`,
      })
      break
  }
  return requireClaim(await update.returningAll().executeTakeFirst().catch(conflict))
}

/** The caller rechecks the grant under the organization lock and supplies
 * the public-suffix result for the canonical name. Active certificate loads
 * and renewals do not spend the initial issuance budget. */
export async function acquireBookingDomainIssuance(
  trx: Trx,
  expected: Expected,
  budget: { secret: string; account: string; registrableDomain: string },
) {
  const claim = await lockBookingDomain(trx, expected)
  if (
    (claim.state !== 'verified' && claim.state !== 'active') ||
    claim.last_check_outcome !== 'positive' ||
    !claim.name.endsWith(`.${budget.registrableDomain}`)
  )
    throw new BookingDomainConflict()

  await trx
    .deleteFrom('booking_domain_issuance')
    .where('claim_id', '=', claim.id)
    .where((eb) =>
      eb.or([
        eb('expires_at', '<=', now),
        eb('generation', '!=', claim.generation),
        eb('revision', '!=', claim.revision),
      ]),
    )
    .execute()
  const busy = await trx
    .selectFrom('booking_domain_issuance')
    .select('claim_id')
    .where('claim_id', '=', claim.id)
    .executeTakeFirst()
  if (busy) return null
  if (
    claim.state === 'verified' &&
    !(await consumeBookingDomainQuota(trx, budget.secret, {
      type: 'issuance',
      account: budget.account,
      registrableDomain: budget.registrableDomain,
      name: claim.name,
    }))
  )
    return null

  // Re-evaluate after waiting for quota locks. A conflict rolls back debits.
  const { rows } = await sql<Selectable<BookingDomainIssuance>>`
    INSERT INTO booking_domain_issuance (claim_id, generation, revision, expires_at)
    SELECT id, generation, revision,
      least(statement_timestamp() + interval '5 minutes', proof_expires_at, tls_not_after)
    FROM booking_domains WHERE id = ${claim.id} AND proof_expires_at > statement_timestamp()
      AND (state <> 'active' OR tls_not_after > statement_timestamp())
    RETURNING *
  `.execute(trx)
  if (!rows[0]) throw new BookingDomainConflict()
  return rows[0]
}

/** Close a failed attempt without refunding the budget or cancelling its successor. */
export async function closeBookingDomainIssuance(trx: Trx, expected: Expected, token: string) {
  const claim = await lockBookingDomain(trx, expected)
  const result = await trx
    .deleteFrom('booking_domain_issuance')
    .where('claim_id', '=', claim.id)
    .where('generation', '=', claim.generation)
    .where('revision', '=', claim.revision)
    .where('token', '=', token)
    .where('expires_at', '>', now)
    .executeTakeFirst()
  if (!result.numDeletedRows) throw new BookingDomainConflict()
}

/** Offline only, before resuming service. Keep rate limits and the original
 * hold deadlines. A restored cleanup receipt cannot attest to current keys. */
export async function invalidateRestoredBookingDomains(trx: Trx) {
  await trx.deleteFrom('booking_domain_issuance').execute()
  await trx.deleteFrom('booking_domains').where('state', '=', 'pending').execute()
  await sql`
    UPDATE booking_domains SET revision = revision + 1,
      state = CASE WHEN state = 'retiring' THEN state ELSE 'suspended' END,
      suspended_at = CASE WHEN state <> 'retiring' THEN coalesce(suspended_at, statement_timestamp()) END,
      next_check_at = statement_timestamp(),
      staged_generation = NULL, staged_digest = NULL, staged_expires_at = NULL,
      challenge_digest = NULL, proof_expires_at = NULL, generation_expires_at = NULL,
      last_checked_at = NULL, last_check_outcome = NULL,
      tls_checked_at = NULL, tls_not_after = NULL, cleanup_completed_at = NULL
    WHERE state IN ('active','verified') OR staged_generation IS NOT NULL
      OR challenge_digest IS NOT NULL OR last_checked_at IS NOT NULL
      OR cleanup_completed_at IS NOT NULL
  `.execute(trx)
}
