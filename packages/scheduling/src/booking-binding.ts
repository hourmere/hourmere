import type { Db } from '@hourmere/db'
import type { PublicContext } from './context.ts'
import { DomainError } from './errors.ts'
import { lockOrganization } from './hosts.ts'

type BoundContext = Pick<PublicContext, 'bookingBinding'>
type Target = { id: string; organizationId: string; payment?: unknown }

export function assertBookingTarget({ bookingBinding }: BoundContext, event: Target | undefined) {
  if (
    bookingBinding &&
    (event?.id !== bookingBinding.eventId ||
      event.organizationId !== bookingBinding.organizationId ||
      event.payment)
  )
    throw new DomainError('not_found', 'event_type_not_found')
}

/** Called after the organization and event locks, before effects or a raced receipt. */
export async function validateBookingBinding(
  ctx: BoundContext,
  trx: Db,
  event: Target | undefined,
) {
  assertBookingTarget(ctx, event)
  await ctx.bookingBinding?.validate(trx, true)
}

/** Early and conflict-recovery receipts have no enclosing write transaction. */
export function readBookingReplay<T>(
  ctx: PublicContext,
  event: Target,
  read: (db: Db) => Promise<T>,
): Promise<T> {
  if (!ctx.bookingBinding) return read(ctx.db)
  assertBookingTarget(ctx, event)
  return ctx.db.transaction().execute(async (trx) => {
    await lockOrganization(trx, event.organizationId)
    const current = await trx
      .selectFrom('event_types')
      .select(['id', 'organization_id as organizationId', 'payment'])
      .where('organization_id', '=', event.organizationId)
      .where('id', '=', event.id)
      .forShare()
      .executeTakeFirst()
    await validateBookingBinding(ctx, trx, current)
    return read(trx)
  })
}
