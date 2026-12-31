import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import { Link, useLocation } from 'react-router'
import {
  type ListedOrganizationMember,
  listOrganizationMembers,
  type QueuedInvitation,
} from '../api/auth.ts'
import { errorMessage, isOrganizationContextChanged, RequestError } from '../api/errors.ts'
import { EmptyState } from '../components/EmptyState.tsx'
import { PageHeader } from '../components/PageHeader.tsx'
import {
  DepartureHandoffRunForBooking,
  handoffBookingParam,
} from '../components/team-members/DepartureHandoffRun.tsx'
import { type CustomRoleAssignments, MemberRow } from '../components/team-members/MemberRow.tsx'
import { useMemberReadiness } from '../components/team-members/member-readiness.ts'
import { TeamMemberActions, useLeaveTeam } from '../components/team-members/TeamMemberActions.tsx'
import { RoleManagementNotice } from '../components/team-members/TeamMemberRole.tsx'
import {
  TeamOwnershipTransfer,
  useTeamOwnershipTransfer,
} from '../components/team-members/TeamOwnershipTransfer.tsx'
import { EntitlementHint } from '../EntitlementHint.tsx'
import { useI18n } from '../i18n/runtime.tsx'
import type { MessageKey, UiText } from '../i18n/translate.ts'
import { PATHS } from '../paths.ts'
import { InviteMember, PendingInvitations } from './TeamInvitations.tsx'

