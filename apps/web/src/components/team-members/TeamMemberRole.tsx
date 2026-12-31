import { type RefObject, useEffect, useId, useRef, useState } from 'react'
import type { ListedOrganizationMember, OrganizationMember } from '../../api/auth.ts'
import {
  errorMessage,
  isEntitlementDenied,
  isOrganizationContextChanged,
  RequestError,
} from '../../api/errors.ts'
import { changeTeamMemberRole, type ManageableTeamRole } from '../../api/team-roles.ts'
import { useI18n } from '../../i18n/runtime.tsx'
import type { MenuAction } from '../ActionMenu.tsx'
import { BreakableText } from '../BreakableText.tsx'
import { UserContentMessage } from '../UserContent.tsx'
import { MemberReviewDialog } from './MemberReviewDialog.tsx'
import './TeamMemberRole.css'

function knownRoles(role: string | null) {
  const roles = role?.split(',').map((value) => value.trim()) ?? []
  return roles.length && roles.every((value) => ['owner', 'admin', 'member'].includes(value))
    ? roles
    : []
}

type RoleChangeProps = {
  organizationId: string
  member: ListedOrganizationMember
  role: string | null
  currentUserId?: string
  disabled?: boolean
  scimSuspended?: boolean
  onChanged: (member: OrganizationMember) => void
  onReload: () => void
  onReviewChange?: (open: boolean) => void
  /** Takes the focus back where a narrow row offers the change only in its menu. */
  menuTrigger: RefObject<HTMLButtonElement | null>
}

const SCIM_PROMOTION_BLOCKED =
  'Restore this membership in your identity provider before making this member an admin.'

export function RoleManagementNotice({
  ownershipTransferEnabled = false,
}: {
  ownershipTransferEnabled?: boolean
}) {
  const { t } = useI18n()
  return (
    <div className="hint team-role-limits">
      <p>{t('Only owners can add or remove admins.')}</p>
      {ownershipTransferEnabled && (
        <p>
          {t(
            'Owner roles change only through a confirmed transfer. The team must retain at least one owner.',
          )}
        </p>
      )}
    </div>
  )
}

/** Exact known tokens support legacy memberships without exposing owner controls. */
function nextRoleFor(props: RoleChangeProps): ManageableTeamRole | null {
  const actor = knownRoles(props.role)
  const target = knownRoles(props.member.role)
  if (
    !props.currentUserId ||
    props.member.organizationId.toLowerCase() !== props.organizationId.toLowerCase() ||
    props.currentUserId.toLowerCase() === props.member.userId.toLowerCase() ||
    !actor.includes('owner') ||
    !target.length ||
    target.includes('owner')
  )
    return null
  return target.includes('admin') ? 'member' : 'admin'
}

function requiresReload(error: unknown) {
  return (
    error instanceof RequestError &&
    (error.status === 401 ||
      error.status === 403 ||
      error.status === 409 ||
      error.code === 'MEMBER_NOT_FOUND' ||
      error.code === 'MEMBER_DOES_NOT_EXIST' ||
      error.code === 'ROLE_CHANGE_UNCONFIRMED' ||
      error.code === 'member_departure_owner_required')
  )
}

function RoleChangeError({ error, onReload }: { error: unknown; onReload: () => void }) {
  const { t, ui } = useI18n()
  const request = error instanceof RequestError ? error : undefined
  let message = ui(errorMessage(error))
  if (request?.code === 'scim_managed_resource') message = t(SCIM_PROMOTION_BLOCKED)
  else if (request?.code === 'member_departure_owner_required')
    message = t(
      'The team must retain at least one owner. Ownership transfer is not available here.',
    )
  else if (request?.code === 'sso_recovery_required')
    message = t('This team must retain at least one recovery owner while SSO is enforced.')
  else if (isOrganizationContextChanged(error))
    message = t('Your team context changed. Reload before making changes.')
  else if (request?.status === 403 && !isEntitlementDenied(request))
    message = t(
      'This role change was denied. Your permission or this member’s team membership may have changed. Reload to check.',
    )
  else if (
    request?.status === 404 &&
    (request.code === 'MEMBER_NOT_FOUND' || request.code === 'MEMBER_DOES_NOT_EXIST')
  )
    message = t('This person is no longer a member of this team. Reload the member list.')
  else if (request?.status === 409)
    message = t(
      'This role change conflicts with the current team state. Reload before trying again.',
    )
  else if (request?.code === 'ROLE_CHANGE_UNCONFIRMED')
    message = t(
      'Could not confirm the role change. Reload to check this person’s current role before trying again.',
    )
  return (
    <div role="alert" className="alert alert-error">
      <p>{message}</p>
      {requiresReload(error) && (
        <button type="button" className="button button-small" onClick={onReload}>
          {t('Reload team')}
        </button>
      )}
    </div>
  )
}

/**
 * One member's role change, in the parts a list row places separately. The parts are absent when
 * the signed-in member may not change this role. Remount the row when either identity changes.
 */
