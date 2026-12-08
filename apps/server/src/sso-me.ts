import { z } from '@hono/zod-openapi'
import {
  checkTeamManagementAccess,
  independentSignInSources,
  type Principal,
  TeamManagementError,
} from '@hourmere/auth'
import { parse } from 'hono/utils/cookie'
import { sql } from 'kysely'
import { samlLinkRecoveryAvailable, scimClaimProtocols, ssoRetained } from './sso.ts'
import { bindingCookieName, browserBindingDigest } from './sso-mailbox-proof.ts'
import { LINK_SSO_ACCOUNT, OIDC_COMPLETE_LINK, OIDC_COMPLETE_SCIM_CLAIM } from './sso-oidc-link.ts'
import {
  samlCompleteLinkOperation,
  samlCompleteScimClaimOperation,
  samlLinkOperation,
  samlScimClaimOperation,
} from './sso-saml-state.ts'
import { liveBrowserProofs, type SsoTeamReadDeps, type TeamReadPolicy } from './sso-team-reads.ts'

export const MeSso = z
  .object({
    requireSso: z.boolean(),
    scimClaimManagement: z.literal(true).optional().openapi({
      description: 'Directory claim settings are enabled and available to this team manager.',
    }),
    scimClaimProviderId: z.uuid().optional().openapi({
      description:
        'The bound SSO provider available for explicit directory attachment to an eligible team member. This field does not depend on whether a matching claim exists.',
    }),
    providers: z.array(
      z.object({
        id: z.uuid(),
        revision: z.int().positive(),
        displayName: z.string(),
        protocol: z.literal('saml').optional(),
      }),
    ),
    attempts: z.array(
      z.object({
        id: z.uuid(),
        providerId: z.uuid().nullable(),
        phase: z.string().openapi({
          description: 'Current phases are fresh_proof, authorization and completion.',
        }),
        mailboxProven: z.boolean(),
        expiresAt: z.iso.datetime(),
        scimEnrollment: z.literal(true).optional(),
      }),
    ),
    links: z.array(
      z.object({
        id: z.uuid(),
        providerId: z.uuid(),
        generation: z.int().positive(),
        protocol: z.literal('saml').optional(),
      }),
    ),
    proofs: z.array(z.object({ providerId: z.uuid(), expiresAt: z.iso.datetime() })),
  })
  .openapi('MeSso', {
    description: 'The caller’s own SSO status in the active team, when available to this session.',
  })

