import { isPublicTeamSlug } from '@hourmere/core/reserved'
import { useCallback, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { api, unwrap } from '../../api/client.ts'
import { errorMessage } from '../../api/errors.ts'
import {
  type EventType,
  loadEventTypes,
  loadProfile,
  loadSchedules,
  type Profile,
} from '../../api/resources.ts'
import { CopyButton } from '../../components/CopyButton.tsx'
import { EmptyState } from '../../components/EmptyState.tsx'
import { PageHeader } from '../../components/PageHeader.tsx'
import { PageSkeleton } from '../../components/PageSkeleton.tsx'
import { EntitlementHint } from '../../EntitlementHint.tsx'
import { useFlash } from '../../flash.ts'
import { useLoad, useMounted, usePageTitle } from '../../hooks.ts'
import { formatMinutes } from '../../i18n/duration.ts'
import { useI18n } from '../../i18n/runtime.tsx'
import type { UiText } from '../../i18n/translate.ts'
import {
  eventTypePath,
  PATHS,
  publicPagePath,
  publicTeamEventPath,
  TEAM_LINK_SLUG_HINT,
} from '../../paths.ts'
import { type Me, useMe } from '../../session.tsx'
import { useTeamManagementAccess } from '../../team-management.tsx'
import { teamPageAllows } from '../../team-page-permissions.ts'
import { validDefault } from '../availability/valid-default.ts'
import { useBookingLink } from '../booking-links.ts'
import { ConfigurationChecks, ConfigurationStatus } from './ConfigurationChecks.tsx'
import { EventEmbedAction } from './EventEmbedAction.tsx'
import { teamReadinessBlocksSharing, useEventReadiness } from './event-readiness.ts'
import { schedulingLabels } from './event-settings-summaries.tsx'
import { PersonalSetupGuide } from './PersonalSetupGuide.tsx'

async function loadPage(signal: AbortSignal) {
  const [eventTypes, profile, schedules] = await Promise.all([
    loadEventTypes(signal),
    loadProfile(signal),
    loadSchedules(signal),
  ])
  return { eventTypes, profile, schedules }
}

/** A failed refresh keeps the last loaded page available for another attempt. */
function useEventTypesLoad() {
  const previous = useRef<Awaited<ReturnType<typeof loadPage>> | null>(null)
  const [refreshFailure, setRefreshFailure] = useState<UiText | null>(null)
  const load = useCallback(async (signal: AbortSignal) => {
    try {
      const data = await loadPage(signal)
      if (!signal.aborted) {
        previous.current = data
        setRefreshFailure(null)
      }
      return data
    } catch (error) {
      if (!previous.current) throw error
      if (!signal.aborted) setRefreshFailure(errorMessage(error))
      return previous.current
    }
  }, [])
  const [state, reload] = useLoad(load)
  return [state, reload, refreshFailure] as const
}

export function EventTypesPage() {
  const me = useMe()
  const { t } = useI18n()
  usePageTitle('Event types')
  if (!teamPageAllows(me, 'event_types.read', true)) {
    return (
      <>
        <PageHeader title={t('Event types')} />
        <p role="status">{t("You don't have permission to do that.")}</p>
      </>
    )
  }
  return <EventTypesCatalogue />
}

function EventTypesCatalogue() {
  const { t, uiText } = useI18n()
  const scheduleHint = t('{0}, so there are times to book.').split('{0}')

  const me = useMe()
  const canCreate = teamPageAllows(me, 'event_types.create', true)
  const [state, reload, refreshFailure] = useEventTypesLoad()
  const [readinessVersion, setReadinessVersion] = useState(0)
  function reloadSetup() {
    reload()
    setReadinessVersion((version) => version + 1)
  }
  const message = useFlash()
  const [search] = useSearchParams()
  const hostUserId = !me.organization.personal ? search.get('hostUserId') : null
  const availabilityDone = state.status === 'ready' && state.data.schedules.some(validDefault)
  const refreshInGuide = me.organization.personal && !availabilityDone
  const eventTypes =
    state.status === 'ready'
      ? state.data.eventTypes.filter(
          (event) =>
            !hostUserId ||
            (event.ownerUserId === null && event.hosts.some((host) => host.userId === hostUserId)),
        )
      : []

  return (
    <>
      <PageHeader
        title={t('Event types')}
        lede={t('The kinds of meetings people can book with you, each with its own link.')}
      >
        {canCreate && (
          <Link to={PATHS.newEventType} className="button button-primary">
            {t('New event type')}
          </Link>
        )}
      </PageHeader>
      {!me.organization.personal && (
        <EntitlementHint keys={['team.roundRobin', 'team.collective']} />
      )}
      <p className="flash" role="status">
        {uiText(message)}
      </p>

      {state.status === 'loading' && <PageSkeleton label="Loading event types…" />}
      {state.status === 'error' && (
        <div className="alert alert-error" role="alert">
          <p>
            {t('Could not load your event types.')} {uiText(state.message)}
          </p>
          <button type="button" className="button button-small" onClick={reload}>
            {t('Try again')}
          </button>
        </div>
      )}
      {state.status === 'ready' && (
        <>
          {refreshFailure && !refreshInGuide && (
            <div className="alert alert-error" role="alert">
              <p>
                {t('Could not refresh setup status.')} {uiText(refreshFailure)}
              </p>
              <button type="button" className="button button-small" onClick={reloadSetup}>
                {t('Refresh setup status')}
              </button>
            </div>
          )}
          {me.organization.personal && (
            <PersonalSetupGuide
              me={me}
              profile={state.data.profile}
              schedules={state.data.schedules}
              eventTypes={state.data.eventTypes}
              reload={reloadSetup}
              availabilityDone={availabilityDone}
              refreshFailure={refreshInGuide ? refreshFailure : null}
            />
          )}
          {!me.organization.personal && !availabilityDone && (
            <div className="alert alert-info">
              <p>
                {scheduleHint[0]}
                <Link
                  to={state.data.schedules.length === 0 ? PATHS.newSchedule : PATHS.availability}
                >
                  {t('Set your weekly hours')}
                </Link>
                {scheduleHint[1]}
              </p>
            </div>
          )}
          {hostUserId && (
            <p>
              {t('Showing team events with this member as a host or pool candidate.')}{' '}
              <Link to={PATHS.eventTypes}>{t('Show all event types')}</Link>
            </p>
          )}
          {eventTypes.length === 0 ? (
            <EmptyState
              title={t(
                hostUserId
                  ? 'This member does not host any team events.'
                  : canCreate
                    ? 'You have no event types yet. Create one to start taking bookings.'
                    : 'No event types yet.',
              )}
              action={
                !hostUserId &&
                canCreate &&
                !me.organization.personal && (
                  <Link to={PATHS.newEventType} className="button button-primary">
                    {t('Create your first event type')}
                  </Link>
                )
              }
            />
          ) : (
            <EventTypeList
              eventTypes={eventTypes}
              me={me}
              profile={state.data.profile}
              readinessVersion={readinessVersion}
              onChanged={reloadSetup}
            />
          )}
        </>
      )}
    </>
  )
}

function EventTypeList({
  eventTypes,
  me,
  profile,
  readinessVersion,
  onChanged,
}: {
  eventTypes: EventType[]
  me: Me
  profile: Profile | null
  readinessVersion: number
  onChanged?: () => void
}) {
  const { t, uiText, locale: displayLocale } = useI18n()
  const navigate = useNavigate()
  const mounted = useMounted()
  const access = useTeamManagementAccess()
  const canManage = me.organization.personal || (access.status === 'ready' && access.role !== null)
  const [expectedOrganizationId] = useState(me.organization.id)
  const headers = { 'X-Expected-Organization-Id': expectedOrganizationId }
  const [overrides, setOverrides] = useState<Record<string, { base: EventType; value: EventType }>>(
    {},
  )
  const [deleted, setDeleted] = useState<string[]>([])
  const [busy, setBusy] = useState<string[]>([])
  const [failure, setFailure] = useState<UiText | null>(null)

  async function toggle(event: EventType, original: EventType) {
    setFailure(null)
    setBusy((ids) => [...ids, event.id])
    setOverrides((values) => ({
      ...values,
      [event.id]: { base: original, value: { ...event, isActive: !event.isActive } },
    }))
    try {
      const saved = await unwrap(
        api.PATCH('/api/v1/event-types/{id}', {
          params: { path: { id: event.id } },
          headers,
          body: { isActive: !event.isActive },
        }),
      )
      if (!mounted.current) return
      setOverrides((values) => ({ ...values, [event.id]: { base: original, value: saved } }))
      onChanged?.()
    } catch (error) {
      setOverrides((values) => ({ ...values, [event.id]: { base: original, value: event } }))
      setFailure(errorMessage(error))
    } finally {
      setBusy((ids) => ids.filter((id) => id !== event.id))
    }
  }
  const [readiness, retryChecks] = useEventReadiness(me, readinessVersion)

  return (
    <div>
      {failure && (
        <p className="alert alert-error" role="alert">
          {uiText(failure)}
        </p>
      )}
      {readiness.status !== 'unavailable' && (
        <p id="event-types-note" className="row-list-note">
          {t('Passing checks don’t guarantee open times. Open the booking link to confirm.')}
        </p>
      )}
      <ul
        className="row-list"
        // biome-ignore lint/a11y/noRedundantRoles: Safari drops list semantics without markers.
        role="list"
        aria-label={t('Event types')}
        aria-describedby={readiness.status !== 'unavailable' ? 'event-types-note' : undefined}
      >
        {eventTypes
          .filter((event) => !deleted.includes(event.id))
          .map((original) => {
            const override = overrides[original.id]
            const currentOverride =
              override && (busy.includes(original.id) || override.base === original)
            const e = currentOverride ? override.value : original
            const ownEvent = e.ownerUserId === me.user.id
            const canEdit = ownEvent || teamPageAllows(me, 'event_types.update', canManage)
            const canOpenEditor =
              !me.teamManagementPermissions ||
              canEdit ||
              me.teamManagementPermissions.some((operation) =>
                [
                  'event_types.assign_hosts',
                  'event_types.list_host_candidates',
                  'event_types.activate_round_robin',
                  'event_notifications.update',
                  'event_types.update_success_redirect',
                  'event_types.delete',
                  'waitlists.update_settings',
                  'waitlists.list_entries',
                  'one_time_links.read',
                ].includes(operation),
              )
            const canDuplicate = !me.teamManagementPermissions
              ? canManage
              : teamPageAllows(me, 'event_types.duplicate', false) &&
                teamPageAllows(me, 'event_types.assign_hosts', false) &&
                teamPageAllows(me, 'event_notifications.update', false) &&
                (!e.successRedirect ||
                  teamPageAllows(me, 'event_types.update_success_redirect', false)) &&
                (!e.waitlist?.enabled || teamPageAllows(me, 'waitlists.update_settings', false))
            const canDelete =
              (me.teamManagementPermissions && ownEvent) ||
              teamPageAllows(me, 'event_types.delete', canManage)
            const item = readiness.status === 'ready' ? readiness.data.get(e.id) : undefined
            const isActive =
              e.isActive &&
              (currentOverride || e.ownerUserId !== null || item?.enablement !== 'disabled')
            const roundRobinActive = e.roundRobinActive && item?.activation !== 'inactive'
            const pathname =
              e.ownerUserId === null &&
              !me.organization.personal &&
              isActive &&
              !teamReadinessBlocksSharing(item) &&
              ((e.schedulingType === 'individual' && e.hosts.length === 1) ||
                (e.schedulingType === 'collective' && e.hosts.length >= 2 && e.hosts.length <= 8) ||
                (e.schedulingType === 'round_robin' &&
                  roundRobinActive &&
                  e.hosts.length >= 1 &&
                  e.hosts.length <= 8)) &&
              isPublicTeamSlug(me.organization.slug)
                ? publicTeamEventPath(me.organization.slug, e.slug)
                : profile && e.ownerUserId === me.user.id
                  ? publicPagePath(profile.handle, e.slug)
                  : null
            const nameId = `event-type-name-${e.id}`
            const checks = { item, nameId, retry: retryChecks }
            const canToggle = me.teamManagementPermissions ? canEdit : canManage
            const needsTeamSlug =
              !pathname &&
              e.ownerUserId === null &&
              e.schedulingType !== 'round_robin' &&
              !isPublicTeamSlug(me.organization.slug)
            return (
              <li key={e.id} className={isActive ? 'row' : 'row row-inactive'}>
                <div className="row-body">
                  <div className="row-title">
                    <Link id={nameId} to={eventTypePath(e.id)} className="row-name user-content">
                      <bdi>{e.title}</bdi>
                    </Link>
                    {/* The switch already says "on"; people without one still need the words. */}
                    {isActive
                      ? !canToggle && <span className="badge badge-success">{t('Active')}</span>
                      : (e.ownerUserId === null && (
                          <Link
                            id={`${nameId}-inactive`}
                            aria-labelledby={`${nameId}-inactive ${nameId}`}
                            to={`${eventTypePath(e.id)}#event-enablement`}
                            className="badge"
                          >
                            {t('Inactive')}
                          </Link>
                        )) || <span className="badge">{t('Inactive')}</span>}
                    {e.isHidden && <span className="badge">{t('Unlisted')}</span>}
                    {e.schedulingType === 'round_robin' && !roundRobinActive && (
                      <Link
                        id={`${nameId}-activation`}
                        aria-labelledby={`${nameId}-activation ${nameId}`}
                        to={eventTypePath(e.id)}
                        className="badge badge-warning"
                      >
                        {t('Needs activation')}
                      </Link>
                    )}
                    {readiness.status !== 'unavailable' && (
                      <ConfigurationStatus {...checks} status={readiness.status} line="title" />
                    )}
                  </div>
                  <div className="row-meta">
                    <span>
                      {(e.allowedDurationsMinutes.length
                        ? e.allowedDurationsMinutes
                        : [e.durationMinutes]
                      )
                        .map((minutes) => formatMinutes(minutes, displayLocale))
                        .join(' / ')}
                    </span>
                    <span className="row-extra">
                      {t(
                        e.schedulingType === 'round_robin' && roundRobinActive
                          ? 'Round robin activated'
                          : schedulingLabels[e.schedulingType],
                      )}
                    </span>
                    {pathname ? (
                      <EventLink pathname={pathname} event={e} />
                    ) : (
                      !needsTeamSlug && (
                        <span className={e.ownerUserId === null ? undefined : 'mono'}>
                          {e.ownerUserId === null ? t('No public booking link') : `/${e.slug}`}
                        </span>
                      )
                    )}
                    {readiness.status !== 'unavailable' && (
                      <ConfigurationStatus {...checks} status={readiness.status} line="meta" />
                    )}
                  </div>
                  {needsTeamSlug && <p className="row-note">{TEAM_LINK_SLUG_HINT}</p>}
                  {readiness.status === 'unavailable'
                    ? e.ownerUserId === null && (
                        <p className="row-note">
                          {t('Readiness checks are unavailable for this account.')}
                        </p>
                      )
                    : readiness.status !== 'loading' && (
                        <ConfigurationChecks {...checks} event={e} status={readiness.status} />
                      )}
                </div>
                <div className="row-actions">
                  {canToggle && (
                    <button
                      type="button"
                      role="switch"
                      aria-checked={isActive}
                      aria-label={t('Enable {0}', { '0': e.title })}
                      className="switch"
                      disabled={busy.includes(e.id)}
                      onClick={() => void toggle({ ...e, isActive }, original)}
                    />
                  )}
                  <span className="row-action-slot">
                    {pathname && <EventLinkCopy pathname={pathname} event={e} />}
                  </span>
                  {canOpenEditor && (
                    <Link
                      to={eventTypePath(e.id)}
                      className="button button-small row-wide"
                      aria-label={t('Edit {0}', { '0': e.title })}
                    >
                      {t('Edit')}
                    </Link>
                  )}
                  <EventEmbedAction
                    inMenu
                    disabled={busy.includes(e.id)}
                    onDuplicate={
                      canDuplicate
                        ? async () => {
                            const copy = await unwrap(
                              api.POST('/api/v1/event-types/{id}/duplicate', {
                                params: { path: { id: e.id } },
                                headers,
                                body: {},
                              }),
                            )
                            if (mounted.current) navigate(eventTypePath(copy.id))
                          }
                        : undefined
                    }
                    onDelete={
                      canDelete
                        ? async () => {
                            await unwrap(
                              api.DELETE('/api/v1/event-types/{id}', {
                                params: { path: { id: e.id } },
                                headers,
                              }),
                            )
                            setDeleted((ids) => [...ids, e.id])
                          }
                        : undefined
                    }
                    event={{ ...e, isActive }}
                    bookingPath={
                      e.schedulingType === 'round_robin' && !roundRobinActive ? null : pathname
                    }
                  />
                </div>
              </li>
            )
          })}
      </ul>
    </div>
  )
}

/** Only paths are visible in the list. Avoid a domain lookup per row until use. */
function EventLink({ pathname, event }: { pathname: string; event: EventType }) {
  const { t } = useI18n()
  const { href, url, resolveText } = useBookingLink(pathname, event, false)
  return (
    <span className="booking-link row-path">
      <a
        href={href}
        title={resolveText ? pathname : (url ?? undefined)}
        target="_blank"
        rel="noreferrer"
        className="mono booking-link-path"
      >
        <span className="booking-link-handle">{pathname.slice(0, pathname.lastIndexOf('/'))}</span>
        <span className="booking-link-slug">/{encodeURIComponent(event.slug)}</span>
        <span className="visually-hidden"> {t('(opens in a new tab)')}</span>
      </a>
    </span>
  )
}

function EventLinkCopy({ pathname, event }: { pathname: string; event: EventType }) {
  const { t } = useI18n()
  const { url, resolveText } = useBookingLink(pathname, event, false)
  return (
    <CopyButton
      icon
      text={url ?? pathname}
      resolveText={resolveText}
      label={t('Copy link')}
      accessibleLabel={t('Copy link for {0}', { '0': event.title })}
    />
  )
}
