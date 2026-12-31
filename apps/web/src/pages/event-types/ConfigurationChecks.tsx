import { Link } from 'react-router'
import type { EventType } from '../../api/resources.ts'
import { useI18n } from '../../i18n/runtime.tsx'
import type { MessageKey } from '../../i18n/translate.ts'
import { eventTypePath, PATHS, schedulePath } from '../../paths.ts'
import type { EventReadiness, SelfEventReadiness } from './event-readiness.ts'

type Fix = NonNullable<SelfEventReadiness['signals'][number]['fixKind']> | 'edit_event'
type Issue = { label: MessageKey; fix: Fix | null }
const reasons: Record<string, MessageKey> = {
  default_schedule_required: 'Working hours are missing.',
  host_configuration_required: 'Host settings need attention.',
  host_pool_degraded: 'Some hosts need attention',
  calendar_attention_required: 'Calendar sync needs attention',
  sync_not_ready: 'Selected calendars are waiting for a successful sync.',
  optional_feature_attention_required: 'Automatic meeting settings need attention.',
  unsupported_conflict_provider: 'Selected calendars cannot provide conflict checks.',
}

/** Enablement and activation are separate axes; the main summary can mask these checks. */
function configuration(item: EventReadiness | undefined) {
  const issues: Issue[] = []
  const fixes = new Set<Fix>()
  let unknown = item?.completeness !== 'complete' || item?.summary === 'not_checked'
  let failed = item?.summary === 'check_failed'
  if (item && 'signals' in item) {
    const signals = item.signals.filter(
      (signal) =>
        signal.id !== 'slot_observation' &&
        signal.id !== 'event_enablement' &&
        signal.reasonCode !== 'activation_required',
    )
    unknown ||= signals.length === 0
    for (const signal of signals) {
      if (signal.fixKind) fixes.add(signal.fixKind)
      unknown ||= signal.state === 'not_checked' || signal.state === 'check_failed'
      failed ||= signal.state === 'check_failed'
      if (
        signal.state === 'configuration_blocker' ||
        signal.state === 'dependency_unavailable' ||
        signal.reasonCode === 'host_pool_degraded' ||
        signal.reasonCode === 'unsupported_conflict_provider'
      )
        issues.push({
          label: reasons[signal.reasonCode ?? ''] ?? 'Configuration needs attention',
          fix: signal.fixKind,
        })
    }
  } else if (item) {
    unknown ||= item.summary === 'not_checked' || item.reasonCodes.includes('check_not_performed')
    failed ||= item.reasonCodes.includes('check_failed')
    for (const reason of item.reasonCodes) {
      if (
        reason === 'activation_required' ||
        reason === 'check_failed' ||
        reason === 'check_not_performed'
      )
        continue
      issues.push({ label: reasons[reason] ?? 'Configuration needs attention', fix: null })
    }
  }
  const partial = item?.summary === 'partial_pool'
  unknown ||=
    !issues.length &&
    (item?.summary === 'configuration_blocked' || item?.summary === 'dependency_unavailable')
  const label: MessageKey = failed
    ? 'Configuration check failed'
    : unknown
      ? 'Configuration not checked'
      : partial
        ? 'Some hosts need attention'
        : issues.length
          ? issues.every(
              (issue) =>
                issue.label === 'Calendar sync needs attention' ||
                issue.label === 'Selected calendars are waiting for a successful sync.',
            )
            ? 'Calendar sync needs attention'
            : 'Configuration needs attention'
          : 'Configuration checks passed'
  return {
    issues,
    fixes,
    unknown: unknown || failed,
    label,
    passed: !unknown && !failed && !partial && !issues.length,
  }
}

type Checks = {
  item: EventReadiness | undefined
  status: 'loading' | 'error' | 'ready'
  retry: () => void
}

/**
 * A list row's one-word state: a problem beside the name, a passing or running check at the end
 * of the details line. `ConfigurationChecks` lists everything else below them.
 */
export function ConfigurationStatus({
  item,
  status,
  retry,
  nameId,
  line,
}: Checks & { nameId: string; line: 'title' | 'meta' }) {
  const { t } = useI18n()
  const retryId = `${nameId}-retry`
  if (status === 'loading')
    return (
      line === 'meta' && (
        <span className="row-passing">
          <span role="status" className="row-extra">
            {t('Checking configuration…')}
          </span>{' '}
          <button
            type="button"
            id={retryId}
            aria-labelledby={`${retryId} ${nameId}`}
            className="button button-quiet"
            onClick={retry}
          >
            {t('Retry checks')}
          </button>
        </span>
      )
    )
  if (status === 'error') return null
  const result = configuration(item)
  if (line === 'title')
    return (
      !result.passed &&
      !result.unknown && <span className="badge badge-warning">{t(result.label)}</span>
    )
  return result.passed && <span className="badge badge-success row-spare">{t(result.label)}</span>
}

