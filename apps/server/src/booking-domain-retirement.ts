import type { EntitlementPolicy } from '@hourmere/core/entitlements'
import type { BookingDomains, Database, Db } from '@hourmere/db'
import { writeAuditEvent } from '@hourmere/db/audit'
import { advanceBookingDomain } from '@hourmere/db/booking-domains'
import { type BookingDomainNoticeQueue, notifyBookingDomainOwner } from '@hourmere/notifications'
import { type Selectable, sql, type Transaction } from 'kysely'

type Trx = Transaction<Database>
type Claim = Selectable<BookingDomains>

async function audit(
  trx: Trx,
  claim: Claim,
  action: 'booking_domain.grant_lost' | 'booking_domain.held',
) {
  await writeAuditEvent(trx, {
    organizationId: claim.organization_id,
    actor: { type: 'system', id: 'booking-domain-policy' },
    credential: { type: 'none' },
    action,
    targetType: 'booking_domain_generation',
    targetId: `${claim.id}:${claim.generation}`,
  })
}

// Compare stored policies even if the CLI's instance switch is currently off.
// A temporary kill switch must neither retire a grant nor mask a real downgrade.
function grantsDomain(policy: EntitlementPolicy) {
  return (
    (policy.plan === 'pro' || policy.plan === 'team') && policy.overrides['domain.custom'] !== false
  )
}

export async function retireDeniedDomain(
  trx: Trx,
  organizationId: string,
  previous: EntitlementPolicy,
  policy: EntitlementPolicy,
) {
  if (!grantsDomain(previous) || grantsDomain(policy)) return
  const claim = await trx
    .selectFrom('booking_domains')
    .selectAll()
    .where('organization_id', '=', organizationId)
    .where('state', '!=', 'retiring')
    .where(sql<boolean>`not exists (select from deletion_barriers where scope = 'organization'
      and subject_id = booking_domains.organization_id::text)`)
    .executeTakeFirst()
  if (!claim) return
  await advanceBookingDomain(
    trx,
    { ...claim, organizationId },
    {
      type: claim.state === 'pending' ? 'release' : 'retire',
    },
  )
  await audit(trx, claim, 'booking_domain.grant_lost')
}

// Run before opening listeners. Denial by exact operator configuration also
// covers detached quarantines and future applicants. Destroy pre-hold evidence
// so removing a hold can never turn an old proof back on.
export async function applyBookingDomainHolds(
  db: Db,
  names: readonly string[],
  queue: BookingDomainNoticeQueue,
) {
  if (!names.length) return
  const owners = await db
    .selectFrom('booking_domains')
    .select('organization_id')
    .where('name', 'in', names)
    .where('organization_id', 'is not', null)
    .distinct()
    .execute()
  for (const { organization_id: organizationId } of owners) {
    if (!organizationId) continue
    await db.transaction().execute(async (trx) => {
      await trx
        .selectFrom('auth.organization')
        .select('id')
        .where('id', '=', organizationId)
        .forUpdate()
        .execute()
      const claims = await trx
        .selectFrom('booking_domains')
        .selectAll()
        .where('organization_id', '=', organizationId)
        .where('name', 'in', names)
        .where((eb) =>
          eb.or([eb('challenge_digest', 'is not', null), eb('staged_digest', 'is not', null)]),
        )
        .forUpdate()
        .execute()
      for (const claim of claims) {
        if (claim.state === 'pending') {
          await advanceBookingDomain(trx, { ...claim, organizationId }, { type: 'release' })
        } else if (claim.state === 'active' || claim.state === 'verified') {
          const changed = await advanceBookingDomain(
            trx,
            { ...claim, organizationId },
            { type: 'suspend' },
          )
          await notifyBookingDomainOwner(trx, changed, 'suspended', queue)
        } else {
          await trx
            .updateTable('booking_domains')
            .where('id', '=', claim.id)
            .set({
              revision: claim.revision + 1,
              staged_generation: null,
              staged_digest: null,
              staged_expires_at: null,
              challenge_digest: null,
              generation_expires_at: null,
              proof_expires_at: null,
              tls_checked_at: null,
              tls_not_after: null,
              next_check_at: sql<Date>`coalesce(quarantine_until, suspended_at + interval '168 hours')`,
            })
            .execute()
        }
        await audit(trx, claim, 'booking_domain.held')
      }
    })
  }
}
