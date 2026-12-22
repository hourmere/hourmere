import { randomUUID } from 'node:crypto'
import type { TeamSsoCapabilities } from '@hourmere/auth'
import type { Db } from '@hourmere/db'
import { type AuditAction, auditActor, writeAuditEvent } from '@hourmere/db/audit'
import { admission, EntitlementDenied, planAdmission } from '@hourmere/db/entitlements'
import { recordTeamWriteOrganizationLock, teamWriteTransaction } from '@hourmere/db/team-write'
import type { ServiceContext } from '@hourmere/scheduling'
import { DomainError } from '@hourmere/scheduling/errors'
import {
  allowsManagedTeamOperations,
  lockVersionedTeamWrite,
} from '@hourmere/scheduling/team-permission'
import {
  requireWorkflowsEnabled,
  type WorkflowSettings,
} from '@hourmere/workflows/operator-settings'
import { z } from 'zod'
import { encryptWebhookSecret, newWebhookSecret } from './crypto.ts'
import type { WebhookPrivateTarget } from './private-targets.ts'
import { auditWebhookSecretGrace, clearWebhookSecretGrace } from './secret-grace.ts'
import { webhookUrl } from './transport.ts'

/** Browser preflight/fence runs before authorization parents; final authority stays locked. */
export interface WebhookServiceContext extends ServiceContext {
  prepareOrganizationWrite?: ((trx: Db) => Promise<void>) | undefined
}

export const WEBHOOK_EVENTS = [
  'booking.created',
  'booking.rescheduled',
  'booking.cancelled',
  'booking.reschedule_requested',
  'booking.reschedule_request_expired',
  'booking.attendee_no_show_changed',
  'workflow.executed',
] as const
export type WebhookEventType = (typeof WEBHOOK_EVENTS)[number]
export const WebhookCreateInput = z.strictObject({
  url: z.string(),
  events: z.array(z.enum(WEBHOOK_EVENTS)),
  isActive: z.boolean().optional(),
})
export const WebhookUpdateInput = z.strictObject({
  events: z.array(z.enum(WEBHOOK_EVENTS)).optional(),
  isActive: z.boolean().optional(),
})
export const WebhookRotateInput = z.strictObject({
  gracePeriodHours: z.number().int().min(0).max(168).default(0),
})
export interface WebhookSettings extends WorkflowSettings {
  enabled: boolean
  publicUrl?: string | undefined
  encryptionKey?: string | undefined
  privateTargets?: readonly WebhookPrivateTarget[] | undefined
  ssoCapabilities?: TeamSsoCapabilities | undefined
}
export interface WebhookView {
  id: string
  organizationId: string
  url: string
  events: string[]
  isActive: boolean
  createdAt: string
  updatedAt: string
}
const uuid = (value: unknown): value is string =>
  typeof value === 'string' && z.uuid().safeParse(value).success
const missing = () => new DomainError('not_found', 'webhook_not_found')
const invalid = () => new DomainError('invalid', 'invalid_webhook', 'Invalid webhook configuration')
const destinationNotAllowed = (settings: Pick<WebhookSettings, 'privateTargets'>) =>
  settings.privateTargets?.length
    ? new DomainError(
        'invalid',
        'invalid_webhook',
        'Webhook destination is not allowed on this instance',
      )
    : invalid()
const insufficientRole = () =>
  new DomainError(
    'forbidden',
    'insufficient_role',
    'Only organization owners and admins can manage webhooks',
  )

/** Check current verified membership; a stale resolver principal cannot retain admin rights. */
export async function requireAdmin(db: Db, ctx: ServiceContext, lock = false) {
  let query = db
    .selectFrom('auth.member as m')
    .innerJoin('auth.user as u', 'u.id', 'm.userId')
    .leftJoin('team_member_authorizations as authorization', 'authorization.member_id', 'm.id')
    .select(['m.role', 'authorization.generation'])
    .where('m.organizationId', '=', ctx.principal.organization.id)
    .where('m.userId', '=', ctx.principal.user.id)
    .where('u.emailVerified', '=', true)
  if (lock) query = query.forShare('m')
  const membership = await query.executeTakeFirst()
  const roles = membership?.role.split(',').map((role) => role.trim()) ?? []
  const fixed = roles.includes('owner') || roles.includes('admin')
  if (lock && !ctx.principal.organization.personal)
    await lockVersionedTeamWrite(db, ctx.principal, Date.now)
  if (
    !membership ||
    !(await allowsManagedTeamOperations(
      db,
      ctx.principal,
      ['webhooks.read'],
      fixed,
      membership.generation,
    ))
  )
    throw insufficientRole()
}

