import { randomUUID } from 'node:crypto'
import { lockSharedTeamSsoProof, ssoHardOff } from '@hourmere/auth'
import type { Db } from '@hourmere/db'
import { type AuditAction, auditActor, writeAuditEvent } from '@hourmere/db/audit'
import { admission, EntitlementDenied, planAdmission } from '@hourmere/db/entitlements'
import { checkTeamWriteDeadline, teamWriteTransaction } from '@hourmere/db/team-write'
import type { ServiceContext } from '@hourmere/scheduling'
import { DomainError } from '@hourmere/scheduling/errors'
import { z } from 'zod'
import { encryptWebhookSecret } from './crypto.ts'
import { WEBHOOK_DELIVERY_JOB, type WebhookQueue } from './delivery.ts'
import {
  lockAuthorizationParents,
  requireAdmin,
  type WebhookServiceContext,
  type WebhookSettings,
  type WebhookView,
} from './service.ts'
import { SLACK_EVENTS, slackPayload, slackUrl } from './slack-format.ts'

const events = z
  .array(z.enum(SLACK_EVENTS))
  .min(1)
  .max(SLACK_EVENTS.length)
  .refine((v) => new Set(v).size === v.length)
export const SlackCreateInput = z.strictObject({
  url: z.string(),
  events,
  isActive: z.boolean().optional(),
  eventTypeId: z.uuid().nullable().optional(),
})
export const SlackUpdateInput = SlackCreateInput.partial().refine((v) => Object.keys(v).length > 0)
export interface SlackDestinationView extends WebhookView {
  eventTypeId: string | null
  /** `url_rejected` while Slack's 404/410 keeps it paused; null otherwise. Open string. */
  pauseReason: string | null
}
const invalid = () =>
  new DomainError('invalid', 'invalid_slack_destination', 'Invalid Slack destination configuration')
