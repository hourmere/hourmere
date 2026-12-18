import { isDeepStrictEqual } from 'node:util'
import { writeEntitlementPolicy } from '@hourmere/auth'
import {
  type EffectiveEntitlements,
  ENTITLEMENT_VERSION,
  type EntitlementContext,
  type EntitlementPolicy,
  resolveEntitlements,
  validEntitlementChange,
} from '@hourmere/core/entitlements'
import type { Db } from '@hourmere/db'
import { readEntitlementPolicy } from '@hourmere/db/entitlements'
import { workflowTemplateScope } from '@hourmere/workflows'
import { retireDeniedDomain } from './booking-domain-retirement.ts'
import type { Config } from './config.ts'
import { organizationEntitlementContext } from './entitlement-context.ts'
import { pauseDeniedAutomation } from './pause-denied-automation.ts'

export { readEntitlementPolicy }

const unassigned: EntitlementPolicy = { plan: null, overrides: {}, revision: 0 }

type Change =
  | { action: 'set'; plan: string; overrides: unknown }
  | { action: 'restrict'; overrides: unknown }
  | { action: 'clear' }

export type EntitlementOperation =
  | { action: 'show' }
  | { action: 'diff'; change: Change }
  | { action: 'write'; change: Change; expectedRevision: number; actor: string; reason: string }

export class EntitlementError extends Error {}

/** Resolve only the booking footer decision. No policy data crosses the public boundary. */
export function bookingAttribution(db: Db, config: Config) {
  if (config.HOURMERE_DEPLOYMENT !== 'cloud') return undefined
  return async (organizationId: string, connection = db) => {
    const read = await readEntitlementPolicy(connection, organizationId)
    if (read.status === 'unknown' || read.policy.plan === null) return false
    try {
      // Attribution is independent of routing. Never run the routing namespace probe here.
      const context = await organizationEntitlementContext(
        connection,
        config,
        false,
        organizationId,
      )
      const effective = resolveEntitlements(context, read.policy)
      return effective.status === 'known' && effective.features['branding.hideAttribution'] === true
    } catch {
      return false
    }
  }
}

function proposedPolicy(context: EntitlementContext, current: EntitlementPolicy, change: Change) {
  const revision = current.revision + 1
  if (change.action === 'clear') return { ...unassigned, revision }
  const plan = change.action === 'set' ? change.plan : current.plan
  const proposed = { plan, overrides: change.overrides, revision }
  if (plan === null || !validEntitlementChange(context, proposed)) {
    throw new EntitlementError('Invalid plan or overrides outside the plan or instance ceiling.')
  }
  if (change.action === 'set') return proposed

  // A patch may only tighten existing restrictions. An explicit set can replace them.
  if (!Object.keys(proposed.overrides).length) throw new EntitlementError('Empty restriction.')
  for (const [key, value] of Object.entries(proposed.overrides)) {
    const old = current.overrides[key as keyof typeof current.overrides]
    if (
      (typeof old === 'number' && typeof value === 'number' && value > old) ||
      (Array.isArray(old) && Array.isArray(value) && value.some((item) => !old.includes(item)))
    ) {
      throw new EntitlementError('Restriction would widen a previous override.')
    }
  }
  return { ...proposed, overrides: { ...current.overrides, ...proposed.overrides } }
}

function effectiveDiff(before: EffectiveEntitlements, after: EffectiveEntitlements) {
  const values = (policy: EffectiveEntitlements) => ({
    ...policy.features,
    ...policy.limits,
    'embed.origins': policy.origins,
  })
  const previous = values(before)
  const next = values(after)
  return Object.fromEntries(
    (Object.keys(next) as (keyof typeof next)[])
      .filter((key) => !isDeepStrictEqual(previous[key], next[key]))
      .map((key) => [key, { before: previous[key], after: next[key] }]),
  )
}

export async function operateEntitlements(
  db: Db,
  config: Config,
  routingRequested: boolean,
  organizationId: string,
  operation: EntitlementOperation,
) {
  return db.transaction().execute(async (trx) => {
    // A separate statement after the lock sees the winner of a concurrent first assignment.
    const query = trx.selectFrom('auth.organization').select('id').where('id', '=', organizationId)
    const org = await (operation.action === 'write'
      ? query.forUpdate()
      : query.forShare()
    ).executeTakeFirst()
    if (!org) throw new EntitlementError('Unknown organization.')
    const read = await readEntitlementPolicy(trx, org.id)
    if (read.status === 'unknown') throw new EntitlementError('Organization policy is unknown.')
    const current = read.policy
    if (operation.action === 'write' && operation.expectedRevision !== current.revision) {
      throw new EntitlementError('Stale revision. Show the organization policy again.')
    }
    const context = await organizationEntitlementContext(trx, config, routingRequested, org.id)
    if (context.mode === 'cloud' && context.features['mail.templates'])
      context.features['mail.templates'] = !!(await workflowTemplateScope(trx, org.id))
    const policy =
      operation.action === 'show' ? current : proposedPolicy(context, current, operation.change)
    const before = resolveEntitlements(context, operation.action === 'show' ? unassigned : current)
    const effective = resolveEntitlements(context, policy)
    if (before.status === 'unknown' || effective.status === 'unknown') {
      throw new EntitlementError('Effective entitlements are unknown.')
    }

    if (operation.action === 'write') {
      await writeEntitlementPolicy(trx, org.id, current, policy, operation)
      if (context.mode === 'cloud') {
        await retireDeniedDomain(trx, org.id, current, policy)
        await pauseDeniedAutomation(trx, org.id, current, policy)
      }
    }

    return {
      organizationId: org.id,
      mode: context.mode,
      personal: context.personal,
      version: ENTITLEMENT_VERSION,
      operation: operation.action,
      ...(operation.action !== 'show' && { previousPolicy: current }),
      policy,
      effective,
      diff: effectiveDiff(before, effective),
    }
  })
}
