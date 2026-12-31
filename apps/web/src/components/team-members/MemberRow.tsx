import { useRef } from 'react'
import type { ListedOrganizationMember, OrganizationMember } from '../../api/auth.ts'
import type { CustomTeamRole } from '../../api/custom-roles.ts'
import { useI18n } from '../../i18n/runtime.tsx'
import type { MessageKey } from '../../i18n/translate.ts'
import { useCustomRoleAssignment } from '../../pages/custom-roles/CustomRoleAssignment.tsx'
import type { RoleProofContext } from '../../pages/custom-roles/role-write.tsx'
import { SsoRecoveryNomination } from '../../pages/sso/SsoRecoveryEnrollment.tsx'
import { PATHS } from '../../paths.ts'
import { ActionMenu, type MenuAction } from '../ActionMenu.tsx'
import { UserContentMessage } from '../UserContent.tsx'
import { MemberSetup, MemberState, useSetupActions } from './MemberState.tsx'
import type { ManagedMembership, MemberHealth } from './member-readiness.ts'
import { mayRemoveMember } from './TeamMemberActions.tsx'
import { useTeamMemberRole } from './TeamMemberRole.tsx'
import './MemberRow.css'

const membershipBlockers: Record<ManagedMembership['blockers'][number], MessageKey> = {
  scim_suspension: 'Your identity provider suspended this membership.',
  local_suspension: 'A team administrator suspended this membership.',
  local_removal: 'A previous team removal is blocking readmission.',
}

export type CustomRoleAssignments = {
  roles: CustomTeamRole[]
  context: RoleProofContext
  reload: () => void
}

type RowAction = {
  disabled: boolean
  /** Receives the row's menu trigger, which takes the focus back afterwards. */
  onSelect: (trigger: HTMLButtonElement | null) => void
}