const missing = () => new DomainError('not_found', 'slack_destination_not_found')
const ssoRequired = (): never => {
  throw new DomainError('forbidden', 'sso_required')
}
const columns = [
  'id',
  'organization_id',
  'url',
  'events',
  'event_type_id',
  'is_active',
  'pause_reason',
  'created_at',
  'updated_at',
] as const
function view(row: {
  id: string
  organization_id: string
  url: string
  events: string[]
  event_type_id: string | null
  is_active: boolean
  pause_reason: string | null
  created_at: Date
  updated_at: Date
}): SlackDestinationView {
  return {
    id: row.id,
    organizationId: row.organization_id,
    url: row.url,
    events: row.events,
    eventTypeId: row.event_type_id,
    isActive: row.is_active,
    pauseReason: row.pause_reason,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  }
}
function key(settings: WebhookSettings) {
  if (!settings.encryptionKey)
    throw new DomainError(
      'conflict',
      'slack_unavailable',
      'Slack requires a configured webhook encryption key',
    )
  return settings.encryptionKey
}
async function authorize(
  trx: Db,
  ctx: WebhookServiceContext,
  deferFinal = false,
  checkBudget?: () => void,
) {
  await ctx.prepareOrganizationWrite?.(trx)
  // API keys, MCP OAuth and CLI have no session context check: refuse non-admins before
  // they take or wait for any organization or destination lock.
  const checkRole = ctx.principal.kind !== 'session' || !ctx.authorizeOrganizationWrite
  if (checkRole) await requireAdmin(trx, ctx)
  // A session without a preflight callback only has authority checked after the lock.
  if (checkRole || ctx.prepareOrganizationWrite) checkBudget?.()
  // Only creation needs to serialize the organization-wide destination limit.
  await lockAuthorizationParents(trx, ctx, !deferFinal)
  if (!deferFinal) {
    await ctx.authorizeOrganizationWrite?.(trx, ctx.principal.organization.id)
    await requireAdmin(trx, ctx, true)
  }
}
/** Like webhooks: the subscribed events only, never the URL or the event-type filter. */
async function auditSlack(
  trx: Db,
  ctx: WebhookServiceContext,
  action: AuditAction & `slack_destination.${string}`,
  row: { id: string; organization_id: string; events: string[] },
) {
  await writeAuditEvent(trx, {
    organizationId: row.organization_id,
    ...auditActor(ctx.principal),
    action,
    targetType: 'slack_destination',
    targetId: row.id,
    details: { events: row.events },
    requestId: ctx.requestId,
  })
}
async function filter(trx: Db, ctx: ServiceContext, id: string | null | undefined) {
  if (!id) return
  const found = await trx
    .selectFrom('event_types')
    .select('id')
    .where('id', '=', id)
    .where('organization_id', '=', ctx.principal.organization.id)
    .where('deleted_at', 'is', null)
    .forKeyShare()
    .executeTakeFirst()
  if (!found) throw invalid()
}
async function locked(trx: Db, ctx: WebhookServiceContext, id: unknown, checkBudget?: () => void) {
  await authorize(trx, ctx, true, checkBudget)
  if (!z.uuid().safeParse(id).success) throw missing()
  const row = await trx
    .selectFrom('webhooks')
    .select(columns)
    .where('destination_kind', '=', 'slack')
    .where('organization_id', '=', ctx.principal.organization.id)
    .where('id', '=', id as string)
    .forUpdate()
    .executeTakeFirst()
  // A demotion or removal committed while this call waited for the destination must win.
  await ctx.authorizeOrganizationWrite?.(trx, ctx.principal.organization.id)
  await requireAdmin(trx, ctx, true)
  if (!row) throw missing()
  return row
}
export async function listSlackDestinations(ctx: ServiceContext) {
  await requireAdmin(ctx.db, ctx)
  return (
    await ctx.db
      .selectFrom('webhooks')
      .select(columns)
      .where('destination_kind', '=', 'slack')
      .where('organization_id', '=', ctx.principal.organization.id)
      .orderBy('id')
      .execute()
  ).map(view)
}
export async function createSlackDestination(
  ctx: WebhookServiceContext,
  settings: WebhookSettings,
  input: unknown,
) {
  const parsed = SlackCreateInput.safeParse(input)
  if (!parsed.success) throw invalid()
  const url = slackUrl(parsed.data.url)
  if (!url) throw invalid()
  const encryptionKey = key(settings)
  return teamWriteTransaction(ctx.db.transaction(), async (trx) => {
    await authorize(trx, ctx)
    await filter(trx, ctx, parsed.data.eventTypeId)
    if (
      await trx
        .selectFrom('webhooks')
        .select('id')
        .where('organization_id', '=', ctx.principal.organization.id)
        .where('destination_kind', '=', 'slack')
        .executeTakeFirst()
    )
      throw new DomainError(
        'conflict',
        'slack_destination_exists',
        'Only one Slack destination per organization',
      )
    const policy = await planAdmission(trx, ctx.principal.organization.id, 'slack')
    if (policy && policy.limits['slack.destinations'] < 1)
      throw new EntitlementDenied('slack.destinations')
    const id = randomUUID()
    const ciphertext = encryptWebhookSecret(
      url,
      encryptionKey,
      `${id}:url`,
      ctx.principal.organization.id,
    )
    const row = await trx
      .insertInto('webhooks')
      .values({
        id,
        organization_id: ctx.principal.organization.id,
        destination_kind: 'slack',
        url: `https://${new URL(url).hostname}/services/••••`,
        url_ciphertext: ciphertext,
        secret_ciphertext: Buffer.alloc(0),
        events: [...parsed.data.events].sort(),
        event_type_id: parsed.data.eventTypeId ?? null,
        is_active: parsed.data.isActive ?? true,
      })
      .returning(columns)
      .executeTakeFirstOrThrow()
    await auditSlack(trx, ctx, 'slack_destination.created', row)
    return view(row)
  })
}
export async function updateSlackDestination(
  ctx: WebhookServiceContext,
  id: unknown,
  input: unknown,
  settings: WebhookSettings,
) {
  const parsed = SlackUpdateInput.safeParse(input)
  if (!parsed.success) throw invalid()
  const data = parsed.data
  const url = data.url === undefined ? undefined : slackUrl(data.url)
  if (data.url !== undefined && !url) throw invalid()
  return teamWriteTransaction(ctx.db.transaction(), async (trx) => {
    const row = await locked(trx, ctx, id)
    await filter(trx, ctx, data.eventTypeId)
    if (url) key(settings)
    if (data.isActive !== false || Object.keys(data).length !== 1)
      await planAdmission(trx, row.organization_id, 'slack')
    const updated = await trx
      .updateTable('webhooks')
      .set({
        ...(url && {
          url: `https://${new URL(url).hostname}/services/••••`,
          url_ciphertext: encryptWebhookSecret(
            url,
            key(settings),
            `${row.id}:url`,
            row.organization_id,
          ),
        }),
        ...(data.events && { events: [...data.events].sort() }),
        ...(data.eventTypeId !== undefined && { event_type_id: data.eventTypeId }),
        ...(data.isActive !== undefined && { is_active: data.isActive }),
        // A replacement URL or an explicit enable resolves an automatic 404/410 pause.
        ...((url || data.isActive) && { pause_reason: null }),
        updated_at: new Date(ctx.now().epochMilliseconds),
      })
      .where('id', '=', row.id)
      .returning(columns)
      .executeTakeFirstOrThrow()
    // As for webhooks: pausing and resuming are their own events. A call that also edits
    // the URL, events or filter records both; a call that changes neither records an update.
    const activity = updated.is_active === row.is_active ? undefined : updated.is_active
    if (activity !== undefined)
      await auditSlack(
        trx,
        ctx,
        activity ? 'slack_destination.resumed' : 'slack_destination.paused',
        updated,
      )
    if (
      activity === undefined ||
      url !== undefined ||
      updated.event_type_id !== row.event_type_id ||
      [...updated.events].sort().join() !== [...row.events].sort().join()
    )
      await auditSlack(trx, ctx, 'slack_destination.updated', updated)
    return view(updated)
  })
}
export async function deleteSlackDestination(ctx: WebhookServiceContext, id: unknown) {
  await teamWriteTransaction(ctx.db.transaction(), async (trx) => {
    const row = await locked(trx, ctx, id)
    await trx.deleteFrom('webhooks').where('id', '=', row.id).execute()
    await auditSlack(trx, ctx, 'slack_destination.deleted', row)
  })
}
/**
 * `checkBudget` may refuse an already exhausted budget after preflight authorization,
 * before the destination lock. `admit` counts only after final authorization for an
 * existing destination and may still refuse if the budget was spent during the wait.
 */
