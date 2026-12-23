import { isPublicTeamSlug } from '@hourmere/core/reserved'
import { type FormEvent, type ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import { Link, useLocation, useNavigate, useParams } from 'react-router'
import { api, type Schemas, unwrap } from '../../api/client.ts'
import {
  errorMessage,
  isEntitlementDenied,
  isOrganizationContextChanged,
  RequestError,
} from '../../api/errors.ts'
import {
  type EventType,
  isNotFound,
  loadProfile,
  loadSchedules,
  type Profile,
  type Schedule,
} from '../../api/resources.ts'
import { ConfirmAction } from '../../components/ConfirmAction.tsx'
import { ErrorSummary, Field, type FieldErrors, parseWhole } from '../../components/forms.tsx'
import { PageHeader } from '../../components/PageHeader.tsx'
import { PageSkeleton } from '../../components/PageSkeleton.tsx'
import { StickyFormActions } from '../../components/StickyFormActions.tsx'
import { UserContentMessage } from '../../components/UserContent.tsx'
import { EntitlementHint, useEntitlementDenied } from '../../EntitlementHint.tsx'
import { flash, useFlash } from '../../flash.ts'
import { useLoad, useMounted, usePageTitle } from '../../hooks.ts'
import { formatMinutes } from '../../i18n/duration.ts'
import { useI18n } from '../../i18n/runtime.tsx'
import { type MessageKey, msg, type UiText } from '../../i18n/translate.ts'
import { EVENT_TYPE, RULES } from '../../limits.ts'
import {
  eventTypePath,
  PATHS,
  publicPagePath,
  publicTeamEventPath,
  TEAM_LINK_SLUG_HINT,
} from '../../paths.ts'
import { randomHex } from '../../random.ts'
import { type Me, useMe, useSession } from '../../session.tsx'
import { useTeamManagementAccess } from '../../team-management.tsx'
import { teamPageAllows } from '../../team-page-permissions.ts'
import { useUnsavedChanges } from '../../unsaved-changes.tsx'
import { useBookingLinkConfig } from '../booking-links.ts'
import { MissingRecord } from '../NotFound.tsx'
import { ConfigurationChecks } from './ConfigurationChecks.tsx'
import { DurationsEditor } from './DurationsEditor.tsx'
import { EventTypeEditorLayout } from './EventTypeEditorLayout.tsx'
import { useEditorReadiness } from './editor-readiness.ts'
import { teamReadinessBlocksSharing } from './event-readiness.ts'
import './event-settings-summaries.css'
import { type EventSettingsSummary, eventSettingsSummaries } from './event-settings-summaries.tsx'
import {
  changeLocationKind,
  comparable,
  draftFromEventType,
  type EventTypeDraft,
  emptyDraft,
  fieldLabels,
  hasAutomaticLocation,
  LOCATION_KINDS,
  type LocationKind,
  orderedLocations,
  paidDraftSupported,
  serverErrors,
  slugify,
  suggestedBookingSlug,
  toInput,
  toPatchInput,
  validateDraft,
} from './event-type-form.ts'
import { HostAssignment, type TeamsHostReadiness } from './HostAssignment.tsx'
import { NotificationsEditor } from './NotificationsEditor.tsx'
import { pruneNotificationErrors } from './notifications-form.ts'
import { OneTimeLinks } from './OneTimeLinks.tsx'
import { OrderedLocationsEditor } from './OrderedLocationsEditor.tsx'
import { PaymentSettings } from './PaymentSettings.tsx'
import { paymentInput, unsupportedPayment, validatePayment } from './payment-form.ts'
import { QuestionsEditor } from './QuestionsEditor.tsx'
import { ReadOnlyHosts } from './ReadOnlyHosts.tsx'
import { RecurrenceEditor } from './RecurrenceEditor.tsx'
import {
  comparableRecurrence,
  recurrenceInput,
  recurrenceLabels,
  validateRecurrence,
} from './recurrence-form.ts'
import { SavedEventShare } from './SavedEventShare.tsx'
import { SuccessRedirectEditor } from './SuccessRedirectEditor.tsx'
import { TimeUnitField } from './TimeUnitField.tsx'
import { WaitlistEditor } from './WaitlistEditor.tsx'
import { ZoomMeetingFields } from './ZoomMeetingFields.tsx'

interface Loaded {
  defaultLocation: LocationKind | ''
  eventType: EventType | null
  schedules: Schedule[]
  profile: Profile | null
  automaticGoogleMeet: boolean
  automaticZoom: boolean
  microsoftTeamsCalendarIssue: MessageKey | undefined
  smsRemindersAvailable: boolean | undefined
  followUpHostNotesEnabled: boolean
  paymentAvailability: Schemas['Instance']['eventTypePaymentAvailability']
  recurringBookingsEnabled: boolean
}

function paymentAvailabilityReason(availability: Loaded['paymentAvailability']): MessageKey | null {
  switch (availability) {
    case 'available':
      return null
    case 'stripe_not_configured':
      return 'Ask your instance operator to configure Stripe for paid bookings.'
    case 'stripe_unverified':
      return 'This instance could not verify its Stripe configuration. Contact your instance operator.'
    case 'disabled':
      return 'Paid bookings are turned off on this instance.'
    case 'live_mode_unavailable':
      return 'Paid bookings are currently available in Stripe test mode only.'
    default:
      return 'Paid booking settings are unavailable on this instance.'
  }
}

/** Creates an event type (/app/event-types/new) or edits one (/app/event-types/:id). */
export function EventTypeEditorPage() {
  const { id } = useParams()
  const me = useMe()
  const { t } = useI18n()
  if (!teamPageAllows(me, id === undefined ? 'event_types.create' : 'event_types.read', true)) {
    return (
      <>
        <PageHeader title={t(id === undefined ? 'New event type' : 'Edit event type')} />
        <p role="status">{t("You don't have permission to do that.")}</p>
        <Link to={PATHS.eventTypes}>{t('Back to event types')}</Link>
      </>
    )
  }
  // Starts over for another event type, rather than showing the previous one while loading.
  return <EventTypeEditor key={id ?? 'new'} id={id} />
}

function EventTypeEditor({ id }: { id: string | undefined }) {
  const { t, ui } = useI18n()
  const message = useFlash()
  const activationError =
    message && typeof message === 'object' && 'key' in message && message.key === activationFailure
      ? message
      : null
  const { organization, teamManagementPermissions } = useMe()
  const usesEffective = teamManagementPermissions !== undefined

  const load = useCallback(
    async (signal: AbortSignal): Promise<Loaded | 'missing'> => {
      const [eventType, schedules, profile, instance, connections, conferences] = await Promise.all(
        [
          id === undefined
            ? null
            : unwrap(
                api.GET('/api/v1/event-types/{id}', { params: { path: { id } }, signal }),
              ).catch((err: unknown) => {
                if (isNotFound(err, 'event_type_not_found')) return 'missing' as const
                throw err
              }),
          loadSchedules(signal),
          loadProfile(signal),
          unwrap(api.GET('/api/v1/instance', { signal })),
          id === undefined || organization.personal || usesEffective
            ? unwrap(api.GET('/api/v1/calendar-connections', { signal })).catch(() => null)
            : null,
          id === undefined
            ? unwrap(api.GET('/api/v1/conference-connections', { signal })).catch(() => null)
            : null,
        ],
      )
      if (eventType === 'missing') return 'missing'
      return {
        defaultLocation:
          id === undefined &&
          connections?.data.some(
            (connection) =>
              connection.provider === 'google' &&
              connection.status === 'active' &&
              connection.syncAuthorized,
          )
            ? 'google_meet'
            : conferences?.data.some(
                  (connection) =>
                    connection.provider === 'zoom' &&
                    connection.status === 'active' &&
                    connection.mode === 'meetings',
                )
              ? 'zoom'
              : '',
        eventType,
        schedules,
        profile,
        automaticGoogleMeet: instance.automaticGoogleMeet === true,
        automaticZoom: instance.automaticZoom === true,
        microsoftTeamsCalendarIssue: teamsCalendarIssue(connections),
        smsRemindersAvailable: instance.smsRemindersAvailable,
        followUpHostNotesEnabled: instance.followUpHostNotesEnabled === true,
        paymentAvailability: instance.eventTypePaymentAvailability,
        recurringBookingsEnabled: instance.recurringBookingsEnabled === true,
      }
    },
    [id, organization.personal, usesEffective],
  )
  const [state, reload] = useLoad(load)
  usePageTitle(id === undefined ? 'New event type' : 'Edit event type')

  if (state.status === 'loading') return <PageSkeleton />
  if (activationError && (state.status === 'error' || state.data === 'missing')) {
    return (
      <>
        <PageHeader title={t('Edit event type')} />
        <ActivationNotice message={activationError} showReload />
        <Link to={PATHS.eventTypes}>{t('Back to event types')}</Link>
      </>
    )
  }
  if (state.status === 'error') {
    return (
      <>
        <PageHeader title={id === undefined ? t('New event type') : t('Edit event type')} />
        <div className="alert alert-error" role="alert">
          <p>
            {t('Could not load the event type.')} {ui(state.message)}
          </p>
          <button type="button" className="button button-small" onClick={reload}>
            {t('Try again')}
          </button>
        </div>
      </>
    )
  }
  if (state.data === 'missing') {
    return (
      <MissingRecord
        title={t('Event type not found')}
        message="This event type does not exist, or it was deleted."
        back={{ to: PATHS.eventTypes, label: 'Back to event types' }}
      />
    )
  }
  return (
    <EventTypeForm
      {...state.data}
      message={activationError ? null : message}
      activationError={activationError}
    />
  )
}

const activationFailure = 'Event type saved. Could not activate round robin. {0}'

function ActivationNotice({ message, showReload }: { message: UiText; showReload?: boolean }) {
  const { t, uiText } = useI18n()
  const { confirmReload } = useSession()
  const alert = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    alert.current?.focus()
  }, [])
  return (
    <div className="alert alert-error" role="alert">
      <p tabIndex={-1} ref={alert}>
        {uiText(message)}
      </p>
      {showReload && (
        <button type="button" className="button button-small" onClick={confirmReload}>
          {t('Reload')}
        </button>
      )}
    </div>
  )
}