export function ConfigurationChecks({
  event,
  item,
  status,
  retry,
  editor = false,
  nameId,
}: Checks & {
  event: EventType
  editor?: boolean
  /** In a list row: the record name's element, which completes the name of each action. */
  nameId?: string
}) {
  const { t } = useI18n()
  const named = (key: string) => {
    if (!nameId) return {}
    const id = `${nameId}-${key}`
    return { id, 'aria-labelledby': `${id} ${nameId}` }
  }
  const className = nameId ? 'row-note' : 'table-value event-checks'
  const retryButton = (
    <button
      type="button"
      className={`button ${nameId ? 'button-quiet' : 'button-small'}`}
      onClick={retry}
      {...named('retry')}
    >
      {t('Retry checks')}
    </button>
  )
  if (status !== 'ready')
    return (
      <div className={className}>
        <span className="badge" role="status">
          {t(status === 'loading' ? 'Checking configuration…' : 'Configuration check failed')}
        </span>
        {retryButton}
      </div>
    )
  const result = configuration(item)
  const teamFixes = item && 'fixKinds' in item ? item.fixKinds : []
  const activationOnlyEdit =
    item &&
    'reasonCodes' in item &&
    item.activation === 'inactive' &&
    item.reasonCodes.every((reason) =>
      [
        'activation_required',
        'default_schedule_required',
        'calendar_attention_required',
        'check_not_performed',
        'check_failed',
      ].includes(reason),
    )
  const fixes = new Set<Fix>([
    ...result.fixes,
    ...teamFixes.filter(
      (fix) => fix !== 'retry_summary' && !(fix === 'edit_event' && activationOnlyEdit),
    ),
  ])
  const eventTargets: { path: string; label: MessageKey }[] = []
  if (
    event.ownerUserId === null &&
    result.issues.some((issue) => issue.label === 'Host settings need attention.')
  )
    eventTargets.push({ path: '#hosts-heading', label: 'Review event settings' })
  if (result.issues.some((issue) => issue.label === 'Automatic meeting settings need attention.'))
    eventTargets.push({ path: '#location-heading', label: 'Review meeting settings' })
  if (!eventTargets.length)
    eventTargets.push({ path: '#basics-heading', label: 'Review event settings' })
  const entries: Record<
    Exclude<Fix, 'retry_summary' | 'ask_member'>,
    { path: string; label: MessageKey }
  > = {
    event_editor: { path: eventTypePath(event.id), label: 'Review event settings' },
    edit_event: { path: eventTypePath(event.id), label: 'Review event settings' },
    self_availability: { path: PATHS.availability, label: 'Set working hours' },
    self_schedule: {
      path: event.scheduleId ? schedulePath(event.scheduleId) : PATHS.availability,
      label: 'Review schedule',
    },
    self_calendars: { path: PATHS.calendars, label: 'Review calendar sync' },
    self_identity: { path: PATHS.signIn, label: 'Sign in to verify your identity' },
    self_profile: { path: PATHS.settings, label: 'Review profile' },
    self_conferences: { path: PATHS.conferences, label: 'Review conference accounts' },
  }
  const canRetry = result.unknown || teamFixes.includes('retry_summary')
  // A row shows its state beside the name, so an issue with the same words adds nothing.
  const issues = [...new Set(result.issues.map((issue) => issue.label))].filter(
    (label) => !nameId || label !== result.label,
  )
  const hasLinks = [...fixes].some((fix) => fix === 'ask_member' || Object.hasOwn(entries, fix))
  if (nameId && !result.unknown && !issues.length && !hasLinks && !canRetry) return null
  return (
    <div className={className}>
      {(!nameId || result.unknown) && (
        <span
          className={`badge${result.passed ? ' badge-success' : result.unknown ? '' : ' badge-warning'}`}
        >
          {t(result.label)}
        </span>
      )}
      {editor && item?.enablement === 'disabled' && (
        <>
          <span>{t('Disabled')}</span>
          <a href="#event-enablement">{t('Review enablement')}</a>
        </>
      )}
      {editor && item?.activation === 'inactive' && (
        <>
          <span>{t('Needs activation')}</span>
          <a href="#round-robin-heading">{t('Review round-robin activation')}</a>
        </>
      )}
      {issues.length > 0 && (
        <ul className="event-check-issues">
          {issues.map((label) => (
            <li key={label}>{t(label)}</li>
          ))}
        </ul>
      )}
      {fixes.has('ask_member') && (
        <>
          <span>{t('Ask the hosts to review their personal working hours and calendars.')}</span>
          {editor ? (
            <a href="#hosts-heading">{t('Review hosts')}</a>
          ) : (
            <Link to={`${eventTypePath(event.id)}#hosts-heading`} {...named('hosts')}>
              {t('Review hosts')}
            </Link>
          )}
        </>
      )}
      {[...fixes].map((fix) => {
        if (fix === 'retry_summary' || fix === 'ask_member') return null
        if (editor && (fix === 'event_editor' || fix === 'edit_event'))
          return eventTargets.map((entry) => (
            <a key={`${fix}:${entry.path}`} href={entry.path}>
              {t(entry.label)}
            </a>
          ))
        if (!Object.hasOwn(entries, fix)) return null
        const entry = entries[fix]
        return (
          <Link key={fix} to={entry.path} {...named(fix)}>
            {t(entry.label)}
          </Link>
        )
      })}
      {canRetry && retryButton}
    </div>
  )
}