export function useTeamMemberRole(props: RoleChangeProps) {
  const {
    organizationId,
    member,
    disabled = false,
    scimSuspended = false,
    onChanged,
    onReload,
    onReviewChange,
    menuTrigger,
  } = props
  const nextRole = nextRoleFor(props)
  const { t } = useI18n()
  const [open, setOpen] = useState(false)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const [savedRole, setSavedRole] = useState<ManageableTeamRole | null>(null)
  const button = useRef<HTMLButtonElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const feedback = useRef<HTMLDivElement>(null)
  const active = useRef<AbortController | null>(null)
  const restoreFocus = useRef(false)
  const observedRole = useRef(member.role)
  observedRole.current = member.role
  const reviewId = useId()
  const headingId = useId()
  const blockerId = useId()
  const promotionBlocked = nextRole === 'admin' && scimSuspended
  const name = member.user.name.trim() || t('Unnamed team member')
  const oldRole = nextRole === 'admin' ? t('Member') : t('Admin')
  const newRole = nextRole === 'admin' ? t('Admin') : t('Member')

  useEffect(() => {
    return () => active.current?.abort()
  }, [])
  useEffect(() => {
    active.current?.abort()
    active.current = null
    setOpen(false)
    setPending(false)
    setError(null)
    setSavedRole((previous) => (previous === member.role ? previous : null))
  }, [member.role])
  useEffect(() => {
    onReviewChange?.(open)
    return () => onReviewChange?.(false)
  }, [open, onReviewChange])
  useEffect(() => {
    if (!open && !disabled && restoreFocus.current) {
      restoreFocus.current = false
      button.current?.focus()
      // The button gives no focus when a narrow row hides it.
      if (document.activeElement !== button.current) menuTrigger.current?.focus()
    }
  }, [open, disabled, menuTrigger])
  useEffect(() => {
    if (error) feedback.current?.focus()
  }, [error])

  function close() {
    if (pending) return
    restoreFocus.current = true
    setOpen(false)
    setError((previous: unknown) => (requiresReload(previous) ? previous : null))
  }

  async function confirm() {
    if (!nextRole || promotionBlocked || pending || active.current || requiresReload(error)) return
    const controller = new AbortController()
    const openingRole = member.role
    active.current = controller
    setPending(true)
    setError(null)
    heading.current?.focus()
    const current = () =>
      active.current === controller &&
      !controller.signal.aborted &&
      observedRole.current === openingRole
    try {
      const updated = await changeTeamMemberRole(
        organizationId,
        member.id,
        nextRole,
        controller.signal,
      )
      if (!current()) return
      active.current = null
      restoreFocus.current = true
      setPending(false)
      setOpen(false)
      setSavedRole(updated.role as ManageableTeamRole)
      onChanged(updated)
    } catch (err) {
      if (!current()) return
      active.current = null
      setPending(false)
      setError(err)
    }
  }

  function start() {
    setError((previous: unknown) => (requiresReload(previous) ? previous : null))
    setSavedRole(null)
    setOpen(true)
  }

  if (!nextRole) return null
  const label = t(nextRole === 'admin' ? 'Make admin' : 'Make member')
  const accessibleLabel = t(nextRole === 'admin' ? 'Make admin: {0}' : 'Make member: {0}', {
    '0': name,
  })
  const unavailable = disabled || open || promotionBlocked
  const describedBy = promotionBlocked ? blockerId : undefined
  return {
    action: {
      key: 'role',
      label,
      accessibleLabel,
      narrowOnly: true,
      disabled: unavailable,
      describedBy,
      onSelect: start,
    } satisfies MenuAction,
    button: (
      <button
        ref={button}
        type="button"
        className="button button-small row-wide"
        disabled={unavailable}
        aria-describedby={describedBy}
        aria-haspopup="dialog"
        aria-controls={open ? reviewId : undefined}
        aria-label={accessibleLabel}
        onClick={start}
      >
        {label}
      </button>
    ),
    notes: (promotionBlocked || savedRole) && (
      <>
        {promotionBlocked && (
          <p className="row-note" id={blockerId}>
            {t(SCIM_PROMOTION_BLOCKED)}
          </p>
        )}
        {savedRole && (
          <p className="row-note" role="status">
            <span>
              <UserContentMessage
                message="{name} is now {role}."
                values={{ name }}
                otherValues={{ role: savedRole === 'admin' ? t('Admin') : t('Member') }}
              />
            </span>
          </p>
        )}
      </>
    ),
    review: open && (
      <MemberReviewDialog
        id={reviewId}
        className="team-member-role-review"
        headingId={headingId}
        heading={heading}
        busy={pending}
        onCancel={close}
      >
        <h2 id={headingId} ref={heading} tabIndex={-1}>
          {t('Change team role')}
        </h2>
        <p className="user-content">
          <UserContentMessage
            message="Change {name} from {oldRole} to {newRole}?"
            values={{ name }}
            otherValues={{ oldRole, newRole }}
            renderValues={{
              name: (
                <bdi>
                  <BreakableText>{name}</BreakableText>
                </bdi>
              ),
            }}
          />
        </p>
        {member.user.email && (
          <p className="user-content" dir="ltr">
            <BreakableText>{member.user.email}</BreakableText>
          </p>
        )}
        <p>
          {t(
            nextRole === 'admin'
              ? 'They will gain admin permissions.'
              : 'They will lose admin permissions and keep member access.',
          )}
        </p>
        <p>
          {t(
            'Admins can invite and remove ordinary members, manage team events, and view team bookings and cancel them before they start.',
          )}
        </p>
        <p>
          {t(
            'Members can view team members and manage their own availability, calendars and hosted bookings.',
          )}
        </p>
        <div ref={feedback} tabIndex={-1}>
          {error != null && <RoleChangeError error={error} onReload={onReload} />}
        </div>
        <div className="team-member-role-controls">
          <button
            type="button"
            className="button button-small button-quiet"
            disabled={pending}
            onClick={close}
          >
            {t('Cancel')}
          </button>
          <button
            type="button"
            className="button button-small button-primary"
            disabled={pending || promotionBlocked || requiresReload(error)}
            aria-describedby={promotionBlocked ? blockerId : undefined}
            onClick={() => void confirm()}
          >
            {t(pending ? 'Changing role…' : 'Confirm role change')}
          </button>
        </div>
      </MemberReviewDialog>
    ),
  }
}
