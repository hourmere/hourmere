import type { EntitlementPolicy } from '@hourmere/core/entitlements'
import type { Db } from '@hourmere/db'
import { pauseWorkflowAutomation } from '@hourmere/workflows'
import { sql } from 'kysely'

// Grant loss invalidates old approvals even if operators change plans while
// the editor is off. Do not disable built-in workflow mail on template loss.
function grantsTemplates(policy: EntitlementPolicy) {
  return (
    (policy.plan === 'pro' || policy.plan === 'team') &&
    policy.overrides.workflows !== false &&
    policy.overrides['mail.templates'] !== false
  )
}

/** All current plans permit automation. Persist pauses for organization restrictions,
 * never for temporary instance switches or provider outages. The operator holds the
 * organization lock until the new policy and all these changes commit together. */
export async function pauseDeniedAutomation(
  trx: Db,
  organizationId: string,
  previous: EntitlementPolicy,
  policy: EntitlementPolicy,
) {
  if (grantsTemplates(previous) && !grantsTemplates(policy)) {
    const scope = await trx
      .updateTable('host_mail_scopes')
      .set((eb) => ({ generation: eb('generation', '+', 1) }))
      .where('organization_id', '=', organizationId)
      .returning(['id', 'generation'])
      .executeTakeFirst()
    if (scope)
      await trx
        .insertInto('host_mail_journal')
        .values({
          scope_id: scope.id,
          event: 'grant_loss',
          actor: 'operator',
          generation: scope.generation,
          reason: policy.plan ? 'plan_restriction' : 'plan_cleared',
        })
        .execute()
  }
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
