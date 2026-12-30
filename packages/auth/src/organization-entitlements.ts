import type { EntitlementPlan, EntitlementPolicy } from '@hourmere/core/entitlements'
import type { Db, Json } from '@hourmere/db'
import { sql } from 'kysely'

/** The caller must have inserted or locked the organization in this transaction. */
export async function writeEntitlementPolicy(
  trx: Db,
  organizationId: string,
  current: EntitlementPolicy,
  policy: EntitlementPolicy,
  audit: { actor: string; reason: string },
) {
  if (!trx.isTransaction) throw new Error('Entitlement writes require a transaction')
  const values = {
    plan: policy.plan,
    overrides: sql<Json>`${JSON.stringify(policy.overrides)}::jsonb`,
    revision: policy.revision,
  }
  if (current.revision === 0) {
    await trx
      .insertInto('organization_entitlements')
      .values({ organization_id: organizationId, ...values })
      .returning('revision')
      .executeTakeFirstOrThrow()
  } else {
    await trx
      .updateTable('organization_entitlements')
      .set(values)
      .where('organization_id', '=', organizationId)
      .returning('revision')
      .executeTakeFirstOrThrow()
  }
  await trx
    .insertInto('organization_entitlement_history')
    .values({
      organization_id: organizationId,
      revision: policy.revision,
      before_policy: sql`${JSON.stringify(current)}::jsonb`,
      after_policy: sql`${JSON.stringify(policy)}::jsonb`,
      actor: audit.actor,
      reason: audit.reason,
    })
    .returning('revision')
    .executeTakeFirstOrThrow()
}

export function provisionCloudPlan(trx: Db, organizationId: string, plan: EntitlementPlan) {
  return writeEntitlementPolicy(
    trx,
    organizationId,
    { plan: null, overrides: {}, revision: 0 },
    { plan, overrides: {}, revision: 1 },
    { actor: 'system', reason: 'CLOUD_DEFAULT_PLAN' },
  )
}
