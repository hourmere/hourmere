import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router'
import { type ListedOrganizationMember, listOrganizationMembers } from '../api/auth.ts'
import type { CustomTeamRole } from '../api/custom-roles.ts'
import { errorMessage, isOrganizationContextChanged, RequestError } from '../api/errors.ts'
import { BreakableText } from '../components/BreakableText.tsx'
import {
  DepartureHandoffRunForBooking,
  handoffBookingParam,
} from '../components/team-members/DepartureHandoffRun.tsx'
import { MemberReadiness } from '../components/team-members/MemberReadiness.tsx'
import {
  type ManagedMembership,
  useMemberReadiness,
} from '../components/team-members/member-readiness.ts'
import {
  RemoveMemberButton,
  TeamMemberActions,
} from '../components/team-members/TeamMemberActions.tsx'
import {
  RoleManagementNotice,
  TeamMemberRoleButton,
} from '../components/team-members/TeamMemberRole.tsx'
import {
  TeamOwnershipTransfer,
  useTeamOwnershipTransfer,
} from '../components/team-members/TeamOwnershipTransfer.tsx'
import { UserContentMessage } from '../components/UserContent.tsx'
import { EntitlementHint } from '../EntitlementHint.tsx'
import { useI18n } from '../i18n/runtime.tsx'
import type { MessageKey, UiText } from '../i18n/translate.ts'
import { PATHS } from '../paths.ts'
import { CustomRoleAssignmentButton } from './custom-roles/CustomRoleAssignment.tsx'
import type { RoleProofContext } from './custom-roles/role-write.tsx'
import { SsoRecoveryNomination } from './sso/SsoRecoveryEnrollment.tsx'
import { TeamInvitations } from './TeamInvitations.tsx'

const PAGE_SIZE = 20

const membershipBlockers: Record<ManagedMembership['blockers'][number], MessageKey> = {
  scim_suspension: 'Your identity provider suspended this membership.',
  local_suspension: 'A team administrator suspended this membership.',
  local_removal: 'A previous team removal is blocking readmission.',
}

type PageState<T> =
  | { status: 'loading' | 'denied' }
  | { status: 'error'; message: UiText }
  | { status: 'ready'; data: T }

/** Paging replaces the observation; aborted responses cannot restore an older page. */
function useTeamPage<T>(load: (signal: AbortSignal) => Promise<T>) {
  const [result, setResult] = useState<{ load: typeof load; state: PageState<T> }>()
  const [version, setVersion] = useState(0)
  // biome-ignore lint/correctness/useExhaustiveDependencies: version requests a fresh page after failure
  useEffect(() => {
    const controller = new AbortController()
    load(controller.signal).then(
      (data) => {
        if (!controller.signal.aborted) setResult({ load, state: { status: 'ready', data } })
      },
      (error: unknown) => {
        if (!controller.signal.aborted)
          setResult({
            load,
            state:
              error instanceof RequestError && error.status === 403
                ? { status: 'denied' }
                : { status: 'error', message: errorMessage(error) },
          })
      },
    )
    return () => controller.abort()
  }, [load, version])
  const state: PageState<T> = result?.load === load ? result.state : { status: 'loading' }
  const retry = useCallback(() => {
    setResult(undefined)
    setVersion((value) => value + 1)
  }, [])
  const update = (transform: (data: T) => T) => {
    setResult((previous) =>
      previous?.load === load && previous.state.status === 'ready'
        ? { load, state: { status: 'ready', data: transform(previous.state.data) } }
        : previous,
    )
  }
  return [state, retry, update] as const
}

function PageFeedback<T>({
  state,
  retry,
  loading,
  failed,
  denied,
}: {
  state: PageState<T>
  retry: () => void
  loading: MessageKey
  failed: MessageKey
  denied: MessageKey
}) {
  const { t, ui } = useI18n()
  if (state.status === 'loading') return <p role="status">{t(loading)}</p>
  if (state.status === 'ready') return null
  return (
    <div role="alert" className="alert alert-error">
      <p>{t(state.status === 'denied' ? denied : failed)}</p>
      {state.status === 'error' && <p>{ui(state.message)}</p>}
      <button type="button" className="button button-small" onClick={retry}>
        {t('Try again')}
      </button>
    </div>
  )
}