/** One joined member. Remount it when the team, the member or the signed-in role changes. */
export function MemberRow({
  organizationId,
  member,
  role,
  currentUserId,
  canManage,
  readiness,
  managedMembership,
  transferNote,
  disabled,
  customRoleAssignments,
  remove,
  leave,
  offerOwnership,
  nominate,
  nominating,
  onNominationClose,
  onRoleChanged,
  onRoleReviewChange,
  onCustomRoleReviewChange,
  onReload,
}: {
  organizationId: string
  member: ListedOrganizationMember
  role: string | null
  currentUserId: string | undefined
  canManage: boolean
  readiness: { status: 'loading' | 'error' | 'unavailable' | 'ready'; health?: MemberHealth }
  managedMembership: ManagedMembership | undefined
  transferNote: boolean
  /** Another review is open. */
  disabled: boolean
  customRoleAssignments: CustomRoleAssignments | null
  remove: RowAction
  leave: RowAction | null
  offerOwnership: RowAction | null
  nominate: RowAction | null
  nominating: boolean
  onNominationClose: () => void
  onRoleChanged: (member: OrganizationMember) => void
  onRoleReviewChange: (open: boolean) => void
  onCustomRoleReviewChange: (open: boolean) => void
  onReload: () => void
}) {
  const { t } = useI18n()
  const menuTrigger = useRef<HTMLButtonElement>(null)
  const own = member.userId === currentUserId
  const givenName = member.user.name.trim()
  const name = givenName || t('Unnamed team member')
  const labels: Record<string, string> = {
    owner: t('Owner'),
    admin: t('Admin'),
    member: t('Member'),
  }
  const blockers =
    managedMembership?.blockers.filter((blocker) => Object.hasOwn(membershipBlockers, blocker)) ??
    []
  const roleChange = useTeamMemberRole({
    organizationId,
    member,
    role,
    ...(currentUserId !== undefined && { currentUserId }),
    disabled,
    scimSuspended: blockers.includes('scim_suspension'),
    onReviewChange: onRoleReviewChange,
    onChanged: onRoleChanged,
    onReload,
    menuTrigger,
  })
  const customRole = useCustomRoleAssignment({
    assignments:
      role?.trim() === 'owner' && !own && member.role.trim() === 'member' && blockers.length === 0
        ? customRoleAssignments
        : null,
    member,
    disabled,
    onReviewChange: onCustomRoleReviewChange,
    menuTrigger,
  })
  const setupActions = useSetupActions()
  const actions: MenuAction[] = [
    ...(roleChange ? [roleChange.action] : []),
    ...(own ? setupActions : []),
    ...(canManage
      ? [
          {
            key: 'hosted-events',
            label: t('View hosted team events'),
            to: `${PATHS.eventTypes}?hostUserId=${encodeURIComponent(member.userId)}`,
          },
        ]
      : []),
    ...(customRole ? [customRole.action] : []),
    ...(offerOwnership
      ? [
          {
            key: 'offer-ownership',
            long: true,
            label: <UserContentMessage message="Offer ownership to {name}" values={{ name }} />,
            ...offerOwnership,
          },
        ]
      : []),
    ...(nominate
      ? [
          {
            key: 'nominate',
            long: true,
            label: (
              <UserContentMessage message="Nominate {name} for SSO recovery" values={{ name }} />
            ),
            ...nominate,
          },
        ]
      : []),
    ...(mayRemoveMember(member, role, currentUserId)
      ? [
          {
            key: 'remove',
            label: t('Remove member'),
            accessibleLabel: t('Remove member: {0}', { '0': name }),
            danger: true,
            ...remove,
          },
        ]
      : []),
    ...(leave ? [{ key: 'leave', label: t('Leave team'), danger: true, ...leave }] : []),
  ]
  const review = customRole?.review || nominating
  const hiddenReadiness = readiness.status === 'ready' && !own && !canManage
  const hasNotes =
    own ||
    hiddenReadiness ||
    transferNote ||
    blockers.length > 0 ||
    roleChange?.notes ||
    customRole?.notes

  return (
    <li className="row member-row">
      <div className="row-body">
        <div className="row-title">
          <span
            className="row-name user-content"
            dir="auto"
            title={name}
            data-l10n-value={givenName ? 'name' : undefined}
          >
            {name}
          </span>
          {own && <span className="badge badge-accent">{t('You')}</span>}
          <span className="badge user-content">
            {member.role
              .split(',')
              .map((value) => {
                const token = value.trim()
                return Object.hasOwn(labels, token) ? labels[token] : token
              })
              .join(', ')}
          </span>
          {managedMembership && (
            <span className="badge">{t('Managed by your identity provider')}</span>
          )}
        </div>
        {canManage && member.user.email && (
          <div className="row-meta">
            <span
              className="user-content"
              dir="ltr"
              title={member.user.email}
              data-l10n-value="identifier"
            >
              {member.user.email}
            </span>
          </div>
        )}
      </div>
      <MemberState
        health={readiness.health}
        status={readiness.status}
        own={own}
        canManage={canManage}
      />
      <div className="row-actions">
        {roleChange?.button}
        <ActionMenu name={name} actions={actions} triggerRef={menuTrigger} />
      </div>
      {hasNotes && (
        <div className="row-more">
          {hiddenReadiness && (
            <p className="row-note">
              {t('Only team owners and admins can view other members’ readiness.')}
            </p>
          )}
          {transferNote && (
            <p className="row-note">{t('Ownership transfer is not available yet.')}</p>
          )}
          {blockers.map((blocker) => (
            <p className="row-note" key={blocker}>
              {t(membershipBlockers[blocker])}
            </p>
          ))}
          {own && <MemberSetup />}
          {roleChange?.notes}
          {customRole?.notes}
        </div>
      )}
      {roleChange?.review}
      {review && (
        <div className="row-more">
          {customRole?.review}
          {nominating && (
            <SsoRecoveryNomination
              nominee={{ userId: member.userId, name }}
              onClose={onNominationClose}
            />
          )}
        </div>
      )}
    </li>
  )
}
