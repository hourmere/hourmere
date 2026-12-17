import { createHash } from 'node:crypto'
import { brandContrast } from '@hourmere/core'
import type { Db } from '@hourmere/db'
import { auditActor, writeAuditEvent } from '@hourmere/db/audit'
import { admission, EntitlementUnavailable, entitlements } from '@hourmere/db/entitlements'
import { teamWriteTransaction } from '@hourmere/db/team-write'
import { sql } from 'kysely'
import sharp from 'sharp'
import { z } from 'zod'
import type { ServiceContext } from './context.ts'
import { DomainError } from './errors.ts'
import {
  allowsManagedTeamOperations,
  lockVersionedTeamWrite,
  type PhaseOneGrant,
} from './team-permission.ts'

export const BRAND_LOGO_MAX_BYTES = 512 * 1024
export const BRAND_LOGO_OUTPUT_MAX_BYTES = 64 * 1024
export const BrandingUpdateInput = z.strictObject({
  brandLogo: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .nullable()
    .optional(),
  brandPrimaryColor: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .nullable()
    .optional(),
})
export interface BrandingContext extends ServiceContext {
  prepareOrganizationWrite?: ((trx: Db) => Promise<void>) | undefined
}
const denied = () =>
  new DomainError(
    'forbidden',
    'insufficient_role',
    'Only the personal owner or team owners and admins can manage branding',
  )
const invalidLogo = () =>
  new DomainError(
    'invalid',
    'invalid_brand_logo',
    'Choose a non-animated PNG, JPEG or WebP image up to 2048 pixels on each side',
  )
const tooLarge = () =>
  new DomainError('invalid', 'brand_logo_too_large', 'The upload must be at most 512 KiB')

async function authorize(
  db: Db,
  ctx: ServiceContext,
  operation: PhaseOneGrant = 'branding.read',
  lock = false,
) {
  let query = db
    .selectFrom('auth.member as m')
    .innerJoin('auth.user as u', 'u.id', 'm.userId')
    .innerJoin('auth.organization as o', 'o.id', 'm.organizationId')
    .leftJoin('personal_organizations as p', 'p.organization_id', 'o.id')
    .leftJoin('team_member_authorizations as authorization', 'authorization.member_id', 'm.id')
    .select(['m.role', 'p.user_id', 'authorization.generation'])
    .where('m.organizationId', '=', ctx.principal.organization.id)
    .where('m.userId', '=', ctx.principal.user.id)
    .where('u.emailVerified', '=', true)
  if (lock) query = query.forShare('m')
  const row = await query.executeTakeFirst()
  const roles = row?.role.split(',').map((role) => role.trim()) ?? []
  if (
    !row ||
    (row.user_id
      ? row.user_id !== ctx.principal.user.id || !roles.includes('owner')
      : !(await allowsManagedTeamOperations(
          db,
          ctx.principal,
          [operation],
          roles.some((role) => role === 'owner' || role === 'admin'),
          row.generation,
        )))
  )
    throw denied()
}
function view(row: { brand_logo: string | null; brand_primary_color: string | null }) {
  return {
    brandLogo: row.brand_logo,
    brandPrimaryColor: row.brand_primary_color,
    ...(row.brand_primary_color
      ? brandContrast(row.brand_primary_color)
      : { buttonTextColor: null, backgroundContrast: null, buttonTextContrast: null }),
  }
}
async function read(db: Db, organizationId: string) {
  const row = await db
    .selectFrom('organization_branding')
    .select(['brand_logo', 'brand_primary_color'])
    .where('organization_id', '=', organizationId)
    .executeTakeFirst()
  return view(row ?? { brand_logo: null, brand_primary_color: null })
}
// Resolve the preview only after authorization and outside any write transaction.
async function preview(ctx: ServiceContext, brand: ReturnType<typeof view>) {
  const hideAttribution = await ctx.hideBookingAttribution?.(ctx.principal.organization.id)
  return { ...brand, hideAttribution: hideAttribution === true }
}

export async function getBranding(ctx: ServiceContext) {
  const brand = await authorizedRead(ctx, (db) => read(db, ctx.principal.organization.id))
  return preview(ctx, brand)
}