export async function testSlackDestination(
  ctx: WebhookServiceContext,
  settings: WebhookSettings,
  id: unknown,
  queue?: WebhookQueue,
  admit?: () => void,
  checkBudget?: () => void,
) {
  key(settings)
  if (!settings.enabled || !queue)
    throw new DomainError('conflict', 'slack_unavailable', 'Slack delivery is unavailable')
  return teamWriteTransaction(ctx.db.transaction(), async (trx) => {
    const row = await locked(trx, ctx, id, checkBudget)
    const actor =
      ctx.principal.kind === 'session'
        ? { userId: ctx.principal.user.id, sessionId: ctx.principal.sessionId }
        : null
    const deadline = await lockSharedTeamSsoProof(
      trx,
      settings.ssoCapabilities ?? ssoHardOff,
      actor,
      row.organization_id,
      ssoRequired,
    )
    admit?.()
    if (!row.is_active)
      throw new DomainError(
        'conflict',
        'slack_destination_disabled',
        'Enable the Slack destination before testing',
      )
    // The destination lock serializes samples across processes, including retries.
    if (
      await trx
        .selectFrom('webhook_deliveries')
        .select('id')
        .where('webhook_id', '=', row.id)
        .where('booking_id', 'is', null)
        .where('status', '=', 'pending')
        .executeTakeFirst()
    )
      throw new DomainError(
        'conflict',
        'slack_test_pending',
        'A Slack test message is already pending for this destination',
      )
    await admission(trx, row.organization_id, 'slack')
    const eventType = row.events[0] as string
    const eventId = randomUUID()
    const delivery = await trx
      .insertInto('webhook_deliveries')
      .values({
        webhook_id: row.id,
        organization_id: row.organization_id,
        booking_id: null,
        event_id: eventId,
        // The delivery key treats NULLs as equal. A sample has no booking, so its own event ID
        // is the discriminator that lets a new test follow a finished one. On rows with a
        // null booking_id, request_id is this sample marker, never a reschedule-request ID.
        request_id: eventId,
        event_type: eventType,
        payload: slackPayload({ type: eventType }),
        created_at: new Date(ctx.now().epochMilliseconds),
      })
      .returning('id')
      .executeTakeFirstOrThrow()
    await queue.enqueue(
      WEBHOOK_DELIVERY_JOB,
      {
        deliveryId: delivery.id,
        ...(deadline && actor && { actor }),
      },
      { transaction: trx, singletonKey: delivery.id },
    )
    await auditSlack(trx, ctx, 'slack_destination.tested', row)
    await checkTeamWriteDeadline(trx, deadline, ssoRequired)
    return { deliveryId: delivery.id }
  })
}
