import { isPublicTeamSlug, isReservedName } from '@hourmere/core/reserved'
import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { api, unwrap } from '../../api/client.ts'
import type { EventType, Profile, Schedule } from '../../api/resources.ts'
import { CopyButton } from '../../components/CopyButton.tsx'
import { EntitlementHint, entitlementDenied } from '../../EntitlementHint.tsx'
import { useLoad } from '../../hooks.ts'
import { useI18n } from '../../i18n/runtime.tsx'
import { PROFILE } from '../../limits.ts'
import {
  PATHS,
  publicPagePath,
  publicTeamEventPath,
  schedulePath,
  TEAM_LINK_SLUG_HINT,
} from '../../paths.ts'
import type { Me } from '../../session.tsx'
import { useTeamManagementAccess } from '../../team-management.tsx'
import { teamPageAllows } from '../../team-page-permissions.ts'
import { validSchedule } from '../availability/valid-default.ts'
import { resolveBookingUrl, useBookingLink } from '../booking-links.ts'
import { EventEmbedAction } from './EventEmbedAction.tsx'
import type { EditorReadiness } from './editor-readiness.ts'
import { teamReadinessBlocksSharing } from './event-readiness.ts'
import { HostSlotPicker } from './HostSlotPicker.tsx'
import { verifySlotPickerAccess } from './slot-picker-access.ts'

const loadInstance = (signal: AbortSignal) => unwrap(api.GET('/api/v1/instance', { signal }))