export function TeamMembers({
  organizationId,
  role,
  roleSummary,
  currentUserId,
  onLeft = () => {},
  onReload = () => {},
  canNominateRecoveryOwner = false,
  customRoleAssignments,
  ownershipTransferEnabled = false,
  stepUpProviders,
  onTransferRolesChanged,
}: {
  organizationId: string
  role: string | null
  roleSummary?: ReactNode
  currentUserId?: string
  onLeft?: () => void
  onReload?: () => void
  canNominateRecoveryOwner?: boolean
  customRoleAssignments?: {
    roles: CustomTeamRole[]
    context: RoleProofContext
    reload: () => void
  } | null
  ownershipTransferEnabled?: boolean
  stepUpProviders?: { id: string; displayName: string }[]
  onTransferRolesChanged?: () => void
}) {
  const { t } = useI18n()
  const { hash, key, search } = useLocation()
  const handoffBooking = new URLSearchParams(search).get(handoffBookingParam)
  const section = useRef<HTMLElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: repeat navigation to the same anchor requests focus again
  useEffect(() => {
    if (hash !== '#team-members') return
    // The shell also focuses main after navigation; apply this destination afterwards.
    const timer = setTimeout(() => {
      section.current?.scrollIntoView?.({ block: 'start' })
      heading.current?.focus({ preventScroll: true })
    }, 0)
    return () => clearTimeout(timer)
  }, [hash, key])
  const [offset, setOffset] = useState(0)
  const [selectedMember, setSelectedMember] = useState<ListedOrganizationMember | null>(null)
  const [reviewOpen, setReviewOpen] = useState(false)
  const [roleReviewOpen, setRoleReviewOpen] = useState(false)
  const [customRoleReviewOpen, setCustomRoleReviewOpen] = useState(false)
  const [nomineeId, setNomineeId] = useState<string | null>(null)
  const removalOpener = useRef<HTMLButtonElement | null>(null)
  const nominationOpener = useRef<HTMLButtonElement | null>(null)
  const nominating = canNominateRecoveryOwner && nomineeId !== null
  useEffect(() => {
    if (!nominating && nominationOpener.current) {
      nominationOpener.current.focus()
      nominationOpener.current = null
    }
  }, [nominating])
  const load = useCallback(
    (signal: AbortSignal) => listOrganizationMembers(organizationId, offset, PAGE_SIZE, signal),
    [organizationId, offset],
  )
  const [state, retry, update] = useTeamPage(load)
  const refreshTransferRoles = useCallback(() => {
    retry()
    onTransferRolesChanged?.()
  }, [onTransferRolesChanged, retry])
  const transfer = useTeamOwnershipTransfer(
    ownershipTransferEnabled,
    organizationId,
    refreshTransferRoles,
  )
  const [readiness, retryReadiness] = useMemberReadiness(
    organizationId,
    currentUserId,
    role,
    state.status === 'ready' ? state.data.members : [],
  )
  const roles = role?.split(',').map((value) => value.trim()) ?? []
  const isOwner = roles.includes('owner')
  const canManage =
    roles.every((value) => ['owner', 'admin', 'member'].includes(value)) &&
    (roles.includes('owner') || roles.includes('admin'))
  const reviewingMember =
    reviewOpen || selectedMember !== null || roleReviewOpen || customRoleReviewOpen || nominating
  const reviewingTransfer =
    transfer.busy ||
    (transfer.snapshot.status === 'ready' && (transfer.target !== null || transfer.proof !== null))
  const canOfferTransfer =
    ownershipTransferEnabled &&
    isOwner &&
    transfer.snapshot.status === 'ready' &&
    transfer.offer?.state !== 'pending' &&
    !isOrganizationContextChanged(transfer.issue)
  // A team can have several owners; the note about ownership is said once.
  const firstOwner =
    state.status === 'ready'
      ? state.data.members.find((member) =>
          member.role.split(',').some((value) => value.trim() === 'owner'),
        )
      : undefined
  const labels: Record<string, string> = {
    owner: t('Owner'),
    admin: t('Admin'),
    member: t('Member'),
  }

  return (
    <>
      <section
        id="team-members"
        className="panel"
        aria-labelledby="team-members-heading"
        ref={section}
      >
        <h1 id="team-members-heading" ref={heading} tabIndex={-1}>
          {t('Team members')}
        </h1>
        {roleSummary}
        <EntitlementHint keys={['team.members']} />
        <RoleManagementNotice ownershipTransferEnabled={ownershipTransferEnabled} />
        {ownershipTransferEnabled && (
          <TeamOwnershipTransfer
            organizationId={organizationId}
            owner={isOwner}
            stepUpProviders={stepUpProviders ?? []}
            transfer={transfer}
            onReload={onReload}
          />
        )}
        {canManage && (
          <p>
            <Link className="button" to={PATHS.eventTypes}>
              {t('Manage team events')}
            </Link>
          </p>
        )}
        {canManage && currentUserId && handoffBooking && !selectedMember && (
          <DepartureHandoffRunForBooking
            key={`${organizationId}:${currentUserId}:${handoffBooking}`}
            organizationId={organizationId}
            viewerUserId={currentUserId}
            bookingId={handoffBooking}
            onReload={onReload}
          />
        )}
        <PageFeedback
          state={state}
          retry={retry}
          loading="Loading team members…"
          failed="Could not load team members."
          denied="You do not have permission to view team members."
        />
        {state.status === 'ready' && (
          <>
            {state.data.members.length > 0 && currentUserId && role && (
              <>
                {readiness.status === 'loading' && (
                  <p role="status">{t('Checking member configuration…')}</p>
                )}
                {readiness.status === 'error' && (
                  <div role="alert" className="alert alert-error">
                    <p>{t('Could not check member configuration.')}</p>
                    <button type="button" className="button button-small" onClick={retryReadiness}>
                      {t('Retry checks')}
                    </button>
                  </div>
                )}
                {readiness.status === 'ready' &&
                  [...readiness.data.values()].some((health) =>
                    Object.values(health).some((value) =>
                      ['check_failed', 'not_checked'].includes(value),
                    ),
                  ) && (
                    <button type="button" className="button button-small" onClick={retryReadiness}>
                      {t('Retry checks')}
                    </button>
                  )}
                {readiness.status === 'unavailable' && (
                  <div role="alert" className="alert alert-error">
                    <p>
                      {t(
                        'Your permission or team membership changed. Reload to check before trying again.',
                      )}
                    </p>
                    <button type="button" className="button button-small" onClick={onReload}>
                      {t('Reload team')}
                    </button>
                  </div>
                )}
              </>
            )}
            <p role="status">{t('{0} joined members', { '0': state.data.total })}</p>
            {state.data.members.length === 0 && <p>{t('No team members found.')}</p>}
            <ul className="stack">
              {state.data.members.map((member) => {
                const own = member.userId === currentUserId
                const memberName = member.user.name.trim()
                const memberRoles = member.role.split(',').map((value) => value.trim())
                const showTransferNote = !ownershipTransferEnabled && member.id === firstOwner?.id
                const managedMembership =
                  (own || canManage) && readiness.status === 'ready'
                    ? readiness.managedMemberships.get(member.id)
                    : undefined
                const blockers =
                  managedMembership?.blockers.filter((blocker) =>
                    Object.hasOwn(membershipBlockers, blocker),
                  ) ?? []
                return (
                  <li key={member.id}>
                    <div>
                      <span
                        className="user-content"
                        dir="auto"
                        data-l10n-value={memberName ? 'name' : undefined}
                      >
                        <BreakableText>{memberName || t('Unnamed team member')}</BreakableText>
                      </span>
                      {own && (
                        <>
                          {' · '}
                          <span className="badge">{t('You')}</span>
                        </>
                      )}
                      {' · '}
                      <span className="user-content">
                        <BreakableText>
                          {member.role
                            .split(',')
                            .map((value) => {
                              const role = value.trim()
                              return Object.hasOwn(labels, role) ? labels[role] : role
                            })
                            .join(', ')}
                        </BreakableText>
                      </span>
                      {managedMembership && (
                        <>
                          {' · '}
                          <span className="badge">{t('Managed by your identity provider')}</span>
                        </>
                      )}
                    </div>
                    {canManage && member.user.email && (
                      <div className="hint user-content" dir="ltr" data-l10n-value="identifier">
                        <BreakableText>{member.user.email}</BreakableText>
                      </div>
                    )}
                    {showTransferNote && (
                      <p className="hint">{t('Ownership transfer is not available yet.')}</p>
                    )}
                    {blockers.length > 0 && (
                      <ul className="hint">
                        {blockers.map((blocker) => (
                          <li key={blocker}>{t(membershipBlockers[blocker])}</li>
                        ))}
                      </ul>
                    )}
                    <TeamMemberRoleButton
                      key={`${organizationId}:${member.id}:${role}:${currentUserId}`}
                      organizationId={organizationId}
                      member={member}
                      role={role}
                      currentUserId={currentUserId}
                      disabled={reviewingMember || reviewingTransfer}
                      scimSuspended={blockers.includes('scim_suspension')}
                      onReviewChange={setRoleReviewOpen}
                      onChanged={(updated) =>
                        update((data) => ({
                          ...data,
                          members: data.members.map((item) =>
                            item.id === updated.id ? { ...item, role: updated.role } : item,
                          ),
                        }))
                      }
                      onReload={onReload}
                    />
                    {role?.trim() === 'owner' &&
                      customRoleAssignments &&
                      !own &&
                      member.role.trim() === 'member' &&
                      blockers.length === 0 && (
                        <CustomRoleAssignmentButton
                          context={customRoleAssignments.context}
                          roles={customRoleAssignments.roles}
                          member={member}
                          disabled={reviewingMember || reviewingTransfer}
                          onReviewChange={setCustomRoleReviewOpen}
                          onReload={customRoleAssignments.reload}
                        />
                      )}
                    <RemoveMemberButton
                      member={member}
                      role={role}
                      currentUserId={currentUserId}
                      disabled={reviewingMember || reviewingTransfer}
                      onSelect={(target, opener) => {
                        removalOpener.current = opener
                        setSelectedMember(target)
                      }}
                    />
                    {canOfferTransfer &&
                      currentUserId &&
                      !own &&
                      member.organizationId === organizationId &&
                      !memberRoles.includes('owner') &&
                      memberRoles.some((value) => value === 'admin' || value === 'member') &&
                      !managedMembership && (
                        <div className="form-actions">
                          <button
                            type="button"
                            className="button button-small button-wrap team-ownership-transfer-action"
                            disabled={reviewingMember || transfer.proof !== null || transfer.busy}
                            onClick={(event) => transfer.select(member, event.currentTarget)}
                          >
                            <UserContentMessage
                              message="Offer ownership to {name}"
                              values={{ name: member.user.name.trim() || t('Unnamed team member') }}
                            />
                          </button>
                        </div>
                      )}
                    {canNominateRecoveryOwner &&
                      member.role.split(',').some((value) => value.trim() === 'owner') && (
                        <div className="form-actions">
                          <button
                            type="button"
                            className="button button-small button-wrap user-content"
                            disabled={reviewingMember || reviewingTransfer}
                            onClick={(event) => {
                              nominationOpener.current = event.currentTarget
                              setNomineeId(member.userId)
                            }}
                          >
                            <UserContentMessage
                              message="Nominate {name} for SSO recovery"
                              values={{ name: member.user.name.trim() || t('Unnamed team member') }}
                            />
                          </button>
                        </div>
                      )}
                    {nominating && nomineeId === member.userId && (
                      <SsoRecoveryNomination
                        nominee={{
                          userId: member.userId,
                          name: member.user.name.trim() || t('Unnamed team member'),
                        }}
                        onClose={() => setNomineeId(null)}
                      />
                    )}
                    <MemberReadiness
                      health={
                        readiness.status === 'ready' ? readiness.data.get(member.id) : undefined
                      }
                      status={readiness.status}
                      own={own}
                      canManage={canManage}
                    />
                    {canManage && (
                      <Link
                        to={`${PATHS.eventTypes}?hostUserId=${encodeURIComponent(member.userId)}`}
                      >
                        {t('View hosted team events')}
                      </Link>
                    )}
                  </li>
                )
              })}
            </ul>
          </>
        )}
        <div className="form-actions">
          {offset > 0 && (
            <button
              type="button"
              className="button button-small"
              disabled={
                state.status === 'loading' || roleReviewOpen || nominating || reviewingTransfer
              }
              onClick={() => setOffset((value) => Math.max(0, value - PAGE_SIZE))}
            >
              {t('Previous members page')}
            </button>
          )}
          {state.status === 'ready' && offset + PAGE_SIZE < state.data.total && (
            <button
              type="button"
              className="button button-small"
              disabled={roleReviewOpen || nominating || reviewingTransfer}
              onClick={() => setOffset((value) => value + PAGE_SIZE)}
            >
              {t('Next members page')}
            </button>
          )}
        </div>
        <TeamMemberActions
          key={organizationId}
          organizationId={organizationId}
          currentUserId={currentUserId}
          role={role}
          disabled={roleReviewOpen || reviewingTransfer}
          selectedMember={selectedMember?.organizationId === organizationId ? selectedMember : null}
          onClose={() => {
            setSelectedMember(null)
            setReviewOpen(false)
          }}
          onRemoved={retry}
          onLeft={onLeft}
          onReload={onReload}
          onReviewChange={setReviewOpen}
          removalOpener={removalOpener.current}
        />
      </section>
      {canManage && <TeamInvitations organizationId={organizationId} />}
    </>
  )
}