/**
 * All mutations take authorization parents before any endpoint/member lock. User deletion
 * starts at user; organization deletion starts at organization then cascades to members
 * and endpoints. Taking those parents first avoids an inverse cascade lock order. A
 * shared user lock also serializes email unverification with the eventual mutation.
 * Membership is deliberately locked/rechecked AFTER waiting for the organization and
 * endpoint: a demotion or removal already committed during that wait must win.
 */
export async function lockAuthorizationParents(
  trx: Db,
  ctx: ServiceContext,
  exclusiveOrganization = false,
) {
  const user = await trx
    .selectFrom('auth.user')
    .select('id')
    .where('id', '=', ctx.principal.user.id)
    .where('emailVerified', '=', true)
    .forShare()
    .executeTakeFirst()
  if (!user) throw insufficientRole()
  let organization = trx
    .selectFrom('auth.organization')
    .select('id')
    .where('id', '=', ctx.principal.organization.id)
  organization = exclusiveOrganization ? organization.forUpdate() : organization.forKeyShare()
  if (!(await organization.executeTakeFirst())) throw insufficientRole()
  recordTeamWriteOrganizationLock(trx, ctx.principal.organization.id)
}

function requireEnabled(settings: WebhookSettings): string {
  if (!settings.enabled || !settings.encryptionKey)
    throw new DomainError('conflict', 'webhooks_disabled', 'Webhooks are disabled on this instance')
  return settings.encryptionKey
}

function eventsOf(events: unknown): WebhookEventType[] {
  const parsed = z.array(z.enum(WEBHOOK_EVENTS)).min(1).max(WEBHOOK_EVENTS.length).safeParse(events)
  if (!parsed.success || new Set(parsed.data).size !== parsed.data.length) throw invalid()
  return [...parsed.data].sort()
}

function requireWorkflowSubscription(
  settings: WorkflowSettings,
  events: readonly string[],
  previous: readonly string[] = [],
) {
  if (events.includes('workflow.executed') && !previous.includes('workflow.executed'))
    requireWorkflowsEnabled(settings)
}

const view = (row: {
  id: string
  organization_id: string
  url: string
  events: string[]
  is_active: boolean
  created_at: Date
  updated_at: Date
}): WebhookView => ({
  id: row.id,
  organizationId: row.organization_id,
  url: row.url,
  events: row.events,
  isActive: row.is_active,
  createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString(),
})
const visibleColumns = [
  'id',
  'organization_id',
  'url',
  'events',
  'is_active',
  'created_at',
  'updated_at',
] as const

async function auditWebhook(
  trx: Db,
  ctx: WebhookServiceContext,
  action: AuditAction,
  row: { id: string; organization_id: string; events: string[] },
) {
  await writeAuditEvent(trx, {
    organizationId: row.organization_id,
    ...auditActor(ctx.principal),
    action,
    targetType: 'webhook',
    targetId: row.id,
    details: { events: row.events },
    requestId: ctx.requestId,
  })
}

export async function listWebhooks(ctx: ServiceContext): Promise<WebhookView[]> {
  await requireAdmin(ctx.db, ctx)
  return (
    await ctx.db
      .selectFrom('webhooks')
      .where('destination_kind', '=', 'webhook')
      .select(visibleColumns)
      .where('organization_id', '=', ctx.principal.organization.id)
      .orderBy('id')
      .limit(10)
      .execute()
  ).map(view)
}