async function authorizedRead<T>(ctx: ServiceContext, action: (db: Db) => Promise<T>) {
  const readAuthorized = async (db: Db) => {
    await authorize(db, ctx)
    return action(db)
  }
  if (!ctx.principal.customRoleAuthorization?.credential) return readAuthorized(ctx.db)
  return ctx.db.transaction().setIsolationLevel('repeatable read').execute(readAuthorized)
}
/** Records which settings changed and how; never the image, its hash or the colour. */
async function auditBranding(
  ctx: BrandingContext,
  trx: Db,
  details: { logo?: 'uploaded' | 'selected' | 'removed'; primaryColor?: 'set' | 'cleared' },
) {
  await writeAuditEvent(trx, {
    organizationId: ctx.principal.organization.id,
    ...auditActor(ctx.principal),
    action: 'organization.branding_updated',
    targetType: 'organization',
    targetId: ctx.principal.organization.id,
    details,
    requestId: ctx.requestId,
  })
}
async function write<T>(
  ctx: BrandingContext,
  operation: PhaseOneGrant,
  action: (trx: Db) => Promise<T>,
) {
  return teamWriteTransaction(ctx.db.transaction(), async (trx) => {
    await ctx.prepareOrganizationWrite?.(trx)
    // Reject non-admin callers before they can contend with booking writes.
    if (ctx.principal.kind !== 'session' || !ctx.authorizeOrganizationWrite)
      await authorize(trx, ctx, operation)
    const user = await trx
      .selectFrom('auth.user')
      .select('id')
      .where('id', '=', ctx.principal.user.id)
      .where('emailVerified', '=', true)
      .forShare()
      .executeTakeFirst()
    if (!user) throw denied()
    const org = await trx
      .selectFrom('auth.organization')
      .select('id')
      .where('id', '=', ctx.principal.organization.id)
      .forUpdate()
      .executeTakeFirst()
    if (!org) throw denied()
    await ctx.authorizeOrganizationWrite?.(trx, org.id)
    await lockVersionedTeamWrite(trx, ctx.principal, () => ctx.now().epochMilliseconds)
    await authorize(trx, ctx, operation, true)
    return action(trx)
  })
}
export async function setBranding(ctx: BrandingContext, input: unknown) {
  const parsed = BrandingUpdateInput.safeParse(input)
  if (!parsed.success)
    throw new DomainError(
      'invalid',
      'invalid_brand_color',
      'Use a primary colour in #RRGGBB format and a valid uploaded logo reference',
    )
  const brand = await write(ctx, 'branding.update', async (trx) => {
    const org = ctx.principal.organization.id
    const { brandLogo, brandPrimaryColor } = parsed.data
    if (
      brandLogo &&
      !(await trx
        .selectFrom('organization_brand_logos')
        .select('hash')
        .where('organization_id', '=', org)
        .where('hash', '=', brandLogo)
        .executeTakeFirst())
    )
      throw new DomainError('not_found', 'brand_logo_not_found')
    if (brandLogo || brandPrimaryColor) await admission(trx, org, 'branding')
    if (brandLogo !== undefined || brandPrimaryColor !== undefined) {
      const changes = {
        ...(brandLogo !== undefined ? { brand_logo: brandLogo } : {}),
        ...(brandPrimaryColor !== undefined
          ? { brand_primary_color: brandPrimaryColor?.toUpperCase() ?? null }
          : {}),
      }
      await trx
        .insertInto('organization_branding')
        .values({ organization_id: org, ...changes })
        .onConflict((oc) => oc.column('organization_id').doUpdateSet(changes))
        .execute()
    }
    if (brandLogo === null)
      await trx.deleteFrom('organization_brand_logos').where('organization_id', '=', org).execute()
    // An empty update changes nothing and records nothing.
    if (brandLogo !== undefined || brandPrimaryColor !== undefined)
      await auditBranding(ctx, trx, {
        ...(brandLogo !== undefined ? { logo: brandLogo === null ? 'removed' : 'selected' } : {}),
        ...(brandPrimaryColor !== undefined
          ? { primaryColor: brandPrimaryColor === null ? 'cleared' : 'set' }
          : {}),
      })
    return read(trx, org)
  })
  return preview(ctx, brand)
}
/** Decode pixels and re-encode: metadata and appended HTML/scripts never survive. */
export async function normalizeBrandLogo(data: Buffer, contentType: string) {
  if (data.length > BRAND_LOGO_MAX_BYTES) throw tooLarge()
  const formats: Record<string, string> = {
    'image/png': 'png',
    'image/jpeg': 'jpeg',
    'image/webp': 'webp',
  }
  const format = formats[contentType.toLowerCase()]
  if (!format || data.length === 0) throw invalidLogo()
  try {
    // libvips reports APNG as a single PNG, so inspect its framed chunk table explicitly.
    if (format === 'png') {
      for (let offset = 8; offset + 12 <= data.length; ) {
        const length = data.readUInt32BE(offset)
        if (length > data.length - offset - 12) throw invalidLogo()
        const chunk = data.toString('ascii', offset + 4, offset + 8)
        if (chunk === 'acTL') throw invalidLogo()
        if (chunk === 'IEND') break
        offset += length + 12
      }
    }
    const image = sharp(data, { limitInputPixels: 2048 * 2048, failOn: 'warning', animated: true })
    const metadata = await image.metadata()
    if (
      metadata.format !== format ||
      !metadata.width ||
      !metadata.height ||
      metadata.width > 2048 ||
      metadata.height > 2048 ||
      (metadata.pages ?? 1) !== 1
    )
      throw invalidLogo()
    // Progressively reduce dimensions to bound even noisy images without discarding transparency.
    for (let size = 512; size >= 32; size = Math.floor(size / 2)) {
      const normalized = await image
        .clone()
        .rotate()
        .resize({ width: size, height: size, fit: 'inside', withoutEnlargement: true })
        .png({ compressionLevel: 9 })
        .toBuffer()
      if (normalized.length <= BRAND_LOGO_OUTPUT_MAX_BYTES) return normalized
    }
    throw tooLarge()
  } catch (error) {
    if (error instanceof DomainError) throw error
    throw invalidLogo()
  }
}
export async function uploadBrandLogo(ctx: BrandingContext, data: Buffer, contentType: string) {
  await authorize(ctx.db, ctx, 'branding.upload_logo')
  const normalized = await normalizeBrandLogo(data, contentType)
  const hash = createHash('sha256').update(normalized).digest('hex')
  const brand = await write(ctx, 'branding.upload_logo', async (trx) => {
    const org = ctx.principal.organization.id
    await admission(trx, org, 'branding')
    await trx
      .insertInto('organization_brand_logos')
      .values({ organization_id: org, hash, data: normalized })
      .onConflict((oc) => oc.column('organization_id').doUpdateSet({ hash, data: normalized }))
      .execute()
    await trx
      .insertInto('organization_branding')
      .values({ organization_id: org, brand_logo: hash })
      .onConflict((oc) => oc.column('organization_id').doUpdateSet({ brand_logo: hash }))
      .execute()
    await auditBranding(ctx, trx, { logo: 'uploaded' })
    return read(trx, org)
  })
  return preview(ctx, brand)
}
export async function getBrandLogo(ctx: ServiceContext, hash: string) {
  const row = await authorizedRead(ctx, (db) =>
    db
      .selectFrom('organization_brand_logos')
      .select('data')
      .where('organization_id', '=', ctx.principal.organization.id)
      .where('hash', '=', hash)
      .executeTakeFirst(),
  )
  if (!row) throw new DomainError('not_found', 'brand_logo_not_found')
  return normalizeBrandLogo(row.data, 'image/png')
}

