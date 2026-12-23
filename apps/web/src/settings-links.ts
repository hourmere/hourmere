import { matchPath } from 'react-router'
import { hasRecoveryNomination } from './pages/sso/recovery-nomination.ts'
import { PATHS } from './paths.ts'

// Only these public section names may travel through sign-in. SSO callbacks stay private.
const memberAnchors = new Set([
  '#team-members',
  '#team-members-heading',
  '#invite-member',
  '#pending-invitations-heading',
  '#custom-roles-heading',
  '#team-access-renewal-heading',
  '#team-custom-actions-heading',
])
export const enterpriseAnchors = new Set([
  '#enterprise-settings',
  '#scim-heading',
  '#scim-mappings-heading',
  '#scim-directory-heading',
  '#sso-member-heading',
  '#sso-settings-heading',
])
const spaceAnchors = new Set([
  '#team-details-heading',
  '#branding-heading',
  '#booking-domain-heading',
  '#embed-heading',
  '#integrations-heading',
])

export function settingsAnchor(hash: string) {
  return memberAnchors.has(hash) || enterpriseAnchors.has(hash) || spaceAnchors.has(hash)
}

// Resolve before mounting the shell so the space switcher can restore keyboard focus.
export function settingsRedirect(pathname: string, hash: string, personal: boolean) {
  if (personal) {
    if (matchPath(PATHS.teamMembers, pathname) || matchPath(PATHS.teamSettings, pathname))
      return PATHS.settings
    return
  }
  if (!matchPath(PATHS.settings, pathname) || !hash) return
  if (memberAnchors.has(hash)) return PATHS.teamMembers
  if (
    spaceAnchors.has(hash) ||
    enterpriseAnchors.has(hash) ||
    hasRecoveryNomination(hash) ||
    new URLSearchParams(hash.slice(1)).has('sso-link')
  )
    return PATHS.teamSettings
}
