import { Link } from 'react-router'
import { useI18n } from '../../i18n/runtime.tsx'
import type { MessageKey } from '../../i18n/translate.ts'
import { PATHS } from '../../paths.ts'
import type { MenuAction } from '../ActionMenu.tsx'
import type { MemberHealth } from './member-readiness.ts'
import './MemberState.css'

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

function healthNotes(health: MemberHealth): MessageKey[] {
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

// A known problem. A check that failed or never ran says nothing about the member.
const problems: ReadonlySet<MessageKey> = new Set<MessageKey>([
  'No default schedule',
  'Default schedule needs attention',
  'Selected calendars need attention',
  'Conference accounts need attention',
])

/** A member's state beside their name: a quiet dot, known problems, or neutral words. */
export function MemberState({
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
  // Only a running check leaves a row without a state; one that failed ends in the neutral words.
  if (status === 'loading' || (!own && !canManage)) return null
  const notes = health ? healthNotes(health) : []
  const passed = health !== undefined && notes.length === 0
  return (
    <section
      className={`member-state ${passed ? 'row-extra' : 'member-state-open'}`}
      aria-label={t('Member readiness')}
    >
      {!health ? (
        <p className="badge">{t('Configuration not checked')}</p>
      ) : passed ? (
        <p className="badge badge-success">{t('Can accept bookings')}</p>
      ) : (
        <ul
          className="member-state-list"
          // biome-ignore lint/a11y/noRedundantRoles: Safari drops list semantics without markers.
          role="list"
        >
          {notes.map((note) => (
            <li key={note} className={problems.has(note) ? 'badge badge-warning' : 'badge'}>
              {t(note)}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

const setupLinks = [
  { key: 'schedule', to: PATHS.availability, label: 'Configure default schedule' },
  { key: 'calendars', to: PATHS.calendars, label: 'Configure calendars' },
  { key: 'conferences', to: PATHS.conferences, label: 'Review conference accounts' },
] as const satisfies readonly { key: string; to: string; label: MessageKey }[]

/** The signed-in member's own setup, below their row. A narrow list row moves the links to its menu. */
export function MemberSetup({ inMenu = true }: { inMenu?: boolean }) {
  const { t } = useI18n()
  return (
    <div className="row-note member-setup">
      <span>{t('Your default schedule is reused in every team you belong to.')}</span>
      {setupLinks.map(({ key, to, label }) => (
        <Link key={key} to={to} className={inMenu ? 'row-wide' : undefined}>
          {t(label)}
        </Link>
      ))}
    </div>
  )
}

export function useSetupActions(): MenuAction[] {
  const { t } = useI18n()
  return setupLinks.map(({ key, to, label }) => ({ key, to, label: t(label), narrowOnly: true }))
}