function activationReason(error: unknown): UiText {
  if (error instanceof RequestError) {
    if (error.code === 'invalid_hosts')
      return msg('Choose one to eight current team members with verified email addresses.')
    if (error.code === 'invalid_schedule_id')
      return msg('Every host must use their default availability for round robin.')
  }
  return errorMessage(error)
}

function EventTypeForm({
  message,
  activationError,
  defaultLocation,
  eventType,
  schedules,
  profile,
  automaticGoogleMeet,
  automaticZoom,
  microsoftTeamsCalendarIssue,
  smsRemindersAvailable,
  followUpHostNotesEnabled,
  paymentAvailability,
  recurringBookingsEnabled,
}: Loaded & { message: UiText | null; activationError: UiText | null }) {
  const { t, text, ui, uiText, locale: displayLocale } = useI18n()
  const noScheduleHint = t('You have no schedule yet, so no times are offered. {0}.').split('{0}')
  const scheduleHint = t('The weekly hours times are offered in. {0}').split('{0}')

  const me = useMe()
  const access = useTeamManagementAccess()
  const fixedCanAssignHosts =
    me.principal.kind !== 'session' || (access.status === 'ready' && access.role !== null)
  const usesEffective =
    me.teamManagementPermissions !== undefined && eventType?.ownerUserId !== me.user.id
  const can = (operation: string, fixedAllowed = true) =>
    usesEffective ? teamPageAllows(me, operation, false) : fixedAllowed
  const editOperation = eventType ? 'event_types.update' : 'event_types.create'
  const canEditDetails = can(editOperation)
  const showRecurrence =
    recurringBookingsEnabled &&
    can(
      editOperation,
      me.organization.personal ||
        eventType?.ownerUserId === me.user.id ||
        (access.status === 'ready' && access.role !== null),
    )
  const canChangeHostSettings = can('event_types.assign_hosts', fixedCanAssignHosts)
  const canListCandidates = can('event_types.list_host_candidates', fixedCanAssignHosts)
  const showHostPicker = canChangeHostSettings || canListCandidates
  const roundRobinDenied = useEntitlementDenied(['team.roundRobin'])
  const groupDenied = useEntitlementDenied(['booking.group'])
  const meetDenied = useEntitlementDenied(['meetings.googleMeet'])
  const canActivateRoundRobin = can('event_types.activate_round_robin', fixedCanAssignHosts)
  const canEditNotifications = can('event_notifications.update')
  const canEditRedirect = can('event_types.update_success_redirect')
  const canEditWaitlist = can('waitlists.update_settings')
  const canSave =
    canEditDetails ||
    canChangeHostSettings ||
    canEditNotifications ||
    canEditRedirect ||
    canEditWaitlist
  const TimingFields = canEditDetails ? 'div' : 'fieldset'
  const canReadTeamReadiness = teamPageAllows(me, 'readiness.read_team', fixedCanAssignHosts)
  const teamRoleUnresolved = !usesEffective && !showHostPicker && access.status !== 'ready'
  const role = access.status === 'ready' ? (access.roles?.join(',') ?? null) : null
  // A form keeps the organization it started in; submitting never adopts another tab's
  // active organization. RequireSession remounts it after a confirmed context reload.
  const [expectedOrganizationId] = useState(me.organization.id)
  const headers = { 'X-Expected-Organization-Id': expectedOrganizationId }
  const { confirmReload } = useSession()
  const [contextChanged, setContextChanged] = useState(false)
  const navigate = useNavigate()
  const [shareFocusVersion, setShareFocusVersion] = useState(message ? 1 : 0)
  const [saved, setSaved] = useState<EventType | null>(eventType)
  const knownHosts = canListCandidates
    ? undefined
    : [...new Set([me.user.id, ...(saved?.hosts ?? []).map((host) => host.userId)])].map((id) => ({
        id,
        name: id === me.user.id ? me.user.name : '',
      }))
  const showHosts =
    !me.organization.personal && (!teamRoleUnresolved || saved?.schedulingType === 'round_robin')
  const [baseline, setBaseline] = useState(() =>
    eventType
      ? draftFromEventType(eventType)
      : {
          ...emptyDraft(),
          locationKind: defaultLocation,
          ...(!me.organization.personal && { hostUserIds: [me.user.id] }),
        },
  )
  const [draft, setDraft] = useState(baseline)
  const [activateOnCreate, setActivateOnCreate] = useState(true)
  const offerActivation =
    !saved &&
    !me.organization.personal &&
    draft.schedulingType === 'round_robin' &&
    canChangeHostSettings &&
    canActivateRoundRobin &&
    !roundRobinDenied
  const savedPaymentUnsupported =
    saved?.paymentAvailability === 'unsupported_event' &&
    paidDraftSupported(baseline, me.organization.personal)
  const paymentSupported =
    !savedPaymentUnsupported && paidDraftSupported(draft, me.organization.personal)
  const paymentReason = paymentSupported
    ? paymentAvailabilityReason(paymentAvailability)
    : unsupportedPayment
  const [teamsHost, setTeamsHost] = useState<TeamsHostReadiness>()
  const teamsHostStatus =
    teamsHost && teamsHost.userId === draft.hostUserIds[0] ? teamsHost.status : 'checking'
  let teamsIssue: MessageKey | undefined
  if (
    draft.schedulingType !== 'individual' ||
    (!me.organization.personal && draft.hostUserIds.length !== 1)
  ) {
    teamsIssue = 'Microsoft Teams requires individual scheduling with one host.'
  } else if (me.organization.personal) {
    teamsIssue = microsoftTeamsCalendarIssue
  } else if (draft.hostUserIds[0] !== me.user.id) {
    teamsIssue = 'The assigned host must configure Microsoft Teams in their own signed-in session.'
  } else if (usesEffective) {
    teamsIssue = microsoftTeamsCalendarIssue
  } else if (!showHostPicker) {
    teamsIssue = 'Could not verify Microsoft Teams availability for the host.'
  } else if (teamsHostStatus === 'unavailable') {
    teamsIssue =
      'The host needs a Microsoft 365 work or school calendar selected for booking write-back.'
  } else if (teamsHostStatus !== 'ready') {
    teamsIssue =
      teamsHostStatus === 'checking'
        ? 'Checking Microsoft Teams availability…'
        : 'Could not verify Microsoft Teams availability for the host.'
  }
  const ownSchedule =
    me.organization.personal ||
    (draft.hostUserIds.length === 1 && draft.hostUserIds[0] === me.user.id)
  const recurrenceSupported = draft.bookingMode !== 'group' && !draft.payment.enabled
  // On a new event type the slug follows the title until it is edited by hand.
  const [slugTouched, setSlugTouched] = useState(eventType !== null)
  const [slugSuffix, setSlugSuffix] = useState<string | null>(null)
  const [errors, setErrors] = useState<FieldErrors>({})
  const [formError, setFormError] = useState<UiText | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [saving, setSaving] = useState(false)
  const [status, setStatus] = useState<UiText>(message ?? '')
  const statusRef = useRef<HTMLParagraphElement>(null)
  const formRef = useRef<HTMLFormElement>(null)
  const { hash } = useLocation()
  useEffect(() => {
    if (!hash) return
    const field = document.getElementById(hash.slice(1))
    if (field && formRef.current?.contains(field)) {
      revealSetting(field)
      field.focus()
      field.scrollIntoView?.({ block: 'center' })
    }
  }, [hash])
  const focusedAttempt = useRef(0)
  // Fields stay mounted in disclosures, so opening a group cannot reset its values.
  // Run after ErrorSummary's effect: a hidden invalid field takes focus once revealed.
  // Editing a field may prune errors, but only a new submit should reveal/focus them.
  useEffect(() => {
    if (!attempt || focusedAttempt.current === attempt) return
    focusedAttempt.current = attempt
    let hiddenField: HTMLElement | null = null
    for (const id of Object.keys(errors)) {
      const field = document.getElementById(id) ?? document.getElementById(`${id}-error`)
      if (!field || !formRef.current?.contains(field)) continue
      if (revealSetting(field)) hiddenField ??= field
    }
    if (hiddenField) hiddenField.focus()
  }, [attempt, errors])
  const mounted = useMounted()
  const [readiness, retryReadiness, invalidateReadiness, shareReadiness] = useEditorReadiness(
    me,
    saved,
    contextChanged,
  )

  const dirty = comparable(draft) !== comparable(baseline)
  useUnsavedChanges(dirty)

  const unchangedPool =
    saved !== null &&
    draft.schedulingType === baseline.schedulingType &&
    [...draft.hostUserIds].sort().join() === [...baseline.hostUserIds].sort().join()

  const editing = saved !== null

  function set<K extends keyof EventTypeDraft>(name: K, value: EventTypeDraft[K]) {
    invalidateReadiness()
    setDraft((d) => ({
      ...d,
      [name]: value,
      ...((name === 'autoCreateMeet' || name === 'autoCreateZoom') &&
        d.locationKind !== (name === 'autoCreateMeet' ? 'google_meet' : 'zoom') && {
          locationOptions: orderedLocations(d).map((option) => {
            if (option.kind !== (name === 'autoCreateMeet' ? 'google_meet' : 'zoom')) return option
            const { autoCreate: _automatic, ...rest } = option
            return value ? { ...rest, autoCreate: true as const } : rest
          }),
        }),
      ...(name === 'locationKind' && changeLocationKind(d, value as LocationKind | '')),
      ...(name === 'durationMinutes' &&
        !slugTouched && {
          slug: suggestedBookingSlug(d.title, String(value)),
        }),
    }))
    if (
      [
        'minimumNoticeMinutes',
        'bookingWindowDays',
        'bufferBeforeMinutes',
        'bufferAfterMinutes',
      ].includes(name)
    ) {
      setErrors((current) => {
        if (!current[name]) return current
        const next = { ...current }
        const problem = validateDraft({ ...draft, [name]: value }, baseline)[name]
        if (problem) next[name] = problem
        else delete next[name]
        return next
      })
    }
    if (name === 'recurrence') {
      setErrors((current) => {
        const next = { ...current }
        for (const id of Object.keys(recurrenceLabels)) delete next[id]
        return next
      })
    }
    setStatus('')
  }

  function activatePool(id: string) {
    return api.POST('/api/v1/event-types/{id}/round-robin/activate', {
      params: { path: { id } },
      body: {},
      headers,
    })
  }

  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    if (!canSave) return
    // Display-unit choices are local presentation, not a reason to write stale settings.
    if (saved && !dirty) {
      setStatus('No changes to save.')
      statusRef.current?.focus()
      return
    }
    setAttempt((n) => n + 1)
    setFormError(null)
    setStatus('')
    const problems = validateDraft(draft, baseline)
    // A dormant configuration can retain an invalid old pool during metadata-only saves.
    if (saved?.schedulingType === 'round_robin' && unchangedPool) delete problems.hosts
    if (
      !me.organization.personal &&
      draft.schedulingType === 'individual' &&
      draft.hostUserIds.length !== 1
    )
      problems.hosts = 'Choose exactly one required host.'
    if (draft.payment.enabled) {
      if (!paymentSupported) problems.payment = unsupportedPayment
      else if (!paymentReason)
        Object.assign(problems, validatePayment(draft.payment, draft.allowedDurationsMinutes))
      else if (toPatchInput(draft, baseline).payment !== undefined) problems.payment = paymentReason
    }
    const recurrenceChanged =
      showRecurrence &&
      comparableRecurrence(draft.recurrence) !== comparableRecurrence(baseline.recurrence)
    if (recurrenceChanged)
      Object.assign(problems, validateRecurrence(draft.recurrence, recurrenceSupported))
    setErrors(problems)
    if (Object.keys(problems).length > 0) return
    // The fields are locked until the answer comes, so it cannot overwrite later edits.
    // Focus moves off them first (a disabled field drops it) to the status, which says so.
    setStatus('Saving…')
    invalidateReadiness()
    statusRef.current?.focus()
    setSaving(true)
    const body = saved ? toPatchInput(draft, baseline, usesEffective) : toInput(draft)
    // An untouched or unavailable setting must preserve concurrent changes on the server.
    if (recurrenceChanged) body.recurrence = recurrenceInput(draft.recurrence)
    try {
      if (usesEffective) {
        if (!saved && !canChangeHostSettings) {
          // The server supplies the caller as the individual event's host.
          delete body.hosts
          delete body.schedulingType
          delete body.conferenceOrganizer
          delete body.scheduleId
          delete body.zoomConnectionId
        }
        if (saved && Object.keys(body).some((field) => !can(patchPermission(field)))) {
          setStatus("You don't have permission to do that.")
          setSaving(false)
          return
        }
      }
      if (saved) {
        const updated = await unwrap(
          api.PATCH('/api/v1/event-types/{id}', {
            params: { path: { id: saved.id } },
            body,
            headers,
          }),
        )
        // Left meanwhile: the answer is for a page that is gone.
        if (!mounted.current) return
        const next = draftFromEventType(updated)
        setSaved(updated)
        setBaseline(next)
        setDraft(next)
        setStatus('Saved.')
        setShareFocusVersion((version) => version + 1)
      } else {
        let created: EventType
        try {
          created = await unwrap(api.POST('/api/v1/event-types', { body, headers }))
        } catch (error) {
          // An automatically suggested link should not require a separate naming step
          // when another event already uses it. Preserve links edited by hand.
          if (slugTouched || !(error instanceof RequestError) || error.code !== 'slug_taken')
            throw error
          const suffix = randomHex(4)
          const slug = `${body.slug.slice(0, EVENT_TYPE.slugMaxLength - suffix.length - 1).replace(/-+$/, '')}-${suffix}`
          setDraft((current) => ({ ...current, slug }))
          created = await unwrap(
            api.POST('/api/v1/event-types', { body: { ...body, slug }, headers }),
          )
        }
        // Left meanwhile: don't pull the person away from the page they are on now.
        if (!mounted.current) return
        let notice = msg('Created “{0}”.', { '0': created.title })
        if (offerActivation && activateOnCreate && created.schedulingType === 'round_robin') {
          setStatus('Activating…')
          try {
            await unwrap(activatePool(created.id))
          } catch (error) {
            // Creation already committed. A retry belongs on the saved pool, never on create.
            notice = msg(activationFailure, { '0': activationReason(error) })
          }
          if (!mounted.current) return
        }
        setBaseline(draft)
        navigate(eventTypePath(created.id), { state: flash(notice) })
        return
      }
    } catch (err) {
      if (!mounted.current) return
      setStatus('')
      const changed = isOrganizationContextChanged(err)
      if (changed) setContextChanged(true)
      const mapped =
        changed || isEntitlementDenied(err)
          ? { fields: {}, message: errorMessage(err) }
          : serverErrors(err, draft)
      setErrors(mapped.fields)
      setFormError(
        Object.keys(mapped.fields).length > 0
          ? null
          : msg('Could not save the event type. {0}', { '0': mapped.message ?? errorMessage(err) }),
      )
      setAttempt((n) => n + 1)
    }
    setSaving(false)
  }

  async function roundRobinAction(action: 'activate' | 'defaults') {
    if (
      !saved ||
      dirty ||
      saving ||
      (action === 'activate' ? !canActivateRoundRobin : !canChangeHostSettings)
    )
      return
    const poolProblem = validateDraft(draft).hosts
    if (poolProblem) {
      setErrors({ hosts: poolProblem })
      setAttempt((n) => n + 1)
      return
    }
    setErrors({})
    setFormError(null)
    setStatus(action === 'activate' ? 'Activating…' : 'Using default availability…')
    invalidateReadiness()
    statusRef.current?.focus()
    setSaving(true)
    try {
      const updated = await unwrap(
        action === 'activate'
          ? activatePool(saved.id)
          : api.PATCH('/api/v1/event-types/{id}', {
              params: { path: { id: saved.id } },
              body: { schedulingType: 'round_robin', hosts: saved.hosts, scheduleId: null },
              headers,
            }),
      )
      if (!mounted.current) return
      const next = draftFromEventType(updated)
      setSaved(updated)
      setBaseline(next)
      setDraft(next)
      setStatus(
        action === 'activate'
          ? 'Round robin activated.'
          : 'Default availability saved. Activate round robin separately when ready.',
      )
      setShareFocusVersion((version) => version + 1)
    } catch (error) {
      if (!mounted.current) return
      setStatus('')
      if (isOrganizationContextChanged(error)) setContextChanged(true)
      setFormError(msg('Could not update round robin. {0}', { '0': errorMessage(error) }))
      setAttempt((n) => n + 1)
    }
    setSaving(false)
  }

  async function remove() {
    if (!saved || !can('event_types.delete')) return
    try {
      await unwrap(
        api.DELETE('/api/v1/event-types/{id}', { params: { path: { id: saved.id } }, headers }),
      )
    } catch (error) {
      if (mounted.current && isOrganizationContextChanged(error)) setContextChanged(true)
      throw error
    }
    if (!mounted.current) return
    setBaseline(draft)
    navigate(PATHS.eventTypes, { state: flash(msg('Deleted “{0}”.', { '0': saved.title })) })
  }

  const { main } = useBookingLinkConfig()
  const previewItem = shareReadiness.status === 'ready' ? shareReadiness.item : undefined
  const previewReasons = previewItem && 'reasonCodes' in previewItem ? previewItem.reasonCodes : []
  const slugPreview = bookingLinkPreview(
    me,
    profile,
    draft.slug.trim(),
    draft.schedulingType,
    draft.hostUserIds.length,
    (offerActivation && activateOnCreate) ||
      (saved?.roundRobinActive === true && previewItem?.activation !== 'inactive'),
    draft.isActive && (saved?.isActive ?? true) && previewItem?.enablement !== 'disabled',
    saved !== null &&
      shareReadiness.status === 'ready' &&
      teamReadinessBlocksSharing(shareReadiness.item),
  )
  const previewUrl = slugPreview.startsWith('/') ? main + slugPreview : null
  const previewPath = previewUrl ? new URL(previewUrl).pathname : ''
  const previewReadinessMessage: MessageKey | null =
    !me.organization.personal &&
    saved !== null &&
    (previewItem?.completeness !== 'complete' ||
      previewItem.summary === 'not_checked' ||
      previewItem.summary === 'check_failed' ||
      previewReasons.some(
        (reason) => reason === 'check_failed' || reason === 'check_not_performed',
      ))
      ? shareReadiness.status === 'loading'
        ? 'Checking configuration…'
        : shareReadiness.status === 'unavailable'
          ? 'Readiness checks are unavailable for this account.'
          : shareReadiness.status === 'error' ||
              previewItem?.summary === 'check_failed' ||
              previewReasons.includes('check_failed')
            ? 'Configuration check failed'
            : 'Configuration not checked'
      : null
  const defaults = emptyDraft()
  const summaries = eventSettingsSummaries(draft, schedules, ownSchedule, {
    t,
    ui,
    locale: displayLocale,
  })
  const changed = (...fields: (keyof EventTypeDraft)[]) =>
    editing &&
    fields.some((field) => JSON.stringify(baseline[field]) !== JSON.stringify(defaults[field]))
  const duration = parseWhole(draft.durationMinutes)
  const customSections = customSettingsCount(draft, defaults, showRecurrence)
  const suggestedSlug = slugSuffix
    ? `${(slugify(draft.slug) || 'event').slice(0, EVENT_TYPE.slugMaxLength - slugSuffix.length - 1).replace(/-+$/, '')}-${slugSuffix}`
    : null

  const settings = (
    <div
      onClickCapture={(event) => {
        const link = (event.target as HTMLElement).closest('a[href^="#"]')
        const id = link?.getAttribute('href')?.slice(1)
        if (!id) return
        const field = document.getElementById(id) ?? document.getElementById(`${id}-error`)
        if (field) revealSetting(field)
      }}
    >
      {activationError && shareFocusVersion === 0 && !saved?.roundRobinActive && (
        <ActivationNotice message={activationError} />
      )}
      {saved && (
        <SavedEventShare
          event={saved}
          me={me}
          profile={profile}
          schedules={schedules}
          disabled={contextChanged}
          focusVersion={shareFocusVersion}
          readiness={shareReadiness}
          retryReadiness={retryReadiness}
        />
      )}
      <form className="editor" ref={formRef} onSubmit={submit} noValidate>
        <ErrorSummary
          errors={errors}
          labels={fieldLabels(draft)}
          message={formError}
          attempt={attempt}
        />

        {!saved && contextChanged && (
          <div className="alert alert-error">
            <p>{t('Your team context changed. Reload before making changes.')}</p>
            <button type="button" className="button button-small" onClick={confirmReload}>
              {t('Reload')}
            </button>
          </div>
        )}
        {saved && (
          <section className="panel" aria-labelledby="saved-readiness-heading">
            <h2 id="saved-readiness-heading">{t('Saved event checks')}</h2>
            {contextChanged ? (
              <>
                <p role="status">{t('Your team context changed. Reload before making changes.')}</p>
                <p>
                  <button type="button" className="button button-small" onClick={confirmReload}>
                    {t('Reload')}
                  </button>
                </p>
              </>
            ) : dirty ? (
              <p role="status">{t('Save your changes to check the updated event type.')}</p>
            ) : readiness.status === 'unavailable' ? (
              <>
                <p>{t('Readiness checks are unavailable for this account.')}</p>
                {me.principal.kind === 'session' && canReadTeamReadiness && (
                  <button type="button" className="button button-small" onClick={retryReadiness}>
                    {t('Retry checks')}
                  </button>
                )}
              </>
            ) : (
              <>
                <p>
                  {t(
                    'These checks describe your saved event type. Available times are confirmed when someone books.',
                  )}
                </p>
                <ConfigurationChecks
                  event={saved}
                  item={readiness.status === 'ready' ? readiness.item : undefined}
                  status={readiness.status === 'unchecked' ? 'ready' : readiness.status}
                  retry={retryReadiness}
                  editor
                />
              </>
            )}
          </section>
        )}

        <fieldset className="form-fieldset" disabled={saving} role="presentation">
          <section className="panel event-basics" aria-labelledby="basics-heading">
            <h2 id="basics-heading">{t('Basics')}</h2>
            <p className="event-settings-summary" title={summaryText(summaries.basics)}>
              {summaryContent(summaries.basics)}
            </p>
            <ReadOnlyFields disabled={!canEditDetails}>
              <div className="stack">
                <Field
                  id="title"
                  label={t('Title')}
                  error={errors.title}
                  hint={text('For example “Intro call”.')}
                >
                  {(props) => (
                    <input
                      {...props}
                      dir="auto"
                      value={draft.title}
                      autoComplete="off"
                      onChange={(e) => {
                        const value = e.target.value
                        invalidateReadiness()
                        setDraft((d) => ({
                          ...d,
                          title: value,
                          ...(!slugTouched && {
                            slug: suggestedBookingSlug(value, d.durationMinutes),
                          }),
                        }))
                        setStatus('')
                      }}
                    />
                  )}
                </Field>
                <Field
                  id="slug"
                  label={t('Booking link')}
                  error={errors.slug}
                  hint={t('Lowercase letters, digits and hyphens. You can change this link.')}
                >
                  {(props) => (
                    <input
                      {...props}
                      aria-describedby={`${props['aria-describedby']} booking-link-status`}
                      className="mono"
                      value={draft.slug}
                      autoComplete="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      onChange={(e) => {
                        setSlugTouched(true)
                        set('slug', e.target.value)
                      }}
                    />
                  )}
                </Field>
                <div id="booking-link-status" className="hint">
                  {previewUrl ? (
                    <span className="booking-link">
                      <span className="mono preview booking-link-path" title={previewUrl}>
                        <span className="booking-link-handle">
                          {previewPath.slice(0, previewPath.lastIndexOf('/'))}
                        </span>
                        <span className="booking-link-slug">
                          {previewPath.slice(previewPath.lastIndexOf('/'))}
                        </span>
                      </span>
                      {(dirty || !saved) && (
                        <span>{t('Save your changes before sharing this address.')}</span>
                      )}
                    </span>
                  ) : (
                    <span>{ui(slugPreview)}</span>
                  )}
                  {previewReadinessMessage && (
                    <p>
                      {t(previewReadinessMessage)}{' '}
                      <a href="#saved-readiness-heading">{t('Review saved event checks')}</a>
                    </p>
                  )}
                </div>
                <fieldset className="duration-presets">
                  <legend>{t('Default duration presets')}</legend>
                  {[15, 30, 45, 60].map((minutes) => (
                    <button
                      key={minutes}
                      type="button"
                      className="button button-small"
                      aria-pressed={Number(draft.durationMinutes) === minutes}
                      disabled={
                        draft.allowedDurationsMinutes.length >= EVENT_TYPE.maxAllowedDurations &&
                        !draft.allowedDurationsMinutes.includes(minutes)
                      }
                      onClick={() => {
                        set('durationMinutes', String(minutes))
                        if (draft.allowedDurationsMinutes.length <= 1)
                          set('allowedDurationsMinutes', [minutes])
                        else if (!draft.allowedDurationsMinutes.includes(minutes))
                          set(
                            'allowedDurationsMinutes',
                            [...draft.allowedDurationsMinutes, minutes].sort((a, b) => a - b),
                          )
                      }}
                    >
                      {t('{minutes} minutes', { minutes })}
                    </button>
                  ))}
                  <button
                    type="button"
                    className="button button-small"
                    onClick={() => {
                      const inputId =
                        draft.allowedDurationsMinutes.length > 1
                          ? 'duration-to-add'
                          : 'durationMinutes'
                      const input = document.getElementById(inputId)
                      if (input) {
                        revealSetting(input)
                        input.focus()
                      }
                    }}
                  >
                    {t('Custom duration')}
                  </button>
                </fieldset>
                {draft.allowedDurationsMinutes.length >= EVENT_TYPE.maxAllowedDurations && (
                  <p className="hint">
                    {t(
                      'All 12 lengths are in use. Remove a length in Additional durations before adding another.',
                    )}
                  </p>
                )}
                <Field
                  id="durationMinutes"
                  label={t('Duration (minutes)')}
                  error={errors.durationMinutes}
                >
                  {(props) =>
                    draft.allowedDurationsMinutes.length > 1 ? (
                      <select
                        {...props}
                        value={draft.durationMinutes}
                        onChange={(event) => set('durationMinutes', event.target.value)}
                      >
                        {draft.allowedDurationsMinutes.map((minutes) => (
                          <option key={minutes} value={minutes}>
                            {formatMinutes(minutes, displayLocale)}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        {...props}
                        inputMode="numeric"
                        value={draft.durationMinutes}
                        onChange={(event) => {
                          set('durationMinutes', event.target.value)
                          const minutes = parseWhole(event.target.value)
                          if (
                            minutes !== null &&
                            Number.isInteger(minutes) &&
                            minutes >= RULES.durationMinutes.min &&
                            minutes <= RULES.durationMinutes.max
                          )
                            set('allowedDurationsMinutes', [minutes])
                        }}
                      />
                    )
                  }
                </Field>
                <EntitlementHint keys={['meetings.microsoftTeams']} />
                <LocationFields draft={draft} errors={errors} set={set} teamsIssue={teamsIssue} />
              </div>
            </ReadOnlyFields>
            <SettingsGroup
              label="Location options and conferencing"
              summary={summaries.locations}
              disabled={!canEditDetails && !canChangeHostSettings}
              initiallyOpen={
                editing &&
                ((saved?.locations?.length ?? 0) > 1 ||
                  saved?.locations?.some((option) => Boolean(option.label)) ||
                  orderedLocations(baseline).some((option) => option.kind === 'microsoft_teams') ||
                  baseline.autoCreateZoom ||
                  baseline.autoCreateMeet)
              }
            >
              <h3 id="location-heading" tabIndex={-1}>
                {t('Location')}
              </h3>
              <EntitlementHint
                keys={['meetings.zoom', 'meetings.googleMeet', 'meetings.microsoftTeams']}
              />
              <ReadOnlyFields disabled={!canEditDetails && canChangeHostSettings}>
                <OrderedLocationsEditor
                  draft={draft}
                  errors={errors}
                  set={set}
                  teamsIssue={teamsIssue}
                />
              </ReadOnlyFields>
              {orderedLocations(draft).some((option) => option.kind === 'zoom') && (
                <ZoomMeetingFields
                  draft={{ ...draft, autoCreateZoom: hasAutomaticLocation(draft, 'zoom') }}
                  errors={errors}
                  set={set}
                  enabled={automaticZoom}
                  userId={me.user.id}
                  personal={me.organization.personal}
                  session={me.principal.kind === 'session'}
                  canEditLocation={canEditDetails}
                  canChangeAccount={canChangeHostSettings || !usesEffective}
                />
              )}
              {orderedLocations(draft).some((option) => option.kind === 'google_meet') && (
                <div>
                  <label className="checkbox">
                    <input
                      type="checkbox"
                      checked={hasAutomaticLocation(draft, 'google_meet')}
                      disabled={
                        !canEditDetails ||
                        ((!automaticGoogleMeet || meetDenied) &&
                          !hasAutomaticLocation(draft, 'google_meet'))
                      }
                      onChange={(e) => set('autoCreateMeet', e.target.checked)}
                    />
                    {t('Create a unique Google Meet link for each booking')}
                  </label>
                  <p className="hint">
                    {t(
                      automaticGoogleMeet && !meetDenied
                        ? 'The organizer needs an owned, Meet-capable Google calendar. Other hosts can receive invitations without connecting a calendar. Configured Google calendars get ordinary copies after the link is ready.'
                        : 'Automatic creation is unavailable on this instance or meeting mode. You can keep the provider label or use your own meeting link.',
                    )}
                  </p>
                </div>
              )}
            </SettingsGroup>
          </section>
          {!editing &&
            draft.schedulingType === 'individual' &&
            ownSchedule &&
            schedules.length === 0 && (
              <p className="hint">
                {noScheduleHint[0]}
                <Link to={PATHS.newSchedule}>{t('Set your availability')}</Link>
                {noScheduleHint[1]}
              </p>
            )}
          {!me.organization.personal &&
            teamRoleUnresolved &&
            (access.status === 'loading' ? (
              <p role="status">{t('Loading your team role…')}</p>
            ) : (
              <div role="alert">
                <p>{t('Could not load your team role.')}</p>
                <button type="button" onClick={access.reload}>
                  {t('Try again')}
                </button>
              </div>
            ))}
          {showHosts && (
            <SettingsGroup label="Hosts" summary={summaries.hosts} initiallyOpen={editing}>
              <EntitlementHint keys={['team.roundRobin', 'team.collective']} />
              {!me.organization.personal && showHostPicker && (
                <HostAssignment
                  organizationId={me.organization.id}
                  currentUserId={me.user.id}
                  role={usesEffective ? (canReadTeamReadiness ? role : null) : role}
                  effectiveReadiness={usesEffective ? canReadTeamReadiness : undefined}
                  canListCandidates={canListCandidates}
                  canAssign={canChangeHostSettings}
                  knownHosts={knownHosts}
                  draft={draft}
                  error={errors.hosts}
                  organizerError={errors.conferenceOrganizer}
                  set={set}
                  onTeamsReadiness={setTeamsHost}
                />
              )}
              {!me.organization.personal &&
                !showHostPicker &&
                (usesEffective || access.status === 'ready') && (
                  <ReadOnlyHosts
                    draft={draft}
                    me={me}
                    role={role}
                    onReload={confirmReload}
                    usesEffective={usesEffective}
                  />
                )}

              {!me.organization.personal &&
                (saved?.schedulingType === 'round_robin' ||
                  (canChangeHostSettings && draft.schedulingType === 'round_robin')) && (
                  <section className="panel" aria-labelledby="round-robin-heading">
                    <h2 id="round-robin-heading">{t('Round-robin activation')}</h2>
                    {offerActivation ? (
                      <>
                        <label className="checkbox">
                          <input
                            type="checkbox"
                            checked={activateOnCreate}
                            aria-describedby="activate-on-create-hint"
                            onChange={(event) => setActivateOnCreate(event.target.checked)}
                          />
                          {t('Make this available for booking as soon as it is created')}
                        </label>
                        <p className="hint" id="activate-on-create-hint">
                          {t('Uses each selected host’s default availability.')}
                        </p>
                      </>
                    ) : (
                      <p>
                        {t(
                          saved?.roundRobinActive && saved.schedulingType === 'round_robin'
                            ? 'Active'
                            : 'Needs activation',
                        )}
                      </p>
                    )}
                    {!offerActivation && !roundRobinDenied && (
                      <p>
                        {t(
                          'Save the pool first, then activate it here. Saving changes never activates a dormant pool.',
                        )}
                      </p>
                    )}
                    {!usesEffective && access.status === 'ready' && !showHostPicker && (
                      <p>{t('Only team owners and admins can change host assignments.')}</p>
                    )}
                    {!roundRobinDenied &&
                      (canChangeHostSettings || canActivateRoundRobin) &&
                      saved?.schedulingType === 'round_robin' &&
                      !saved.roundRobinActive && (
                        <>
                          {canChangeHostSettings && (
                            <>
                              <p>
                                {t(
                                  'This uses each selected host’s current default availability. Activation is a separate action.',
                                )}
                              </p>
                              <button
                                type="button"
                                disabled={dirty || saving}
                                onClick={() => roundRobinAction('defaults')}
                              >
                                {t('Use hosts’ default availability')}
                              </button>
                            </>
                          )}
                          {canActivateRoundRobin && (
                            <button
                              type="button"
                              className="button button-primary"
                              disabled={dirty || saving}
                              onClick={() => roundRobinAction('activate')}
                            >
                              {t('Activate round robin')}
                            </button>
                          )}
                          {dirty && <p>{t('Save your changes before using these actions.')}</p>}
                        </>
                      )}
                  </section>
                )}
            </SettingsGroup>
          )}
          <SettingsGroup
            label="When people can book"
            summary={summaries.timing}
            initiallyOpen={changed(
              'scheduleId',
              'slotStepMinutes',
              'minimumNoticeMinutes',
              'bookingWindowDays',
              'maxBookingsPerDay',
              'maxBookingsPerWeek',
              'maxBookingsPerMonth',
              'bufferBeforeMinutes',
              'bufferAfterMinutes',
            )}
          >
            <section className="panel" aria-labelledby="rules-heading">
              <h2 id="rules-heading">{t('When people can book')}</h2>
              <div className="stack">
                {draft.schedulingType === 'round_robin' ? (
                  <p>
                    {t(
                      'Each pool member uses their current default availability. An available member is assigned when someone books.',
                    )}
                  </p>
                ) : draft.schedulingType === 'collective' ? (
                  <p>
                    {t(
                      'Each required host uses their current default schedule. Times are offered only when every host offers the same start and end.',
                    )}
                  </p>
                ) : !me.organization.personal && draft.hostUserIds.length === 0 ? (
                  <p>{t('Choose exactly one required host.')}</p>
                ) : !ownSchedule ? (
                  <p>
                    {t(
                      'Ask this member to review their personal working hours and calendars. Only they can change their private schedule.',
                    )}{' '}
                    <Link to={`${PATHS.teamMembers}#team-members`}>{t('Review member setup')}</Link>
                  </p>
                ) : (
                  <Field
                    id="scheduleId"
                    label={t('Schedule')}
                    error={errors.scheduleId}
                    hint={
                      schedules.length === 0 ? (
                        editing ? (
                          <>
                            {noScheduleHint[0]}
                            <Link to={PATHS.newSchedule}>{t('Set your availability')}</Link>
                            {noScheduleHint[1]}
                          </>
                        ) : undefined
                      ) : (
                        <>
                          {scheduleHint[0]}
                          <Link to={PATHS.availability}>{t('Manage schedules')}</Link>
                          {scheduleHint[1]}
                        </>
                      )
                    }
                  >
                    {(props) => (
                      <select
                        {...props}
                        disabled={usesEffective && !canChangeHostSettings}
                        value={draft.scheduleId}
                        onChange={(e) => set('scheduleId', e.target.value)}
                      >
                        <option value="">
                          {t('Your default schedule')}
                          {defaultName(schedules)
                            ? t(' ({detail})', { detail: defaultName(schedules) ?? '' })
                            : ''}
                        </option>
                        {schedules.map((s) => (
                          <option key={s.id} value={s.id} dir="auto">
                            {s.name}
                          </option>
                        ))}
                        {draft.scheduleId && !schedules.some((s) => s.id === draft.scheduleId) && (
                          <option value={draft.scheduleId}>
                            {t('A schedule that no longer exists')}
                          </option>
                        )}
                      </select>
                    )}
                  </Field>
                )}
                <TimingFields
                  className={canEditDetails ? 'field-grid' : 'form-fieldset field-grid'}
                  disabled={!canEditDetails || undefined}
                >
                  <MinutesField
                    id="slotStepMinutes"
                    label={t('Start times every')}
                    optional
                    value={draft.slotStepMinutes}
                    error={errors.slotStepMinutes}
                    onChange={(v) => set('slotStepMinutes', v)}
                    rule={RULES.slotStepMinutes}
                    empty={
                      duration
                        ? t('every {0} (the duration)', {
                            '0': formatMinutes(duration, displayLocale),
                          })
                        : t('the duration')
                    }
                  />
                  <TimeUnitField
                    id="minimumNoticeMinutes"
                    label={t('Minimum notice')}
                    value={draft.minimumNoticeMinutes}
                    error={errors.minimumNoticeMinutes}
                    onChange={(v) => set('minimumNoticeMinutes', v)}
                    rule={RULES.minimumNoticeMinutes}
                    extra={t('How far ahead a meeting must be booked.')}
                  />
                  <TimeUnitField
                    id="bookingWindowDays"
                    label={t('Booking window')}
                    optional
                    storageUnit="days"
                    value={draft.bookingWindowDays}
                    onChange={(value) => set('bookingWindowDays', value)}
                    error={errors.bookingWindowDays}
                    rule={RULES.bookingWindowDays}
                    extra={t('How far into the future invitees can book, in calendar days.')}
                  />
                  <Field
                    id="maxBookingsPerDay"
                    label={t('Daily limit')}
                    optional
                    error={errors.maxBookingsPerDay}
                    hint={t('Bookings per day, {0}–{1}. Empty: no limit.', {
                      '0': RULES.maxBookingsPerDay.min,
                      '1': RULES.maxBookingsPerDay.max,
                    })}
                  >
                    {(props) => (
                      <input
                        {...props}
                        inputMode="numeric"
                        value={draft.maxBookingsPerDay}
                        onChange={(e) => set('maxBookingsPerDay', e.target.value)}
                      />
                    )}
                  </Field>
                  <Field
                    id="maxBookingsPerWeek"
                    label={t('Weekly limit')}
                    optional
                    error={errors.maxBookingsPerWeek}
                    hint={t('Bookings per week, {0}–{1}. Empty: no limit.', {
                      '0': RULES.maxBookingsPerWeek.min,
                      '1': RULES.maxBookingsPerWeek.max,
                    })}
                  >
                    {(props) => (
                      <input
                        {...props}
                        inputMode="numeric"
                        value={draft.maxBookingsPerWeek}
                        onChange={(e) => set('maxBookingsPerWeek', e.target.value)}
                      />
                    )}
                  </Field>
                  <Field
                    id="maxBookingsPerMonth"
                    label={t('Monthly limit')}
                    optional
                    error={errors.maxBookingsPerMonth}
                    hint={t('Bookings per month, {0}–{1}. Empty: no limit.', {
                      '0': RULES.maxBookingsPerMonth.min,
                      '1': RULES.maxBookingsPerMonth.max,
                    })}
                  >
                    {(props) => (
                      <input
                        {...props}
                        inputMode="numeric"
                        value={draft.maxBookingsPerMonth}
                        onChange={(e) => set('maxBookingsPerMonth', e.target.value)}
                      />
                    )}
                  </Field>
                  <TimeUnitField
                    id="bufferBeforeMinutes"
                    label={t('Buffer before')}
                    value={draft.bufferBeforeMinutes}
                    error={errors.bufferBeforeMinutes}
                    onChange={(v) => set('bufferBeforeMinutes', v)}
                    rule={RULES.bufferBeforeMinutes}
                    extra={t('Free time kept before each meeting.')}
                  />
                  <TimeUnitField
                    id="bufferAfterMinutes"
                    label={t('Buffer after')}
                    value={draft.bufferAfterMinutes}
                    error={errors.bufferAfterMinutes}
                    onChange={(v) => set('bufferAfterMinutes', v)}
                    rule={RULES.bufferAfterMinutes}
                    extra={t('Free time kept after each meeting.')}
                  />
                  <MinutesField
                    id="rescheduleCutoffMinutes"
                    label={t('Invitee reschedule deadline')}
                    optional
                    value={draft.rescheduleCutoffMinutes}
                    error={errors.rescheduleCutoffMinutes}
                    onChange={(v) => set('rescheduleCutoffMinutes', v)}
                    rule={RULES.rescheduleCutoffMinutes}
                    empty={t('until the meeting starts')}
                    extra="How long before the start invitees can no longer reschedule with their booking link. Each booking keeps the deadline it was booked with, and you can still change it yourself."
                  />
                  <MinutesField
                    id="cancelCutoffMinutes"
                    label={t('Invitee cancellation deadline')}
                    optional
                    value={draft.cancelCutoffMinutes}
                    error={errors.cancelCutoffMinutes}
                    onChange={(v) => set('cancelCutoffMinutes', v)}
                    rule={RULES.cancelCutoffMinutes}
                    empty={t('until the meeting starts')}
                    extra="How long before the start invitees can no longer cancel with their booking link. Each booking keeps the deadline it was booked with, and you can still cancel it yourself."
                  />
                  <p className="field-hint">
                    {t('Rescheduling also closes when the cancellation deadline passes.')}
                  </p>
                </TimingFields>
              </div>
            </section>
          </SettingsGroup>
          <SettingsGroup
            label="Booking form"
            summary={summaries.bookingForm}
            disabled={!canEditDetails}
            initiallyOpen={changed('questions', 'allowGuests')}
          >
            <section className="panel" aria-labelledby="questions-heading">
              <h2 id="questions-heading">{t('Booking form')}</h2>
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={draft.allowGuests}
                  onChange={(e) => set('allowGuests', e.target.checked)}
                  aria-describedby="guests-hint"
                />
                {t('Allow invitees to add guests')}
              </label>
              <p className="hint" id="guests-hint">
                {t(
                  'Guests receive confirmation emails and calendar invitations. Off by default; changing this does not remove guests from existing bookings.',
                )}
              </p>
              <QuestionsEditor
                questions={draft.questions}
                onChange={(questions) => set('questions', questions)}
                errors={errors}
              />
            </section>
          </SettingsGroup>

          <SettingsGroup
            label="More settings"
            summary={t('Sections with custom settings: {count}', { count: customSections })}
            initiallyOpen={false}
          >
            <SettingsGroup
              label="Description and visibility"
              summary={summaries.visibility}
              disabled={!canEditDetails}
              initiallyOpen={changed('description', 'position', 'isActive', 'isHidden')}
            >
              <div className="stack">
                <Field
                  id="description"
                  label={t('Description')}
                  optional
                  error={errors.description}
                  hint={t('Shown on the booking page. Line breaks are kept.')}
                >
                  {(props) => (
                    <textarea
                      {...props}
                      rows={4}
                      dir="auto"
                      value={draft.description}
                      onChange={(e) => set('description', e.target.value)}
                    />
                  )}
                </Field>
                <div className="field-grid">
                  <Field
                    id="position"
                    label={t('Position')}
                    error={errors.position}
                    hint={t('Lower numbers come first on your booking page.')}
                  >
                    {(props) => (
                      <input
                        {...props}
                        inputMode="numeric"
                        value={draft.position}
                        onChange={(e) => set('position', e.target.value)}
                      />
                    )}
                  </Field>
                </div>
                <label className="checkbox">
                  <input
                    id="event-enablement"
                    type="checkbox"
                    checked={draft.isActive}
                    onChange={(e) => set('isActive', e.target.checked)}
                  />
                  {t(
                    me.organization.personal
                      ? 'Active: invitees can book it'
                      : 'Enable this event type',
                  )}
                </label>
                <label className="checkbox">
                  <input
                    id="event-visibility"
                    type="checkbox"
                    checked={draft.isHidden}
                    onChange={(e) => {
                      set('isHidden', e.target.checked)
                      if (e.target.checked) setSlugSuffix(randomHex(4))
                      else setSlugSuffix(null)
                    }}
                    aria-describedby="hidden-hint"
                  />
                  {t('Hide from your booking page')}
                </label>
                <p className="hint" id="hidden-hint">
                  {t(
                    me.organization.personal
                      ? 'Anyone who knows or guesses the direct link can still book it. Unlisted is not access control.'
                      : 'Unlisted is not access control. Once this event type is bookable, anyone who knows or guesses its direct link can book it.',
                  )}
                </p>
                {draft.isHidden && suggestedSlug && (
                  <div className="hint">
                    <p>
                      {t(
                        'You can add a random suffix to make the link harder to guess. This is optional.',
                      )}
                    </p>
                    <p className="mono">{suggestedSlug}</p>
                    <button
                      type="button"
                      className="button button-small"
                      onClick={() => {
                        setSlugTouched(true)
                        set('slug', suggestedSlug)
                        setSlugSuffix(null)
                      }}
                    >
                      {t('Use suggested link')}
                    </button>
                  </div>
                )}
              </div>
            </SettingsGroup>

            <SettingsGroup
              label="Group events"
              summary={summaries.group}
              disabled={!canEditDetails}
              initiallyOpen={draft.bookingMode === 'group'}
            >
              <EntitlementHint keys={['booking.group']} />
              <Field id="bookingMode" label={t('Booking mode')} error={errors.bookingMode}>
                {(props) => (
                  <select
                    {...props}
                    value={draft.bookingMode}
                    onChange={(event) =>
                      set('bookingMode', event.target.value as 'individual' | 'group')
                    }
                  >
                    <option value="individual">{t('One invitee per session')}</option>
                    <option value="group" disabled={groupDenied}>
                      {t('Group: multiple invitees per session')}
                    </option>
                  </select>
                )}
              </Field>
              <p className="hint">
                {t(
                  'Group events use one host and 2–100 seats per session. Additional guests and invitee phone locations are unavailable. Booking mode cannot change while upcoming confirmed bookings exist.',
                )}
              </p>
              {draft.bookingMode === 'group' && (
                <Field
                  id="groupCapacity"
                  label={t('Seats per session')}
                  error={errors.groupCapacity}
                >
                  {(props) => (
                    <input
                      {...props}
                      type="number"
                      min={2}
                      max={100}
                      step={1}
                      value={draft.groupCapacity}
                      onChange={(event) => set('groupCapacity', event.target.value)}
                    />
                  )}
                </Field>
              )}
            </SettingsGroup>

            <SettingsGroup
              label="Additional durations"
              summary={summaries.durations}
              disabled={!canEditDetails}
              initiallyOpen={editing && baseline.allowedDurationsMinutes.length > 1}
            >
              <DurationsEditor
                showDefault={false}
                durations={draft.allowedDurationsMinutes}
                defaultDuration={draft.durationMinutes}
                errors={errors}
                onChange={(durations, defaultDuration) => {
                  set('allowedDurationsMinutes', durations)
                  set('durationMinutes', defaultDuration)
                }}
                onDefaultChange={(value) => set('durationMinutes', value)}
              />
            </SettingsGroup>
            <SettingsGroup
              label="Payments"
              disabled={!canEditDetails}
              summary={t(
                draft.payment.enabled
                  ? 'Payment required'
                  : paymentReason
                    ? 'Unavailable'
                    : 'Free booking',
              )}
              initiallyOpen={draft.payment.enabled}
            >
              <PaymentSettings
                payment={draft.payment}
                durations={draft.allowedDurationsMinutes}
                reason={paymentReason}
                errors={errors}
                onChange={(payment) => set('payment', payment)}
              />
            </SettingsGroup>
            {showRecurrence && (
              <SettingsGroup
                label={recurrenceLabels.recurrence}
                summary={t(draft.recurrence.enabled ? 'Enabled' : 'Disabled')}
                initiallyOpen={baseline.recurrence.enabled}
              >
                <EntitlementHint keys={['booking.recurring']} />
                <RecurrenceEditor
                  draft={draft.recurrence}
                  defaultTimeZone={
                    (ownSchedule
                      ? schedules.find((schedule) => schedule.id === draft.scheduleId)?.timeZone
                      : undefined) ??
                    schedules.find((schedule) => schedule.isDefault)?.timeZone ??
                    profile?.timeZone ??
                    ''
                  }
                  supported={recurrenceSupported}
                  errors={errors}
                  onChange={(recurrence) => set('recurrence', recurrence)}
                />
              </SettingsGroup>
            )}
            <SettingsGroup
              label="Booking waitlist"
              summary={summaries.waitlist}
              initiallyOpen={changed('waitlistEnabled')}
            >
              <EntitlementHint keys={['booking.waitlist', 'waitlist.livePerEvent']} />
              <WaitlistEditor
                enabled={draft.waitlistEnabled}
                supported={
                  draft.schedulingType === 'individual' &&
                  (me.organization.personal
                    ? draft.hostUserIds.length <= 1
                    : draft.hostUserIds.length === 1)
                }
                eventTypeId={saved?.id}
                savedVersion={shareFocusVersion}
                errors={errors}
                disabled={contextChanged}
                onChange={(enabled) => set('waitlistEnabled', enabled)}
              />
            </SettingsGroup>
            <SettingsGroup
              label="Reminders and follow-ups"
              summary={summaries.notifications}
              disabled={!canEditNotifications}
              initiallyOpen={changed('notifications', 'smsRemindersEnabled')}
            >
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={draft.smsRemindersEnabled}
                  onChange={(e) => set('smsRemindersEnabled', e.target.checked)}
                />
                {t('SMS reminders')}
              </label>
              <p className="hint">
                {t(
                  smsRemindersAvailable === true
                    ? 'SMS reminders are available for invitees who consent. Sender and carrier charges are managed by your operator.'
                    : smsRemindersAvailable === false
                      ? 'SMS reminders are not configured on this instance.'
                      : 'SMS availability is unknown.',
                )}
              </p>
              <NotificationsEditor
                notifications={draft.notifications}
                errors={errors}
                hostNotesEnabled={followUpHostNotesEnabled}
                onChange={(notifications) => {
                  set('notifications', notifications)
                  setErrors((current) => pruneNotificationErrors(current, notifications))
                }}
              />
            </SettingsGroup>
            <SettingsGroup
              label="After booking"
              summary={summaries.afterBooking}
              disabled={!canEditRedirect}
              initiallyOpen={changed(
                'successRedirectUrl',
                'successRedirectParameters',
                'includeInviteePersonalData',
                'allowEmbedParent',
              )}
            >
              <SuccessRedirectEditor draft={draft} errors={errors} set={set} />
            </SettingsGroup>

            {saved && can('one_time_links.read') && (
              <OneTimeLinks event={saved} disabled={contextChanged} />
            )}
          </SettingsGroup>
        </fieldset>

        {!editing && (
          <div className="form-actions">
            <Link to={PATHS.eventTypes} className="button">
              {t('Cancel')}
            </Link>
          </div>
        )}
        {canSave && (
          <StickyFormActions>
            <button type="submit" className="button button-primary" disabled={saving}>
              {saving ? t('Saving…') : editing ? t('Save changes') : t('Create event type')}
            </button>
            <p className="form-status" role="status" tabIndex={-1} ref={statusRef}>
              {uiText(status || (dirty && editing ? 'Unsaved changes' : ''))}
            </p>
          </StickyFormActions>
        )}
        {editing && (
          <div className="form-actions">
            <Link to={PATHS.eventTypes} className="button">
              {t('Back to event types')}
            </Link>
          </div>
        )}
      </form>

      {saved && can('event_types.delete') && (
        <section className="panel panel-danger" aria-labelledby="delete-heading">
          <h2 id="delete-heading">{t('Delete this event type')}</h2>
          <p>
            {t(
              'Its booking link stops working at once. Bookings already made are kept, and you can still see them under Bookings.',
            )}
          </p>
          <ConfirmAction
            label={t('Delete event type')}
            prompt={
              <UserContentMessage
                message="Delete “{0}”? This cannot be undone."
                values={{ '0': saved.title }}
              />
            }
            confirmLabel={t('Delete event type')}
            busyLabel={t('Deleting…')}
            failure={t('Could not delete the event type.')}
            onConfirm={remove}
          />
        </section>
      )}
    </div>
  )

  return (
    <>
      <p className="breadcrumb">
        <Link to={PATHS.eventTypes}>{t('Event types')}</Link>
      </p>
      <PageHeader
        title={
          saved ? (
            <UserContentMessage message="Edit “{0}”" values={{ '0': saved.title }} />
          ) : (
            t('New event type')
          )
        }
        lede={t('Set the booking details, questions and availability for this event type.')}
      />
      <EventTypeEditorLayout
        draft={draft}
        me={me}
        profile={profile}
        smsRemindersAvailable={smsRemindersAvailable}
        payment={
          !paymentReason &&
          Object.keys(validatePayment(draft.payment, draft.allowedDurationsMinutes)).length === 0
            ? paymentInput(draft.payment, draft.allowedDurationsMinutes)
            : null
        }
        canReadBranding={
          me.principal.kind === 'session' &&
          teamPageAllows(
            me,
            'branding.read',
            me.organization.personal ||
              (access.status === 'ready' &&
                access.roles?.some((teamRole) => teamRole === 'owner' || teamRole === 'admin') ===
                  true),
          )
        }
      >
        {settings}
      </EventTypeEditorLayout>
    </>
  )
}

const defaultName = (schedules: Schedule[]) => schedules.find((s) => s.isDefault)?.name

/** What the booking link will be, or why there is none yet. */
function bookingLinkPreview(
  me: Me,
  profile: Profile | null,
  slug: string,
  schedulingType: EventType['schedulingType'] = 'individual',
  hostCount = 1,
  roundRobinActive = false,
  isActive = true,
  configurationBlocked = false,
): string {
  if (
    !me.organization.personal &&
    schedulingType === 'round_robin' &&
    (hostCount < 1 || hostCount > 8)
  )
    return 'Choose one to eight pool members to get a round-robin booking link.'
  if (
    !me.organization.personal &&
    schedulingType === 'collective' &&
    (hostCount < 2 || hostCount > 8)
  )
    return 'Choose two to eight required hosts to get a collective booking link.'
  if (!me.organization.personal && schedulingType === 'round_robin' && !roundRobinActive)
    return 'Activate round robin to get a public booking link.'
  if (!me.organization.personal && !isActive)
    return 'This event type is inactive. Enable it and save before sharing.'
  if (!me.organization.personal && configurationBlocked) return 'Configuration needs attention'
  if (!me.organization.personal && !isPublicTeamSlug(me.organization.slug))
    return TEAM_LINK_SLUG_HINT
  if (!me.organization.personal)
    return publicTeamEventPath(me.organization.slug, slug || 'your-link')
  if (!profile) return 'Choose your handle in Settings to get booking links.'
  return publicPagePath(profile.handle, slug || 'your-link')
}

/** A whole number of minutes, with what it amounts to (e.g. "= 1 day 4 h"). */
function MinutesField({
  id,
  label,
  value,
  error,
  onChange,
  rule,
  optional = false,
  empty,
  extra,
}: {
  id: string
  label: string
  value: string
  error: UiText | undefined
  onChange: (value: string) => void
  rule: { min: number; max: number }
  optional?: boolean
  /** What an empty field means, for optional ones. */
  empty?: string
  extra?: MessageKey
}) {
  const { t, ui, locale: displayLocale } = useI18n()

  const minutes = parseWhole(value)
  const amount =
    minutes === null
      ? optional && empty
        ? msg('Empty: {0}.', { '0': empty })
        : ''
      : Number.isSafeInteger(minutes) && minutes >= 60
        ? msg('= {0}.', { '0': formatMinutes(minutes, displayLocale) })
        : ''
  const hint = [
    extra ? ui(extra) : '',
    t('{0}–{1}.', { '0': String(rule.min), '1': rule.max.toLocaleString(displayLocale) }),
    ui(amount),
  ]
    .filter(Boolean)
    .join(displayLocale === 'zh-CN' ? '' : ' ')
  return (
    <Field
      id={id}
      label={t('{0} (minutes)', { '0': label })}
      optional={optional}
      error={error}
      hint={hint}
    >
      {(props) => (
        <input
          {...props}
          inputMode="numeric"
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </Field>
  )
}

function LocationFields({
  draft,
  errors,
  set,
  teamsIssue,
}: {
  draft: EventTypeDraft
  errors: FieldErrors
  set: <K extends keyof EventTypeDraft>(name: K, value: EventTypeDraft[K]) => void
  teamsIssue: MessageKey | undefined
}) {
  const { t, ui } = useI18n()
  const teamsDenied = useEntitlementDenied(['meetings.microsoftTeams'])
  const teamsHint =
    teamsIssue ??
    (draft.locationKind === 'microsoft_teams'
      ? 'Microsoft Teams creates a meeting link for each booking on the host’s Microsoft 365 work or school calendar.'
      : undefined)

  return (
    <div className="stack">
      <Field
        id="location-kind"
        label={t('Where the meeting happens')}
        error={errors['location-kind']}
        hint={!teamsDenied && teamsHint && t(teamsHint)}
      >
        {(props) => (
          <select
            {...props}
            value={draft.locationKind}
            onChange={(e) => set('locationKind', e.target.value as LocationKind | '')}
          >
            {LOCATION_KINDS.map((k) => (
              <option
                key={k.value}
                value={k.value}
                disabled={k.value === 'microsoft_teams' && (teamsDenied || Boolean(teamsIssue))}
              >
                {ui(k.label)}
              </option>
            ))}
          </select>
        )}
      </Field>
      {draft.locationKind === 'phone' && draft.phoneAskInvitee && draft.phone === '' && (
        <p className="hint">{t('Invitee provides a phone number')}</p>
      )}
      {draft.locationKind === 'phone' && !(draft.phoneAskInvitee && draft.phone === '') && (
        <Field
          id="location-phone"
          label={t('Your phone number')}
          error={errors['location-phone']}
          hint={t('In international format, e.g. +14155550123. Invitees see it after booking.')}
        >
          {(props) => (
            <input
              {...props}
              type="tel"
              autoComplete="tel"
              value={draft.phone}
              onChange={(e) => set('phone', e.target.value)}
            />
          )}
        </Field>
      )}
      {draft.locationKind === 'in_person' && (
        <Field
          id="location-address"
          label={t('Address')}
          error={errors['location-address']}
          hint={t('Up to {0} characters on one line.', { '0': EVENT_TYPE.addressMaxLength })}
        >
          {(props) => (
            <input
              {...props}
              autoComplete="street-address"
              dir="auto"
              value={draft.address}
              onChange={(e) => set('address', e.target.value)}
            />
          )}
        </Field>
      )}
      {draft.locationKind === 'link' && (
        <Field
          id="location-url"
          label={t('Meeting link')}
          error={errors['location-url']}
          hint={t('An https:// or http:// link, e.g. to your video room.')}
        >
          {(props) => (
            <input
              {...props}
              type="url"
              inputMode="url"
              value={draft.url}
              onChange={(e) => set('url', e.target.value)}
            />
          )}
        </Field>
      )}
    </div>
  )
}

function teamsCalendarIssue(
  connections: {
    data: Schemas['CalendarConnection'][]
    destinationCalendarId: string | null
    microsoftEnabled: boolean
  } | null,
): MessageKey | undefined {
  if (!connections) return 'Could not verify Microsoft Teams availability for the host.'
  if (connections.microsoftEnabled === false)
    return 'Microsoft Calendar is unavailable on this instance.'
  const microsoft = connections.data.filter((connection) => connection.provider === 'microsoft')
  if (!microsoft.length)
    return 'Connect a Microsoft 365 work or school calendar and select it for booking write-back.'
  const active = microsoft.filter((connection) => connection.status === 'active')
  const destination = active.find((connection) =>
    connection.calendars.some(
      (calendar) =>
        calendar.id === connections.destinationCalendarId &&
        calendar.accessRole === 'owner' &&
        calendar.available,
    ),
  )
  if (destination?.writeAuthorized) return undefined
  if (
    destination
      ? destination.writeAuthorized === undefined
      : active.some((conn) => conn.writeAuthorized === undefined)
  )
    return 'Could not verify Microsoft Teams availability for the host.'
  if (destination || !active.some((connection) => connection.writeAuthorized))
    return 'Reconnect Microsoft Calendar and allow calendar event writes to use Teams.'
  return 'The host needs a Microsoft 365 work or school calendar selected for booking write-back.'
}

// Opening only the inner disclosure still leaves its controls hidden under More settings.
function revealSetting(field: HTMLElement) {
  let revealed = false
  for (
    let group = field.closest('details');
    group;
    group = group.parentElement?.closest('details') ?? null
  ) {
    if (!group.open) {
      group.open = true
      revealed = true
    }
  }
  return revealed
}

// Link history is private and loaded only on request. It is not an event setting.
function customSettingsCount(
  draft: EventTypeDraft,
  defaults: EventTypeDraft,
  showRecurrence: boolean,
) {
  const { reminders, followUps } = draft.notifications
  const reminder = reminders[0]
  const defaultReminder = defaults.notifications.reminders[0]
  return [
    draft.description.trim() ||
      draft.position !== defaults.position ||
      !draft.isActive ||
      draft.isHidden,
    draft.bookingMode === 'group',
    draft.allowedDurationsMinutes.length > 1,
    draft.payment.enabled,
    showRecurrence && draft.recurrence.enabled,
    draft.waitlistEnabled,
    draft.smsRemindersEnabled ||
      followUps.length > 0 ||
      reminders.length !== 1 ||
      reminder?.offsetMinutes !== defaultReminder?.offsetMinutes ||
      reminder?.recipients.invitee !== defaultReminder?.recipients.invitee ||
      reminder?.recipients.host !== defaultReminder?.recipients.host ||
      reminder?.recipients.guests !== defaultReminder?.recipients.guests,
    draft.successRedirectUrl.trim() ||
      draft.successRedirectParameters.length > 0 ||
      draft.includeInviteePersonalData ||
      draft.allowEmbedParent,
  ].filter(Boolean).length
}

/** Native disclosure: keyboard activation and expanded state are provided by the browser. */
function SettingsGroup({
  label,
  summary,
  initiallyOpen,
  disabled,
  children,
}: {
  label: MessageKey
  summary: EventSettingsSummary
  initiallyOpen: boolean
  disabled?: boolean
  children: ReactNode
}) {
  const { t } = useI18n()
  const [open] = useState(initiallyOpen)
  return (
    <details className="panel event-settings-group" open={open}>
      <summary>
        {t(label)}
        <span className="event-settings-summary" title={summaryText(summary)}>
          {summaryContent(summary)}
        </span>
      </summary>
      <div className="stack">
        <ReadOnlyFields disabled={disabled}>{children}</ReadOnlyFields>
      </div>
    </details>
  )
}

function ReadOnlyFields({
  disabled,
  children,
}: {
  disabled?: boolean | undefined
  children: ReactNode
}) {
  return disabled ? (
    <fieldset className="form-fieldset" disabled role="presentation">
      {children}
    </fieldset>
  ) : (
    children
  )
}

function patchPermission(field: string) {
  switch (field) {
    case 'hosts':
    case 'schedulingType':
    case 'scheduleId':
    case 'conferenceOrganizer':
    case 'zoomConnectionId':
      return 'event_types.assign_hosts'
    case 'notifications':
    case 'smsRemindersEnabled':
      return 'event_notifications.update'
    case 'successRedirect':
      return 'event_types.update_success_redirect'
    case 'waitlist':
      return 'waitlists.update_settings'
    default:
      return 'event_types.update'
  }
}

function summaryText(summary: EventSettingsSummary) {
  return typeof summary === 'string' ? summary : summary.text
}

function summaryContent(summary: EventSettingsSummary) {
  return typeof summary === 'string' ? summary : summary.content
}