export async function createWebhook(
  ctx: WebhookServiceContext,
  settings: WebhookSettings,
  input: unknown,
) {
  const parsed = WebhookCreateInput.safeParse(input)
  if (!parsed.success) throw invalid()
  const events = eventsOf(parsed.data.events)
  requireWorkflowSubscription(settings, events)
  const url = webhookUrl(parsed.data.url, settings.privateTargets)
  if (!url) throw destinationNotAllowed(settings)
  const encryptionKey = requireEnabled(settings)
  return teamWriteTransaction(ctx.db.transaction(), async (trx) => {
    await ctx.prepareOrganizationWrite?.(trx)
    if (ctx.principal.kind !== 'session' || !ctx.authorizeOrganizationWrite)
      await requireAdmin(trx, ctx)
    // Exclusive organization lock also serializes the cap across concurrent creates.
    await lockAuthorizationParents(trx, ctx, true)
    await ctx.authorizeOrganizationWrite?.(trx, ctx.principal.organization.id)
    await requireAdmin(trx, ctx, true)
    const rows = await trx
      .selectFrom('webhooks')
      .where('destination_kind', '=', 'webhook')
      .select('id')
      .where('organization_id', '=', ctx.principal.organization.id)
      .limit(10)
      .execute()
    if (rows.length >= 10)
      throw new DomainError(
        'conflict',
        'webhook_limit_reached',
        'At most ten webhooks per organization',
      )
    const policy = await admission(trx, ctx.principal.organization.id, 'webhooks')
    if (policy && events.includes('workflow.executed') && !policy.features.workflows)
      throw new EntitlementDenied('workflows')
    if (policy && rows.length >= policy.limits['webhooks.destinations'])
      throw new EntitlementDenied('webhooks.destinations')
    const id = randomUUID()
    const secret = newWebhookSecret()
    const row = await trx
      .insertInto('webhooks')
      .values({
        id,
        organization_id: ctx.principal.organization.id,
        url,
        events,
        is_active: parsed.data.isActive ?? true,
        secret_ciphertext: encryptWebhookSecret(
          secret,
          encryptionKey,
          id,
          ctx.principal.organization.id,
        ),
      })
      .returning(visibleColumns)
      .executeTakeFirstOrThrow()
    await auditWebhook(trx, ctx, 'webhook.created', row)
    return { webhook: view(row), secret }
  })
}

async function lockedWebhook(trx: Db, ctx: WebhookServiceContext, id: unknown) {
  await ctx.prepareOrganizationWrite?.(trx)
  if (ctx.principal.kind !== 'session' || !ctx.authorizeOrganizationWrite)
    await requireAdmin(trx, ctx)
  if (!uuid(id)) throw missing()
  await lockAuthorizationParents(trx, ctx)
  const row = await trx
    .selectFrom('webhooks')
    .where('destination_kind', '=', 'webhook')
    .select(visibleColumns)
    .where('id', '=', id)
    .where('organization_id', '=', ctx.principal.organization.id)
    .forUpdate()
    .executeTakeFirst()
  await ctx.authorizeOrganizationWrite?.(trx, ctx.principal.organization.id)
  await requireAdmin(trx, ctx, true)
  if (!row) throw missing()
  return row
}

/** URL is immutable: changing destinations means creating a new endpoint and deleting the old. */
export async function updateWebhook(
  ctx: WebhookServiceContext,
  id: unknown,
  input: unknown,
  settings: Pick<WebhookSettings, 'privateTargets' | 'workflowsEnabled'> = {},
) {
  const parsed = WebhookUpdateInput.safeParse(input)
  if (!parsed.success || Object.keys(parsed.data).length === 0) throw invalid()
  const events = parsed.data.events === undefined ? undefined : eventsOf(parsed.data.events)
  const pauseOnly = parsed.data.isActive === false && parsed.data.events === undefined
  return teamWriteTransaction(ctx.db.transaction(), async (trx) => {
    const row = await lockedWebhook(trx, ctx, id)
    if (events) requireWorkflowSubscription(settings, events, row.events)
    // Pausing must remain available after an operator revokes a destination. Every
    // other update rechecks syntax/policy only: resolving here would expose an
    // internal-host existence oracle to callers.
    if (!pauseOnly && !webhookUrl(row.url, settings.privateTargets))
      throw destinationNotAllowed(settings)
    if (!pauseOnly) {
      const policy = await planAdmission(trx, row.organization_id, 'webhooks')
      if (
        policy &&
        events?.includes('workflow.executed') &&
        !row.events.includes('workflow.executed') &&
        !policy.features.workflows
      )
        throw new EntitlementDenied('workflows')
    }
    const updated = await trx
      .updateTable('webhooks')
      .set({
        ...(events && { events }),
        ...(parsed.data.isActive !== undefined && { is_active: parsed.data.isActive }),
        updated_at: new Date(ctx.now().epochMilliseconds),
      })
      .where('id', '=', row.id)
      .returning(visibleColumns)
      .executeTakeFirstOrThrow()
    // Pausing and resuming are distinct from editing the subscribed events. A call that
    // does both records both; a call that changes neither still records the update.
    const activity = updated.is_active === row.is_active ? undefined : updated.is_active
    if (activity !== undefined)
      await auditWebhook(trx, ctx, activity ? 'webhook.resumed' : 'webhook.paused', updated)
    if (
      activity === undefined ||
      [...updated.events].sort().join() !== [...row.events].sort().join()
    )
      await auditWebhook(trx, ctx, 'webhook.updated', updated)
    return view(updated)
  })
}

