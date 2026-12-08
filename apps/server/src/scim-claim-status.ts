import type { SignupPolicy } from '@hourmere/auth'
import type { Db } from '@hourmere/db'
import { sql } from 'kysely'
import { scimSignupAdmits } from './scim-user-write.ts'

const pageSize = 25

type ClaimStatus =
  | 'awaiting_member_confirmation'
  | 'role_ineligible'
  | 'awaiting_invitation_acceptance'
  | 'resolve_duplicate_invitations'
  | 'replace_invitation'
  | 'competing_directory_entries'
  | 'pending'
  | 'expired'
  | 'invalidated'
  | 'retired'
  | 'completed'
  | 'directory_inactive'

type ClaimStatusRow = {
  providerAvailable: boolean
  claim: {
    scimUserId: string
    claimId: string
    expectedAdmissionRevision: number
    expiresAt: string
    status: ClaimStatus
    relatedScimUserIds: string[]
  } | null
  renewableMailbox: string | null
}

export async function listScimClaimStatus(
  db: Db,
  scope: { organizationId: string; connectionId: string; providerId: string | null },
  cursor: string | undefined,
  options: {
    includeRenewalDetails: boolean
    signup: SignupPolicy | undefined
    protocols: readonly ('oidc' | 'saml')[]
  },
) {
  const { organizationId, connectionId, providerId } = scope
  const { rows } = await sql<ClaimStatusRow>`
    WITH read_clock AS MATERIALIZED (SELECT clock_timestamp() AS now),
    usable_domains AS MATERIALIZED (
      SELECT domain.name
      FROM sso_providers AS provider
      JOIN sso_provider_domains AS relation
        ON relation.organization_id = provider.organization_id AND relation.provider_id = provider.id
      JOIN sso_domains AS domain
        ON domain.organization_id = relation.organization_id AND domain.id = relation.domain_id
      CROSS JOIN read_clock
      WHERE provider.organization_id = ${organizationId}::uuid AND provider.id = ${providerId}::uuid
        AND provider.protocol = ANY(${options.protocols}::text[])
        AND provider.enabled AND provider.retired_at IS NULL
        AND domain.retired_at IS NULL AND domain.verified_at IS NOT NULL
        AND domain.last_check_outcome = 'positive' AND domain.verification_expires_at > read_clock.now
    ),
    page AS MATERIALIZED (
      SELECT entry.id AS user_id, entry.admission_revision, entry.active, entry.retired_at,
        entry.linked_user_id, lower(btrim(entry.work_email)) AS entry_mailbox,
        claim.id AS claim_id, lower(btrim(claim.work_email)) AS mailbox,
        claim.expires_at, claim.completed_at, claim.invalidated_at
      FROM (
        SELECT claim.*
        FROM scim_user_claims AS claim
        WHERE claim.organization_id = ${organizationId}::uuid
          AND claim.connection_id = ${connectionId}::uuid
          AND claim.purpose = 'sso_enrollment' AND claim.invitation_id IS NULL
          AND (${cursor ?? null}::uuid IS NULL OR claim.scim_user_id > ${cursor ?? null}::uuid)
          -- A newer claim of any purpose supersedes this enrollment claim.
          AND NOT EXISTS (
            SELECT 1 FROM scim_user_claims AS newer
            WHERE newer.organization_id = claim.organization_id
              AND newer.connection_id = claim.connection_id AND newer.scim_user_id = claim.scim_user_id
              AND (newer.created_at, newer.id) > (claim.created_at, claim.id)
          )
        ORDER BY claim.scim_user_id
        LIMIT ${pageSize + 1}
      ) AS claim
      JOIN scim_users AS entry
        ON entry.organization_id = claim.organization_id AND entry.connection_id = claim.connection_id
        AND entry.id = claim.scim_user_id
    ),
    summaries AS (
      SELECT page.*, rivals.ids, EXISTS (
        SELECT 1 FROM scim_membership_blocks AS block
        WHERE block.organization_id = ${organizationId}::uuid
          AND block.identity_email = page.mailbox AND block.cleared_at IS NULL
      ) AS blocked,
      teammate.role, teammate."emailVerified",
      invitations.count AS invitation_count, invitations.usable AS invitation_usable,
      page.expires_at <= read_clock.now AS expired
      FROM page
      CROSS JOIN read_clock
      CROSS JOIN LATERAL (
        SELECT ARRAY(
          SELECT rival.scim_user_id
          FROM scim_user_claims AS rival
          JOIN scim_users AS other
            ON other.organization_id = rival.organization_id AND other.connection_id = rival.connection_id
            AND other.id = rival.scim_user_id
          WHERE rival.organization_id = ${organizationId}::uuid
            AND rival.connection_id = ${connectionId}::uuid
            AND rival.scim_user_id <> page.user_id AND other.retired_at IS NULL
            AND rival.completed_at IS NULL AND rival.invalidated_at IS NULL
            AND rival.expires_at > read_clock.now AND lower(btrim(rival.work_email)) = page.mailbox
          ORDER BY rival.scim_user_id
          LIMIT 2
        ) AS ids
      ) AS rivals
      LEFT JOIN LATERAL (
        SELECT member.role, account."emailVerified"
        FROM auth.member AS member
        JOIN auth."user" AS account ON account.id = member."userId"
        WHERE member."organizationId" = ${organizationId}::uuid
          AND lower(btrim(account.email)) = page.mailbox
        ORDER BY member.id
        LIMIT 1
      ) AS teammate ON TRUE
      CROSS JOIN LATERAL (
        SELECT count(*) AS count, bool_and(invitation.role IS NOT DISTINCT FROM 'member' AND EXISTS (
          SELECT 1 FROM auth.member AS inviter
          WHERE inviter."organizationId" = ${organizationId}::uuid AND inviter."userId" = invitation."inviterId"
        )) AS usable
        FROM (
          SELECT invitation.role, invitation."inviterId" FROM auth.invitation AS invitation
          WHERE invitation."organizationId" = ${organizationId}::uuid
            AND invitation.status = 'pending' AND invitation."expiresAt" > read_clock.now
            AND lower(btrim(invitation.email)) = page.mailbox
          LIMIT 2
        ) AS invitation
      ) AS invitations
    ),
    status_rows AS (
      SELECT summaries.*,
        CASE
          WHEN retired_at IS NOT NULL THEN 'retired'
          WHEN invalidated_at IS NOT NULL THEN 'invalidated'
          WHEN completed_at IS NOT NULL THEN 'completed'
          WHEN NOT active THEN 'directory_inactive'
          WHEN expired THEN 'expired'
          WHEN cardinality(ids) > 0 THEN 'competing_directory_entries'
          WHEN role <> 'member' THEN 'role_ineligible'
          WHEN role = 'member' AND "emailVerified" AND NOT blocked THEN 'awaiting_member_confirmation'
          WHEN invitation_count > 1 THEN 'resolve_duplicate_invitations'
          WHEN invitation_count = 1 AND NOT invitation_usable THEN 'replace_invitation'
          WHEN invitation_count = 1 THEN 'awaiting_invitation_acceptance'
          ELSE 'pending'
        END AS status
      FROM summaries
    )
    SELECT EXISTS (SELECT 1 FROM usable_domains) AS "providerAvailable",
      CASE WHEN status_rows.user_id IS NOT NULL THEN jsonb_build_object(
        'scimUserId', user_id, 'claimId', claim_id, 'expectedAdmissionRevision', admission_revision,
        'expiresAt', expires_at, 'status', status, 'relatedScimUserIds',
        CASE WHEN status = 'competing_directory_entries' THEN ids ELSE '{}'::uuid[] END
      ) END AS claim,
      CASE WHEN status = 'expired' AND linked_user_id IS NULL AND mailbox = entry_mailbox
        AND cardinality(ids) = 0 AND NOT blocked AND EXISTS (
          SELECT 1 FROM usable_domains WHERE name = substring(mailbox FROM '[^@]+$')
        ) THEN mailbox END AS "renewableMailbox"
    FROM read_clock LEFT JOIN status_rows ON TRUE
    ORDER BY status_rows.user_id
  `.execute(db)

  const { includeRenewalDetails, signup } = options
  const items = rows.slice(0, pageSize).flatMap(({ claim, renewableMailbox }) => {
    if (!claim) return []
    const { claimId, expectedAdmissionRevision, ...summary } = claim
    const renewable = !!(signup && renewableMailbox && scimSignupAdmits(signup, renewableMailbox))
    return [
      {
        ...summary,
        expiresAt: new Date(summary.expiresAt).toISOString(),
        renewable,
        ...(renewable && includeRenewalDetails && { claimId, expectedAdmissionRevision }),
      },
    ]
  })
  return {
    items,
    nextCursor: rows.length > pageSize ? (items.at(-1)?.scimUserId ?? null) : null,
    providerAvailable: rows[0]?.providerAvailable === true,
  }
}
