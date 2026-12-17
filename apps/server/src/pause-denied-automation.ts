import type { EntitlementPolicy } from '@hourmere/core/entitlements'
import type { Db } from '@hourmere/db'
import { pauseWorkflowAutomation } from '@hourmere/workflows'
import { sql } from 'kysely'

/** All current plans permit automation. Persist pauses for organization restrictions,
 * never for temporary instance switches or provider outages. The operator holds the
 * organization lock until the new policy and all these changes commit together. */
export async function pauseDeniedAutomation(
  trx: Db,
  organizationId: string,
  policy: EntitlementPolicy,
) {
  if (!policy.plan) return
  const { workflows, webhooks, slack } = policy.overrides
  if (workflows === false || webhooks === false)
    await pauseWorkflowAutomation(trx, organizationId, workflows !== false)
  const kinds = [...(webhooks === false ? ['webhook'] : []), ...(slack === false ? ['slack'] : [])]
  if (kinds.length)
    await trx
      .updateTable('webhooks')
      .set({ is_active: false, updated_at: sql`clock_timestamp()` })
      .where('organization_id', '=', organizationId)
      .where('destination_kind', 'in', kinds)
      .where('is_active', '=', true)
      .execute()
  if (kinds.length || workflows === false)
    await trx
      .updateTable('webhook_deliveries')
      .set({ status: 'skipped', last_error: 'disabled' })
      .where('organization_id', '=', organizationId)
      .where('status', '=', 'pending')
      .where((eb) =>
        eb.or([
          ...(workflows === false ? [eb('workflow_run_id', 'is not', null)] : []),
          ...(kinds.length
            ? [
                eb(
                  'webhook_id',
                  'in',
                  eb
                    .selectFrom('webhooks')
                    .select('id')
                    .where('organization_id', '=', organizationId)
                    .where('destination_kind', 'in', kinds),
                ),
              ]
            : []),
        ]),
      )
      .execute()
}
