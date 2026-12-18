import { randomUUID } from 'node:crypto'
import type { Db } from '@hourmere/db'
import { cloudEnabled, EntitlementDenied, EntitlementUnavailable } from '@hourmere/db/entitlements'
import { DomainError } from '@hourmere/scheduling/errors'
import { sql } from 'kysely'
import { assertWorkflowTextPolicy, type WorkflowDefinition } from './definition.ts'
import type { WorkflowSettings } from './operator-settings.ts'

interface TemplateContext extends WorkflowSettings {
  db: Db
  followUpHostNotesEnabled?: boolean | undefined
}

const invalid = () => new DomainError('invalid', 'invalid_workflow', 'Invalid workflow definition')

/** Self-hosted service callers retain the existing notes default. Missing Cloud policy
 * must never inherit it, even when the database and deployment settings disagree. */
function workflowTextEnabled(ctx: TemplateContext) {
  if (cloudEnabled(ctx.db) || ctx.workflowTemplates?.mode === 'cloud')
    return (
      cloudEnabled(ctx.db) &&
      ctx.workflowTemplates?.mode === 'cloud' &&
      ctx.workflowTemplates.enabled === true
    )
  return ctx.workflowTemplates?.enabled ?? ctx.followUpHostNotesEnabled !== false
}

export function checkTemplateCandidate(ctx: TemplateContext, definition: WorkflowDefinition) {
  const enabled = workflowTextEnabled(ctx)
  assertWorkflowTextPolicy(definition, enabled)
  if (cloudEnabled(ctx.db)) {
    for (const action of definition.actions)
      if (
        action.type === 'email' &&
        action.content &&
        (action.recipients.length !== 1 || action.recipients[0] !== 'booker')
      )
        throw invalid()
  }
  return enabled
}

/** The private allowlist is deny-by-default. Missing global state or a failed read
 * is an outage, not evidence that the organization has been excluded. */
export async function workflowTemplateScope(db: Db, organizationId: string) {
  try {
    const rows = await db
      .selectFrom('host_mail_scopes')
      .select(['organization_id', 'generation', 'suspended', 'pilot_approved'])
      .where((eb) =>
        eb.or([eb('organization_id', 'is', null), eb('organization_id', '=', organizationId)]),
      )
      .orderBy('organization_id', (order) => order.asc().nullsFirst())
      .$if(db.isTransaction, (q) => q.forShare())
      .execute()
    const global = rows.find((row) => row.organization_id === null)
    const local = rows.find((row) => row.organization_id === organizationId)
    if (!global) throw new EntitlementUnavailable()
    if (global.suspended || !local?.pilot_approved || local.suspended) return null
    return { instance_generation: global.generation, organization_generation: local.generation }
  } catch {
    throw new EntitlementUnavailable()
  }
}

type Approval = NonNullable<Awaited<ReturnType<typeof workflowTemplateScope>>>

export async function requireTemplateScope(db: Db, organizationId: string) {
  const scope = await workflowTemplateScope(db, organizationId)
  if (!scope) throw new EntitlementDenied('mail.templates')
  return scope
}

/** No inferred authors for pre-existing revisions. Activation alone can only
 * update an authored revision. Preserve active approvals on idempotent retries. */
export async function recordTemplateRevision(
  trx: Db,
  identity: { organization_id: string; workflow_id: string; revision: number },
  actor: string,
  approval: Approval,
  edited: boolean,
  activate: boolean,
  alreadyEnabled = false,
) {
  if (edited)
    await trx
      .insertInto('host_mail_provenance')
      .values({ ...identity, author_user_id: actor })
      .execute()
  if (!activate) return false
  if (!edited && alreadyEnabled) {
    const current = await trx
      .selectFrom('host_mail_provenance')
      .select('activation_id')
      .where('organization_id', '=', identity.organization_id)
      .where('workflow_id', '=', identity.workflow_id)
      .where('revision', '=', identity.revision)
      .where('instance_generation', '=', approval.instance_generation)
      .where('organization_generation', '=', approval.organization_generation)
      .forShare()
      .executeTakeFirst()
    if (current?.activation_id) return false
  }
  const updated = await trx
    .updateTable('host_mail_provenance')
    .set({
      ...approval,
      activator_user_id: actor,
      activated_at: sql`clock_timestamp()`,
      activation_id: randomUUID(),
    })
    .where('organization_id', '=', identity.organization_id)
    .where('workflow_id', '=', identity.workflow_id)
    .where('revision', '=', identity.revision)
    .returning('workflow_id')
    .executeTakeFirst()
  if (!updated) throw invalid()
  return true
}
