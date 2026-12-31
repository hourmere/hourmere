import { useId } from 'react'
import { matchPath, NavLink, useLocation } from 'react-router'
import { LanguageSwitcher, useI18n } from '../i18n/runtime.tsx'
import { PATHS } from '../paths.ts'
import type { Me } from '../session.tsx'
import { useShellDisclosure } from './use-shell-disclosure.ts'

export function AccountMenu({
  user,
  compact,
  navigationOpen,
  confirmLeave,
  onSignOut,
}: {
  user: Me['user']
  compact: boolean
  navigationOpen: boolean
  confirmLeave: () => boolean
  onSignOut: () => Promise<void>
}) {
  const { t } = useI18n()
  const menu = useShellDisclosure({ compact, navigationOpen })
  const labelId = useId()
  const { pathname } = useLocation()
  const inSettings = matchPath({ path: PATHS.settings, end: false }, pathname) !== null

  const initials = (user.name.trim() || user.email)
    .split(/\s+/)
    .slice(0, 2)
    .map((word) => Array.from(word)[0])
    .join('')
    .toUpperCase()

  return (
    <div className="account-menu" {...menu.containerProps}>
      <button
        type="button"
        className="account-toggle"
        aria-current={inSettings && !menu.open ? 'location' : undefined}
        {...menu.triggerProps}
      >
        <span className="account-initials" aria-hidden="true" data-l10n-value="name">
          {initials}
        </span>
        <span className="visually-hidden" id={labelId}>
          {t('Account menu')}
        </span>{' '}
        <span className="account-label">{user.email}</span>
      </button>
      <section
        {...menu.panelProps}
        className="account-panel"
        aria-labelledby={labelId}
        hidden={!menu.open}
      >
        <p className="account-email" title={user.email}>
          {user.email}
        </p>
        <NavLink to={PATHS.settings} className="account-link" onClick={menu.closeAndRestoreFocus}>
          {t('Personal settings')}
        </NavLink>
        <LanguageSwitcher />
        <button
          type="button"
          className="button button-small"
          onClick={() => {
            if (!confirmLeave()) return
            menu.closeAndRestoreFocus()
            void onSignOut()
          }}
        >
          {t('Sign out')}
        </button>
      </section>
    </div>
  )
}