/** The enrollment projection excludes other members' attempts, links and proofs. */
export async function readSsoMe(
  { capabilities, db }: SsoTeamReadDeps,
  principal: Principal,
  headers: Headers,
  publicUrl: string,
  policy: TeamReadPolicy | null,
  /** While every protocol's setting is off: whether the team has stored SSO state. */
  stored = false,
): Promise<z.infer<typeof MeSso> | undefined> {
  // While every protocol's setting is off, only a team with stored SSO state has a summary:
  // its members keep their links and its administrators the trust-reducing views.
  const on = capabilities.ssoOidcEnabled || capabilities.ssoSamlEnabled
  if (
    !(on || (ssoRetained(capabilities) && stored)) ||
    principal.kind !== 'session' ||
    principal.organization.personal ||
    headers.has('authorization')
  )
    return
  const cookieName = bindingCookieName(publicUrl)
  const binding = browserBindingDigest(parse(headers.get('cookie') ?? '', cookieName)[cookieName])
  const claimProtocols =
    capabilities.scimResourcesEnabled === true ? scimClaimProtocols(capabilities) : []
  const samlClaimsEnabled = claimProtocols.includes('saml')
  type Summary = z.infer<typeof MeSso>
  const { rows } = await sql<
    Summary & {
      scimClaimManagement: true | null
      scimClaimProviderId: string | null
    }
  >`
    WITH caller AS (
      SELECT m."userId" AS user_id, m."organizationId" AS organization_id,
        s.id AS session_id, s.sign_in_source, m.role, u."emailVerified" AS verified,
        statement_timestamp() AS observed_at
      FROM auth.session s
      JOIN auth.member m ON m."userId" = s."userId"
        AND m."organizationId"::text = lower(s."activeOrganizationId")
      JOIN auth."user" u ON u.id = m."userId"
      WHERE s.id = ${principal.sessionId}::uuid AND m."userId" = ${principal.user.id}::uuid
        AND m."organizationId" = ${principal.organization.id}::uuid
        AND s."expiresAt" > statement_timestamp()
        AND (NOT ${policy?.require_sso ?? false}::boolean OR u."emailVerified")
    ), directory AS (
      SELECT sc.id AS connection_id, sc.sso_provider_id
      FROM caller c
      JOIN scim_connections sc ON sc.organization_id = c.organization_id
      WHERE c.verified AND (
        ${claimProtocols.length > 0}::boolean OR (
          ${capabilities.scimSamlClaimEnabled === true}::boolean AND EXISTS (
            SELECT FROM sso_providers p
            WHERE p.id = sc.sso_provider_id AND p.organization_id = c.organization_id
              AND p.protocol = 'saml'
          )
        )
      )
    ), member_provider AS (
      SELECT p.id
      FROM caller c
      JOIN directory d ON c.role = 'member'
      JOIN sso_providers p ON p.id = d.sso_provider_id AND p.organization_id = c.organization_id
      WHERE p.protocol = ANY(${claimProtocols}::text[]) AND p.enabled AND p.retired_at IS NULL
        AND c.sign_in_source = ANY(${independentSignInSources}::text[])
        AND NOT EXISTS (
          SELECT FROM scim_users u
          WHERE u.organization_id = c.organization_id AND u.connection_id = d.connection_id
            AND u.linked_user_id = c.user_id AND u.retired_at IS NULL
        )
        AND NOT EXISTS (
          SELECT FROM sso_identity_links l
          WHERE l.organization_id = c.organization_id AND l.provider_id = p.id
            AND l.user_id = c.user_id AND l.retired_at IS NULL
        )
    )
    SELECT ${policy?.require_sso ?? false}::boolean AS "requireSso",
      CASE WHEN EXISTS (SELECT FROM directory)
        AND regexp_split_to_array(btrim(c.role), '\\s*,\\s*') && ARRAY['owner', 'admin']
        THEN true END AS "scimClaimManagement",
      (SELECT id FROM member_provider) AS "scimClaimProviderId",
      to_json(ARRAY(
        SELECT json_strip_nulls(json_build_object(
          'id', p.id, 'revision', p.revision, 'displayName', p.display_name,
          'protocol', CASE WHEN p.protocol = 'saml' THEN 'saml' END
        ))
        FROM sso_providers p
        WHERE p.organization_id = c.organization_id
          AND p.enabled AND p.retired_at IS NULL
          AND ((p.protocol = 'oidc' AND ${capabilities.ssoOidcEnabled}::boolean)
            OR (p.protocol = 'saml' AND ${capabilities.ssoSamlEnabled}::boolean))
        ORDER BY p.id
      )) AS providers,
      to_json(ARRAY(
        SELECT jsonb_build_object(
          'id', a.id, 'providerId', a.provider_id,
          'phase', CASE
            WHEN a.kind = 'fresh_proof' THEN 'fresh_proof'
            WHEN a.operation IN (${OIDC_COMPLETE_LINK}, ${OIDC_COMPLETE_SCIM_CLAIM},
              ${samlCompleteLinkOperation}, ${samlCompleteScimClaimOperation}) THEN 'completion'
            ELSE 'authorization'
          END,
          'mailboxProven', a.kind = 'link' OR a.mailbox_proven_at IS NOT NULL,
          'expiresAt', a.expires_at
        ) || CASE WHEN a.operation IN (${OIDC_COMPLETE_SCIM_CLAIM}, ${samlCompleteScimClaimOperation})
          THEN '{"scimEnrollment":true}'::jsonb ELSE '{}'::jsonb END
        FROM sso_attempts a
        LEFT JOIN sso_providers p ON p.id = a.provider_id
        WHERE a.organization_id = c.organization_id AND a.user_id = c.user_id
          AND a.session_id = c.session_id AND a.browser_binding_digest = ${binding}
          AND a.consumed_at IS NULL AND a.expires_at > c.observed_at
          AND (a.mailbox_proven_at IS NULL OR a.mailbox_proof_expires_at > c.observed_at)
          AND (
            (a.kind = 'fresh_proof' AND (
              (a.operation = ${LINK_SSO_ACCOUNT} AND ${capabilities.ssoOidcEnabled}::boolean)
              OR (a.operation = ${samlLinkOperation} AND ${capabilities.ssoSamlEnabled}::boolean)
              OR (a.operation = ${samlScimClaimOperation} AND ${samlClaimsEnabled}::boolean)
            )) OR (a.kind = 'link' AND p.organization_id = c.organization_id
              AND p.enabled AND p.retired_at IS NULL AND p.revision = a.provider_revision
              AND (
                (p.protocol = 'oidc' AND ${capabilities.ssoOidcEnabled}::boolean
                  AND (a.operation IN (${LINK_SSO_ACCOUNT}, ${OIDC_COMPLETE_LINK})
                    OR (a.operation = ${OIDC_COMPLETE_SCIM_CLAIM}
                      AND a.provider_id = (SELECT id FROM member_provider))))
                OR (p.protocol = 'saml' AND ${capabilities.ssoSamlEnabled}::boolean
                  AND (a.operation IN (${samlLinkOperation}, ${samlCompleteLinkOperation})
                    OR (${samlClaimsEnabled}::boolean
                      AND a.operation IN (${samlScimClaimOperation}, ${samlCompleteScimClaimOperation})
                      AND a.provider_id = (SELECT id FROM member_provider))))
              ))
          )
        ORDER BY a.id
      )) AS attempts,
      to_json(ARRAY(
        SELECT jsonb_build_object('id', l.id, 'providerId', l.provider_id, 'generation', l.generation)
          || CASE WHEN p.protocol = 'saml' THEN '{"protocol":"saml"}'::jsonb ELSE '{}'::jsonb END
        FROM sso_identity_links l
        JOIN sso_providers p ON p.id = l.provider_id AND p.organization_id = l.organization_id
        WHERE l.user_id = c.user_id AND l.organization_id = c.organization_id
          AND l.retired_at IS NULL AND p.retired_at IS NULL
          AND (p.protocol = 'oidc' OR (p.protocol = 'saml' AND ${samlLinkRecoveryAvailable(capabilities)}::boolean))
        ORDER BY l.id
      )) AS links,
      to_json(ARRAY(
        SELECT json_build_object('providerId', proof.provider_id, 'expiresAt', proof.expires_at)
        FROM (${liveBrowserProofs(principal, principal.organization.id, policy?.trust_generation ?? 1, capabilities)}) proof
        ORDER BY proof.id
      )) AS proofs
    FROM caller c
  `.execute(db)
  const row = rows[0]
  if (!row) return
  const { scimClaimManagement, scimClaimProviderId, ...summary } = row
  let canManageClaims = scimClaimManagement === true
  if (canManageClaims) {
    try {
      await checkTeamManagementAccess(db, principal, principal.organization.id, false, {
        expectedOrganizationId: principal.organization.id,
        allowPersonal: false,
      })
    } catch (error) {
      if (!(error instanceof TeamManagementError)) throw error
      canManageClaims = false
    }
  }
  return {
    ...summary,
    ...(canManageClaims && { scimClaimManagement: true as const }),
    ...(scimClaimProviderId && { scimClaimProviderId }),
    attempts: summary.attempts.map((a) => ({
      ...a,
      expiresAt: new Date(a.expiresAt).toISOString(),
    })),
    proofs: summary.proofs.map((p) => ({ ...p, expiresAt: new Date(p.expiresAt).toISOString() })),
  }
}
