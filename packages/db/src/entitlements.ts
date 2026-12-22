import {
  type EffectiveEntitlements,
  type EntitlementContext,
  type EntitlementPolicy,
  type FeatureKey,
  featureKeys,
  isEntitlementPolicy,
  type LimitKey,
  resolveEntitlements,
} from '@hourmere/core/entitlements'
import type { Db } from './index.ts'

export class EntitlementDenied extends Error {
  readonly key: FeatureKey | LimitKey
  constructor(key: FeatureKey | LimitKey) {
    super('entitlement_denied')
    this.key = key
  }
}

export class EntitlementUnavailable extends Error {
  constructor() {
    super('service_unavailable')
  }
}

type Ceiling = (organizationId: string, personal: boolean) => EntitlementContext
// A Kysely root owns a dialect adapter shared by its transactions, including
// pinned connections. Keep deployment settings local to that server instance.
const settings = new WeakMap<object, () => Ceiling | undefined>()
function ceiling(db: Db) {
  return settings.get(db.getExecutor?.().adapter)?.()
}

export function configureEntitlements(db: Db, context?: Ceiling) {
  settings.set(db.getExecutor().adapter, () => context)
}

export function inheritEntitlements(db: Db, source: Db) {
  settings.set(db.getExecutor().adapter, () => ceiling(source))
  return db
}

export function cloudEnabled(db: Db) {
  return !!ceiling(db)
}

/** For service fixtures that have already satisfied all provider prerequisites. */
const openFeatures = Object.fromEntries(
  featureKeys.map((key) => [key, true]),
) as EntitlementContext['features']

export function enableCloudEntitlements(db: Db) {
  configureEntitlements(db, (_, personal) => ({
    mode: 'cloud',
    personal,
    origins: [],
    features: openFeatures,
  }))
}

const unassigned: EntitlementPolicy = { plan: null, overrides: {}, revision: 0 }

/** Read on the caller's connection, after locking the resource's organization. */
export async function readEntitlementPolicy(db: Db, organizationId: string) {
  try {
    const row = await db
      .selectFrom('organization_entitlements')
      .select(['plan', 'overrides', 'revision'])
      .where('organization_id', '=', organizationId)
      .executeTakeFirst()
    const policy = row ?? unassigned
    if (isEntitlementPolicy(policy)) return { status: 'known', policy } as const
  } catch {
    // Neither a failed read nor corrupt storage is a legacy organization.
  }
  return { status: 'unknown' } as const
}

/** Existing instance/protocol checks precede this additional admission guard.
 * Missing and cleared plans leave those checks as the only limits. */
export async function entitlements(
  db: Db,
  organizationId: string,
  options: { readOnly?: boolean; planOnly?: boolean } = {},
): Promise<EffectiveEntitlements | null> {
  const context = ceiling(db)
  if (!context) return null
  try {
    if (db.isTransaction && !options.readOnly) {
      await db
        .selectFrom('auth.organization')
        .select('id')
        .where('id', '=', organizationId)
        .forShare()
        .executeTakeFirstOrThrow()
    }
    const read = await readEntitlementPolicy(db, organizationId)
    if (read.status === 'unknown') throw new EntitlementUnavailable()
    if (!read.policy.plan) return null
    const personal = await db
      .selectFrom('personal_organizations')
      .select('organization_id')
      .where('organization_id', '=', organizationId)
      .executeTakeFirst()
    const instance = context(organizationId, !!personal)
    // Some legacy paths offer a fallback when a provider is switched off.
    // They enforce the instance separately, and only need additional plan restrictions.
    const effective = resolveEntitlements(
      options.planOnly ? { ...instance, features: openFeatures } : instance,
      read.policy,
    )
    if (effective.status === 'unknown') throw new EntitlementUnavailable()
    return effective
  } catch {
    throw new EntitlementUnavailable()
  }
}

async function checkAdmission(
  db: Db,
  organizationId: string,
  readOnly: boolean,
  keys: FeatureKey[],
  planOnly = false,
) {
  const effective = await entitlements(db, organizationId, { readOnly, planOnly })
  if (!effective) return null
  for (const key of keys) {
    if (!effective.features[key]) throw new EntitlementDenied(key)
  }
  const { count } = await db
    .selectFrom('auth.member')
    .select((eb) => eb.fn.countAll().as('count'))
    .where('organizationId', '=', organizationId)
    .executeTakeFirstOrThrow()
  if (Number(count) > effective.limits['team.members']) throw new EntitlementDenied('team.members')
  return effective
}

export function admission(db: Db, organizationId: string, ...keys: FeatureKey[]) {
  return checkAdmission(db, organizationId, false, keys)
}
export function readAdmission(db: Db, organizationId: string, ...keys: FeatureKey[]) {
  return checkAdmission(db, organizationId, true, keys)
}
export async function optionalAdmission(db: Db, organizationId: string, ...keys: FeatureKey[]) {
  try {
    return await admission(db, organizationId, ...keys)
  } catch (error) {
    if (error instanceof EntitlementDenied || error instanceof EntitlementUnavailable) return false
    throw error
  }
}

export function planAdmission(db: Db, organizationId: string, ...keys: FeatureKey[]) {
  return checkAdmission(db, organizationId, false, keys, true)
}
export function readPlanAdmission(db: Db, organizationId: string, ...keys: FeatureKey[]) {
  return checkAdmission(db, organizationId, true, keys, true)
}