export async function rotateWebhookSecret(
  ctx: WebhookServiceContext,
  settings: WebhookSettings,
  id: unknown,
  input: unknown = {},
) {
  const parsed = WebhookRotateInput.safeParse(input)
  if (!parsed.success) throw invalid()
  const { gracePeriodHours } = parsed.data
  const encryptionKey = requireEnabled(settings)
  return teamWriteTransaction(ctx.db.transaction(), async (trx) => {
    const row = await lockedWebhook(trx, ctx, id)
    const now = ctx.now()
    await admission(trx, row.organization_id, 'webhooks')
    const graceEndsAt = new Date(now.add({ hours: gracePeriodHours }).epochMilliseconds)
    const attribution = { ...auditActor(ctx.principal), requestId: ctx.requestId }
    await clearWebhookSecretGrace(trx, row, attribution)
    const previous =
      gracePeriodHours > 0
        ? await trx
            .selectFrom('webhooks')
            .select('secret_ciphertext')
            .where('id', '=', row.id)
            .executeTakeFirstOrThrow()
        : undefined
    const secret = newWebhookSecret()
    await trx
      .updateTable('webhooks')
      .set({
        secret_ciphertext: encryptWebhookSecret(secret, encryptionKey, row.id, row.organization_id),
        updated_at: new Date(now.epochMilliseconds),
      })
      .where('id', '=', row.id)
      .execute()
    await auditWebhook(trx, ctx, 'webhook.secret_rotated', row)
    if (previous) {
      await trx
        .insertInto('webhook_secret_graces')
        .values({
          webhook_id: row.id,
          previous_secret_ciphertext: previous.secret_ciphertext,
          expires_at: graceEndsAt,
        })
        .execute()
      await auditWebhookSecretGrace(trx, 'webhook.secret_grace_started', row, attribution)
    }
    return { secret, graceEndsAt: graceEndsAt.toISOString() }
  })
}

export async function endWebhookSecretGrace(ctx: WebhookServiceContext, id: unknown) {
  await teamWriteTransaction(ctx.db.transaction(), async (trx) => {
    const row = await lockedWebhook(trx, ctx, id)
    await clearWebhookSecretGrace(trx, row, {
      ...auditActor(ctx.principal),
      requestId: ctx.requestId,
    })
  })
}

export async function deleteWebhook(ctx: WebhookServiceContext, id: unknown) {
  await teamWriteTransaction(ctx.db.transaction(), async (trx) => {
    const row = await lockedWebhook(trx, ctx, id)
    await clearWebhookSecretGrace(trx, row, {
      ...auditActor(ctx.principal),
      requestId: ctx.requestId,
    })
    await trx.deleteFrom('webhooks').where('id', '=', row.id).execute()
    await auditWebhook(trx, ctx, 'webhook.deleted', row)
  })
}

/** Metadata only: snapshots and signatures are deliberately absent. */
export async function listWebhookDeliveries(ctx: ServiceContext, id: unknown, after?: string) {
  await requireAdmin(ctx.db, ctx)
  if (!uuid(id)) throw missing()
  const endpoint = await ctx.db
    .selectFrom('webhooks')
    .where('destination_kind', '=', 'webhook')
    .select('id')
    .where('id', '=', id)
    .where('organization_id', '=', ctx.principal.organization.id)
    .executeTakeFirst()
  if (!endpoint) throw missing()
  if (after !== undefined && !uuid(after))
    throw new DomainError('invalid', 'invalid_cursor', 'after must be a UUID')
  let query = ctx.db
    .selectFrom('webhook_deliveries')
    .select([
      'id',
      'event_id',
      'event_type',
      'booking_id',
      'status',
      'attempts',
      'http_status',
      'last_error',
      'created_at',
      'last_attempt_at',
      'delivered_at',
    ])
    .where('webhook_id', '=', id)
    .where('organization_id', '=', ctx.principal.organization.id)
    .where('created_at', '>=', new Date(ctx.now().subtract({ hours: 24 * 30 }).epochMilliseconds))
    .orderBy('id', 'desc')
    .limit(51)
  if (after !== undefined) query = query.where('id', '<', after)
  const rows = await query.execute()
  const page = rows.slice(0, 50)
  return {
    data: page.map((row) => ({
      id: row.id,
      eventId: row.event_id,
      eventType: row.event_type,
      bookingId: row.booking_id,
      status: row.status,
      attempts: row.attempts,
      httpStatus: row.http_status,
      lastError: row.last_error,
      createdAt: row.created_at.toISOString(),
      lastAttemptAt: row.last_attempt_at?.toISOString() ?? null,
      deliveredAt: row.delivered_at?.toISOString() ?? null,
    })),
    nextAfter: rows.length > 50 ? (page.at(-1)?.id ?? null) : null,
  }
}