/** Sharing always describes a saved server response, independently of the editable draft. */
export function SavedEventShare({
  event,
  me,
  profile,
  schedules,
  readiness,
  retryReadiness,
  disabled = false,
  unsavedChanges = false,
  focusVersion = 0,
}: {
  event: EventType
  me: Me
  profile: Profile | null
  schedules: Schedule[]
  readiness: EditorReadiness
  retryReadiness: () => void
  disabled?: boolean
  unsavedChanges?: boolean
  focusVersion?: number
}) {
  const { t } = useI18n()
  const access = useTeamManagementAccess()
  const [instance] = useLoad(loadInstance)
  const [pickerOpen, setPickerOpen] = useState(false)
  const managesTeam = access.status === 'ready' && access.role !== null
  const canRetryUnavailable =
    me.principal.kind === 'session' && teamPageAllows(me, 'readiness.read_team', managesTeam)
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    if (focusVersion > 0) heading.current?.focus()
  }, [focusVersion])

  const personal = event.ownerUserId === me.user.id
  const team = event.ownerUserId === null && !me.organization.personal
  const handle = profile?.handle.toLowerCase() ?? ''
  const missingHandle = personal && (!PROFILE.handlePattern.test(handle) || isReservedName(handle))
  const effectiveSchedule = schedules.find((schedule) =>
    event.scheduleId ? schedule.id === event.scheduleId : schedule.isDefault,
  )
  const missingAvailability = personal && (!effectiveSchedule || !validSchedule(effectiveSchedule))
  const invalidTeamSlug = team && !isPublicTeamSlug(me.organization.slug)
  const invalidHosts =
    team &&
    !(
      (event.schedulingType === 'individual' && event.hosts.length === 1) ||
      (event.schedulingType === 'collective' &&
        event.hosts.length >= 2 &&
        event.hosts.length <= 8) ||
      (event.schedulingType === 'round_robin' && event.hosts.length >= 1 && event.hosts.length <= 8)
    )
  const item = readiness.status === 'ready' ? readiness.item : undefined
  const inactive = !event.isActive || item?.enablement === 'disabled'
  const needsActivation =
    event.schedulingType === 'round_robin' &&
    (!event.roundRobinActive || item?.activation === 'inactive')
  const reasons = item
    ? 'signals' in item
      ? item.signals.map((signal) => signal.reasonCode)
      : item.reasonCodes
    : []
  const checksBlocked = team && teamReadinessBlocksSharing(item)
  const hostAvailabilityMissing =
    item && item.summary !== 'partial_pool' && reasons.includes('default_schedule_required')
  const hostConfigurationMissing =
    item && item.summary !== 'partial_pool' && reasons.includes('host_configuration_required')
  const checksMissing =
    team &&
    (item?.completeness !== 'complete' ||
      item.summary === 'not_checked' ||
      item.summary === 'check_failed' ||
      reasons.some((reason) => reason === 'check_failed' || reason === 'check_not_performed'))
  // The service can prioritize enablement/activation over otherwise complete checks.
  const configurationNeedsReview =
    checksBlocked &&
    item &&
    (!['disabled', 'needs_activation'].includes(item.summary) ||
      reasons.some((reason) => reason !== 'activation_required'))
  const checksRetryable =
    item?.completeness !== 'complete' ||
    item.summary === 'check_failed' ||
    item.summary === 'not_checked' ||
    reasons.some((reason) => reason === 'check_failed' || reason === 'check_not_performed')
  const configured =
    !disabled &&
    (personal || team) &&
    !missingHandle &&
    !missingAvailability &&
    !invalidTeamSlug &&
    !invalidHosts &&
    !hostAvailabilityMissing &&
    !hostConfigurationMissing &&
    !checksBlocked &&
    !needsActivation
  const shareable = configured && !inactive && !event.isHidden
  const path =
    personal && profile
      ? publicPagePath(profile.handle, event.slug)
      : publicTeamEventPath(me.organization.slug, event.slug)
  const { url, href, resolveText } = useBookingLink(shareable ? path : null, event)
  const embedPath = configured ? path : null
  const canPick =
    instance.status === 'ready' &&
    instance.data.slotSnippetsEnabled === true &&
    !!instance.data.publicUrl &&
    !disabled &&
    me.principal.kind === 'session' &&
    event.organizationId === me.organization.id &&
    event.isActive &&
    needsActivation === false &&
    ((personal && !missingHandle) ||
      (team &&
        !invalidTeamSlug &&
        teamPageAllows(me, 'event_types.generate_open_time_snippet', managesTeam)))

  const pickerDenied =
    canPick && entitlementDenied(me.organization.entitlements, ['booking.slotSnippets'])
  const link = disabled ? null : url

  return (
    <section className="panel saved-event-share" aria-labelledby="view-and-share">
      {/* A shareable link needs no title of its own; the heading still takes focus after saving. */}
      <h2
        id="view-and-share"
        className={link ? 'visually-hidden' : undefined}
        ref={heading}
        tabIndex={-1}
      >
        {t('View and share')}
      </h2>
      {!disabled && checksMissing && (
        <p>
          {t(
            readiness.status === 'loading'
              ? 'Checking configuration…'
              : readiness.status === 'unavailable'
                ? 'Readiness checks are unavailable for this account.'
                : readiness.status === 'error' ||
                    item?.summary === 'check_failed' ||
                    reasons.includes('check_failed')
                  ? 'Configuration check failed'
                  : 'Configuration not checked',
          )}{' '}
          <a href="#saved-readiness-heading">{t('Review saved event checks')}</a>
          {checksRetryable &&
            readiness.status !== 'loading' &&
            (readiness.status !== 'unavailable' || canRetryUnavailable) && (
              <button type="button" className="button button-small" onClick={retryReadiness}>
                {t('Retry checks')}
              </button>
            )}
        </p>
      )}
      {disabled ? (
        <p>{t('Your team context changed. Reload before making changes.')}</p>
      ) : link ? null : (
        <ul>
          {inactive && (
            <li>
              {t('This event type is inactive. Enable it and save before sharing.')}{' '}
              <a href="#event-enablement">{t('Review enablement')}</a>
            </li>
          )}
          {event.isHidden && (
            <li>
              {t(
                team
                  ? 'Unlisted is not access control. Once this event type is bookable, anyone who knows or guesses its direct link can book it.'
                  : 'This event type is unlisted. Anyone with its direct link can still book it. Review visibility before sharing.',
              )}{' '}
              <a href="#event-visibility">{t('Review visibility')}</a>
            </li>
          )}
          {needsActivation && (
            <li>
              {t(
                'This round-robin event type is saved, but it is not activated. Activate it separately before sharing.',
              )}{' '}
              <a href="#round-robin-heading">{t('Review round-robin activation')}</a>
            </li>
          )}
          {missingHandle && (
            <li>
              {t('Set a handle in Settings before sharing this event type.')}{' '}
              <Link to={PATHS.settings}>{t('Complete your profile')}</Link>
            </li>
          )}
          {missingAvailability && (
            <li>
              {t(
                event.scheduleId
                  ? 'Host availability needs attention before you share this event type.'
                  : schedules.length === 0
                    ? 'You have no working hours yet. Use the setup guide to add a default schedule.'
                    : 'Choose a default schedule with valid weekly hours. Other schedules do not complete this step.',
              )}{' '}
              <Link
                to={
                  event.scheduleId && effectiveSchedule
                    ? schedulePath(event.scheduleId)
                    : schedules.length === 0
                      ? `${PATHS.eventTypes}#personal-setup-heading`
                      : PATHS.availability
                }
              >
                {t(
                  event.scheduleId
                    ? 'Review schedule'
                    : schedules.length === 0
                      ? 'Set working hours with the setup guide'
                      : 'Review default availability',
                )}
              </Link>
            </li>
          )}
          {hostAvailabilityMissing && !missingAvailability && (
            <li>
              {t('Host availability needs attention before you share this event type.')}{' '}
              {personal ? (
                <Link to={PATHS.availability}>{t('Set working hours')}</Link>
              ) : (
                <a href="#hosts-heading">{t('Review hosts')}</a>
              )}
            </li>
          )}
          {hostConfigurationMissing && !missingHandle && (
            <li>
              {t('Host settings need attention.')}{' '}
              {personal ? (
                <Link to={PATHS.settings}>{t('Review profile')}</Link>
              ) : (
                <a href="#hosts-heading">{t('Review hosts')}</a>
              )}
            </li>
          )}
          {configurationNeedsReview && !hostAvailabilityMissing && !hostConfigurationMissing && (
            <li>
              {t('Configuration needs attention')}{' '}
              <a href="#saved-readiness-heading">{t('Review saved event checks')}</a>
            </li>
          )}
          {invalidTeamSlug && (
            <li>
              {t(TEAM_LINK_SLUG_HINT)} <Link to={PATHS.teamSettings}>{t('Team settings')}</Link>
            </li>
          )}
          {invalidHosts && (
            <li>
              {t('Host settings need attention.')} <a href="#hosts-heading">{t('Review hosts')}</a>
            </li>
          )}
          {!personal && !team && (
            <li>
              {t('This event type has no public booking link in the current space.')}{' '}
              <Link to={PATHS.eventTypes}>{t('Back to event types')}</Link>
            </li>
          )}
        </ul>
      )}
      <div className="share-row">
        {link && (
          <>
            <p className="mono user-content share-url" title={link}>
              {link}
            </p>
            <CopyButton text={link} resolveText={resolveText} label={t('Copy booking link')} />
          </>
        )}
        <EventEmbedAction
          event={{ ...event, isActive: !inactive }}
          bookingPath={embedPath}
          disabled={disabled}
          unsavedChanges={unsavedChanges}
        />
        {link && (
          <a href={href} target="_blank" rel="noopener noreferrer" className="button button-small">
            {t('View booking page')}
            <span className="visually-hidden"> {t('(opens in a new tab)')}</span>
          </a>
        )}
        {canPick && !pickerDenied && !pickerOpen && (
          <button type="button" className="button button-small" onClick={() => setPickerOpen(true)}>
            {t('Pick open times')}
          </button>
        )}
      </div>
      {link && (
        <p className="hint">
          {t('Open your booking page to check the available times, then copy its link to share.')}
        </p>
      )}
      {link && unsavedChanges && (
        <p className="hint">
          {t('This booking link uses the saved version. Unsaved changes are not included.')}
        </p>
      )}
      {canPick &&
        instance.status === 'ready' &&
        (pickerDenied ? (
          <EntitlementHint keys={['booking.slotSnippets']} />
        ) : (
          pickerOpen && (
            <HostSlotPicker
              key={`${me.organization.id}:${event.id}:${event.updatedAt}`}
              event={event}
              profile={profile}
              publicUrl={instance.data.publicUrl}
              resolveOrigin={
                instance.data.customDomainsEnabled
                  ? async (signal) =>
                      new URL(
                        await resolveBookingUrl(
                          instance.data.publicUrl,
                          path,
                          event.id,
                          'slot',
                          signal,
                        ),
                      ).origin
                  : undefined
              }
              address={
                personal && profile
                  ? { kind: 'personal', handle: profile.handle, slug: event.slug }
                  : { kind: 'team', teamSlug: me.organization.slug, slug: event.slug }
              }
              verifyAccess={() => verifySlotPickerAccess(me, event, profile)}
            />
          )
        ))}
    </section>
  )
}
