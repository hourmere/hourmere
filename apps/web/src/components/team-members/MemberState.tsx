import { Link } from 'react-router'
import { useI18n } from '../../i18n/runtime.tsx'
import type { MessageKey } from '../../i18n/translate.ts'
import { PATHS } from '../../paths.ts'
import type { MenuAction } from '../ActionMenu.tsx'
import { healthNotes } from './MemberReadiness.tsx'
import type { MemberHealth } from './member-readiness.ts'
import './MemberState.css'

// A known problem. A check that failed or never ran says nothing about the member.
const problems: ReadonlySet<MessageKey> = new Set<MessageKey>([
  'No default schedule',
  'Default schedule needs attention',
  'Selected calendars need attention',
  'Conference accounts need attention',
])

/** The state on the right of a member's row: a quiet dot, known problems, or neutral words. */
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
  if (status !== 'ready' || (!own && !canManage)) return null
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

/** The signed-in member's own setup, below their row. A narrow row moves the links to its menu. */
export function MemberSetup() {
  const { t } = useI18n()
  return (
    <div className="row-note member-setup">
      <span>{t('Your default schedule is reused in every team you belong to.')}</span>
      {setupLinks.map(({ key, to, label }) => (
        <Link key={key} to={to} className="row-wide">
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