/** Public presentation only: callers must resolve an authorized public entity first. */
export interface PublicBranding {
  name: string
  primaryColor: string | null
  /** Deprecated compatibility field. Public images are served through logoUrl. */
  logoDataUrl: null
  logoUrl: string | null
}

function publicPrimaryColor(color: string | null): string | null {
  return color && /^#[0-9a-fA-F]{6}$/.test(color) && brandContrast(color).buttonTextContrast >= 4.5
    ? color.toUpperCase()
    : null
}

// On a policy outage keep baseline notices and management links usable.
async function displayBranding(db: Db, organizationId: string) {
  try {
    return (await entitlements(db, organizationId, { readOnly: true }))?.features.branding ?? true
  } catch (error) {
    if (error instanceof EntitlementUnavailable) return false
    throw error
  }
}

/** The public palette for consumers that do not use or decode the space's logo. */
export async function getPublicBrandPrimaryColor(db: Db, organizationId: string) {
  if (!(await displayBranding(db, organizationId))) return null
  const row = await db
    .selectFrom('organization_branding')
    .select('brand_primary_color')
    .where('organization_id', '=', organizationId)
    .executeTakeFirst()
  return publicPrimaryColor(row?.brand_primary_color ?? null)
}

// Recovery alone must not restore a personal page or a previously shared logo URL.
export function personalPagePublished(user: 'p.user_id' | 'po.user_id') {
  const id = sql.ref(user)
  return sql<boolean>`NOT EXISTS (
    SELECT FROM deletion_work w WHERE w.kind='profile_unpublished' AND w.target_id=${id}::text
  ) OR EXISTS (
    SELECT FROM personal_organizations space JOIN event_types e ON e.organization_id=space.organization_id
    WHERE space.user_id=${id} AND e.is_active AND e.deleted_at IS NULL AND NOT e.is_hidden
  )`
}

