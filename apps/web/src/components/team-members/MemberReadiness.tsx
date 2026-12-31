import { Link } from 'react-router'
import { useI18n } from '../../i18n/runtime.tsx'
import type { MessageKey } from '../../i18n/translate.ts'
import { PATHS } from '../../paths.ts'
import type { MemberHealth } from './member-readiness.ts'
import './MemberReadiness.css'

// Only checks known to be fine have no label. Everything else is listed, and a check
// without a result keeps its neutral wording.
const scheduleLabels: Record<MemberHealth['defaultSchedule'], MessageKey | null> = {
  satisfied: null,
  configuration_blocker: 'No default schedule',
  not_applicable: 'Default schedule not checked',
  dependency_unavailable: 'Default schedule needs attention',
  not_checked: 'Default schedule not checked',
  check_failed: 'Default schedule check failed',
}
const calendarLabels: Record<MemberHealth['selectedCalendars'], MessageKey | null> = {
  satisfied: null,
  not_applicable: null,
  configuration_blocker: 'Selected calendars need attention',
  dependency_unavailable: 'Selected calendars need attention',
  not_checked: 'Selected calendars not checked',
  check_failed: 'Selected calendar check failed',
}
const conferenceLabels: Record<MemberHealth['conferenceAccounts'], MessageKey | null> = {
  connected: null,
  not_connected: null,
  attention_required: 'Conference accounts need attention',
  check_failed: 'Conference account check failed',
}

export function healthNotes(health: MemberHealth): MessageKey[] {
  // Undefined means a state this client does not know, never a passed check.
  const label = <State extends string>(
    labels: Record<State, MessageKey | null>,
    state: State,
    unknown: MessageKey,
  ) => (labels[state] === undefined ? unknown : labels[state])
  return [
    label(scheduleLabels, health.defaultSchedule, 'Default schedule not checked'),
    label(calendarLabels, health.selectedCalendars, 'Selected calendars not checked'),
    label(conferenceLabels, health.conferenceAccounts, 'Conference accounts not checked'),
  ].filter((note) => note !== null)
}

export function MemberReadiness({
  health,
  own,
  canManage,
  status,
}: {
  health: MemberHealth | undefined
  own: boolean
  canManage: boolean
  status: 'loading' | 'error' | 'unavailable' | 'ready'
}) {
  const { t } = useI18n()
  const notes = health ? healthNotes(health) : []
  return (
    <section className="member-readiness" aria-label={t('Member readiness')}>
      {status === 'ready' &&
        (health && (own || canManage) ? (
          notes.length === 0 ? (
            <p>{t('Can accept bookings')}</p>
          ) : (
            <ul className="member-readiness-health">
              {notes.map((note) => (
                <li key={note}>{t(note)}</li>
              ))}
            </ul>
          )
        ) : (
          <p className="hint">
            {t(
              !own && !canManage
                ? 'Only team owners and admins can view other members’ readiness.'
                : 'Configuration not checked',
            )}
          </p>
        ))}
      {own && (
        <>
          <p className="hint">
            {t('Your default schedule is reused in every team you belong to.')}
          </p>
          <div className="member-readiness-links">
            <Link to={PATHS.availability}>{t('Configure default schedule')}</Link>
            <Link to={PATHS.calendars}>{t('Configure calendars')}</Link>
            <Link to={PATHS.conferences}>{t('Review conference accounts')}</Link>
          </div>
        </>
      )}
    </section>
  )
}