const PAGE_SIZE = 20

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
  context,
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
  /** The team and the viewer's role, for the page header. */
  context?: ReactNode
  currentUserId?: string
  onLeft?: () => void
  onReload?: () => void
  canNominateRecoveryOwner?: boolean
  customRoleAssignments?: CustomRoleAssignments | null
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
  const reviewOpener = useRef<HTMLElement | null>(null)
  const leave = useLeaveTeam(organizationId)
  const inviteOpener = useRef<HTMLButtonElement>(null)
  // A link to the form opens it; the settings page then moves the focus to its heading.
  const [invite, setInvite] = useState<'closed' | 'linked' | 'open'>(
    hash === '#invite-member' ? 'linked' : 'closed',
  )
  // biome-ignore lint/correctness/useExhaustiveDependencies: repeat navigation to the same anchor opens it again
  useEffect(() => {
    if (hash === '#invite-member') setInvite('linked')
  }, [hash, key])
  const [invited, setInvited] = useState<{
    organizationId: string
    revision: number
    existing: QueuedInvitation | null
  }>()
  const latestInvite = invited?.organizationId === organizationId ? invited : undefined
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
  const ownRowShown =
    state.status === 'loading' ||
    (state.status === 'ready' && state.data.members.some(({ userId }) => userId === currentUserId))

  return (
    <>
      <section id="team-members" aria-labelledby="team-members-heading" ref={section}>
        <PageHeader
          title={t('Team members')}
          headingId="team-members-heading"
          headingRef={heading}
          context={
            <>
              {context}
              <div className="member-summary">
                {state.status === 'ready' && (
                  <p role="status">{t('{0} joined members', { '0': state.data.total })}</p>
                )}
                <RoleManagementNotice ownershipTransferEnabled={ownershipTransferEnabled} />
                {canManage && <Link to={PATHS.eventTypes}>{t('Manage team events')}</Link>}
              </div>
            </>
          }
        >
          {canManage && (
            <button
              ref={inviteOpener}
              type="button"
              className={`button${invite === 'closed' ? ' button-primary' : ''}`}
              aria-expanded={invite !== 'closed'}
              aria-controls="invite-member"
              onClick={() => setInvite((value) => (value === 'closed' ? 'open' : 'closed'))}
            >
              {t('Invite member')}
            </button>
          )}
        </PageHeader>
        <EntitlementHint keys={['team.members']} />
        {canManage && (
          <InviteMember
            organizationId={organizationId}
            hidden={invite === 'closed'}
            focusEmail={invite === 'open'}
            onClose={() => {
              setInvite('closed')
              inviteOpener.current?.focus()
            }}
            onQueued={(invitation) =>
              setInvited({
                organizationId,
                revision: (latestInvite?.revision ?? 0) + 1,
                existing: invitation.existing ? invitation : null,
              })
            }
          />
        )}
        {ownershipTransferEnabled && (
          <TeamOwnershipTransfer
            organizationId={organizationId}
            owner={isOwner}
            stepUpProviders={stepUpProviders ?? []}
            transfer={transfer}
            onReload={onReload}
          />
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
                  state.data.members.some((member) => {
                    const health = readiness.data.get(member.id)
                    // A member without a summary has not been checked either.
                    if (!health) return canManage || member.userId === currentUserId
                    return Object.values(health).some((value) =>
                      ['check_failed', 'not_checked'].includes(value),
                    )
                  }) && (
                    <button
                      type="button"
                      className="button button-small member-checks"
                      onClick={retryReadiness}
                    >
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
            {state.data.members.length === 0 ? (
              <EmptyState title={t('No team members found.')} />
            ) : (
              <ul
                className="row-list"
                // biome-ignore lint/a11y/noRedundantRoles: Safari drops list semantics without markers.
                role="list"
                aria-labelledby="team-members-heading"
              >
                {state.data.members.map((member) => {
                  const own = member.userId === currentUserId
                  const memberRoles = member.role.split(',').map((value) => value.trim())
                  const health =
                    readiness.status === 'ready' ? readiness.data.get(member.id) : undefined
                  const managedMembership =
                    (own || canManage) && readiness.status === 'ready'
                      ? readiness.managedMemberships.get(member.id)
                      : undefined
                  const reviewing = reviewingMember || reviewingTransfer
                  return (
                    <MemberRow
                      key={`${organizationId}:${member.id}:${member.userId}:${role}:${currentUserId}`}
                      organizationId={organizationId}
                      member={member}
                      role={role}
                      currentUserId={currentUserId}
                      canManage={canManage}
                      readiness={{ status: readiness.status, ...(health && { health }) }}
                      managedMembership={managedMembership}
                      transferNote={!ownershipTransferEnabled && member.id === firstOwner?.id}
                      disabled={reviewing}
                      customRoleAssignments={customRoleAssignments ?? null}
                      remove={{
                        disabled: reviewing,
                        onSelect: (trigger) => {
                          reviewOpener.current = trigger
                          setSelectedMember(member)
                        },
                      }}
                      leave={
                        own && !leave.left
                          ? {
                              disabled:
                                reviewOpen ||
                                selectedMember !== null ||
                                roleReviewOpen ||
                                reviewingTransfer,
                              onSelect: (trigger) => {
                                reviewOpener.current = trigger
                                leave.start()
                              },
                            }
                          : null
                      }
                      offerOwnership={
                        canOfferTransfer &&
                        currentUserId &&
                        !own &&
                        member.organizationId === organizationId &&
                        !memberRoles.includes('owner') &&
                        memberRoles.some((value) => value === 'admin' || value === 'member') &&
                        !managedMembership
                          ? {
                              disabled: reviewingMember || transfer.proof !== null || transfer.busy,
                              onSelect: (trigger) => {
                                if (trigger) transfer.select(member, trigger)
                              },
                            }
                          : null
                      }
                      nominate={
                        canNominateRecoveryOwner && memberRoles.includes('owner')
                          ? {
                              disabled: reviewing,
                              onSelect: (trigger) => {
                                nominationOpener.current = trigger
                                setNomineeId(member.userId)
                              },
                            }
                          : null
                      }
                      nominating={nominating && nomineeId === member.userId}
                      onNominationClose={() => setNomineeId(null)}
                      onRoleChanged={(updated) =>
                        update((data) => ({
                          ...data,
                          members: data.members.map((item) =>
                            item.id === updated.id ? { ...item, role: updated.role } : item,
                          ),
                        }))
                      }
                      onRoleReviewChange={setRoleReviewOpen}
                      onCustomRoleReviewChange={setCustomRoleReviewOpen}
                      onReload={onReload}
                    />
                  )
                })}
              </ul>
            )}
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
          leave={leave}
          leaveInRow={ownRowShown}
          opener={reviewOpener}
          fallbackFocus={heading}
        />
      </section>
      {canManage && (
        <PendingInvitations
          key={`${organizationId}:${latestInvite?.revision ?? 0}`}
          organizationId={organizationId}
          existingInvitation={latestInvite?.existing ?? null}
        />
      )}
    </>
  )
}