// The team directory and its logo stay unpublished until an owner republishes a listing.
export function teamPagePublished() {
  return sql<boolean>`(NOT EXISTS (
    SELECT FROM deletion_work w WHERE w.kind='team_unpublished' AND w.target_id=o.id::text
  ) OR EXISTS (
    SELECT FROM event_types e WHERE e.organization_id=o.id AND e.is_active
      AND e.deleted_at IS NULL AND NOT e.is_hidden AND e.owner_user_id IS NULL
  ))`
}

async function readBranding(db: Db, organizationId: string) {
  if (!(await displayBranding(db, organizationId))) return undefined
  const row = await db
    .selectFrom('organization_branding as b')
    .innerJoin('auth.organization as o', 'o.id', 'b.organization_id')
    .leftJoin('organization_brand_logos as l', (join) =>
      join
        .onRef('l.organization_id', '=', 'b.organization_id')
        .onRef('l.hash', '=', 'b.brand_logo'),
    )
    .leftJoin('personal_organizations as po', 'po.organization_id', 'o.id')
    .leftJoin('auth.user as u', 'u.id', 'po.user_id')
    .leftJoin('profiles as p', 'p.user_id', 'po.user_id')
    .select([
      'o.name',
      'b.brand_primary_color',
      'l.data',
      'po.user_id as personal_user_id',
      'u.name as user_name',
      'p.handle',
    ])
    .where(
      sql<boolean>`NOT EXISTS (SELECT FROM deletion_barriers WHERE scope='organization' AND subject_id=b.organization_id::text)`,
    )
    .where(sql<boolean>`(${personalPagePublished('po.user_id')})`)
    .where(teamPagePublished())
    .where('b.organization_id', '=', organizationId)
    .executeTakeFirst()
  if (!row) return undefined
  const primaryColor = publicPrimaryColor(row.brand_primary_color)
  // Legacy PNG rows are normalized on read, without a blocking rewrite or changing saved references.
  let logo: Buffer | undefined
  if (row.data) {
    try {
      logo = await normalizeBrandLogo(row.data, 'image/png')
    } catch {
      /* Corrupt images are omitted. */
    }
  }
  // Never expose a personal space's internal name (which may be an email prefix).
  const name = row.personal_user_id ? row.user_name?.trim() || row.handle || '' : row.name
  return primaryColor || logo ? { name, primaryColor, logo } : undefined
}

export async function getPublicBranding(
  db: Db,
  organizationId: string,
): Promise<PublicBranding | undefined> {
  const brand = await readBranding(db, organizationId)
  if (!brand) return undefined
  const hash = brand.logo ? createHash('sha256').update(brand.logo).digest('hex') : null
  return {
    name: brand.name,
    primaryColor: brand.primaryColor,
    logoDataUrl: null,
    logoUrl: hash
      ? `/api/v1/public/branding/${encodeURIComponent(organizationId)}/logo/${hash}`
      : null,
  }
}

/** Email transports keep a small CID attachment; never fetch a public or remote URL. */
export async function getEmailBranding(db: Db, organizationId: string) {
  const brand = await readBranding(db, organizationId)
  return brand
    ? {
        name: brand.name,
        primaryColor: brand.primaryColor,
        logoDataUrl: brand.logo ? `data:image/png;base64,${brand.logo.toString('base64')}` : null,
      }
    : undefined
}

/** Hashes are content identities, not capabilities: both organization and selected image must match. */
export async function getPublicBrandLogo(db: Db, organizationId: string, hash: string) {
  const brand = await readBranding(db, organizationId)
  if (!brand?.logo || createHash('sha256').update(brand.logo).digest('hex') !== hash)
    throw new DomainError('not_found', 'brand_logo_not_found')
  return brand.logo
}
