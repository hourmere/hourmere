import {
  type KeyboardEvent,
  type MouseEvent,
  Suspense,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { Link, matchPath, NavLink, Outlet, useLocation, useOutletContext } from 'react-router'
import { errorMessage } from '../api/errors.ts'
import { useI18n } from '../i18n/runtime.tsx'
import { msg, type UiText } from '../i18n/translate.ts'
import { AppNotFoundPage } from '../pages/NotFound.tsx'
import { PATHS } from '../paths.ts'
import { useMe, useSession } from '../session.tsx'
import { TeamManagementProvider, useTeamManagementAccess } from '../team-management.tsx'
import { routingFormPermissions, teamPageAllows } from '../team-page-permissions.ts'
import { leavesPage, useConfirmLeave } from '../unsaved-changes.tsx'
import { AccountMenu } from './AccountMenu.tsx'
import { JoinedTeamNotice } from './JoinedTeamNotice.tsx'
import { LegalLinks, useInstance } from './LegalLinks.tsx'
import { Logo } from './Logo.tsx'
import { PageSkeleton } from './PageSkeleton.tsx'
import { ShellIcon, type ShellIconName } from './ShellIcon.tsx'
import { SpaceSwitcher } from './SpaceSwitcher.tsx'
import { useShellDisclosure } from './use-shell-disclosure.ts'

const PRIMARY_NAV = [
  { to: PATHS.eventTypes, label: 'Event types', icon: 'event' },
  { to: PATHS.availability, label: 'Availability', icon: 'clock' },
  { to: PATHS.bookings, label: 'Bookings', icon: 'booking' },
  { to: PATHS.meetingPolls, label: 'Meeting polls', icon: 'poll' },
  { to: PATHS.workflows, label: 'Workflows', icon: 'workflow' },
  { to: PATHS.teamBookings, label: 'Team bookings', icon: 'team' },
  { to: PATHS.analytics, label: 'Booking activity', icon: 'activity' },
  { to: PATHS.auditLog, label: 'Audit log', icon: 'audit' },
  { to: PATHS.teamMembers, label: 'Team members', icon: 'team' },
  { to: PATHS.teamSettings, label: 'Team settings', icon: 'settings' },
  { to: PATHS.settings, label: 'Personal settings', icon: 'settings' },
] as const

const INTEGRATION_NAV = [
  { to: PATHS.conferences, label: 'Conference accounts', icon: 'camera' },
  { to: PATHS.calendars, label: 'Calendars', icon: 'calendar' },
  { to: PATHS.apiKeys, label: 'API keys', icon: 'key' },
  { to: PATHS.connectedApps, label: 'Connected apps', icon: 'plug' },
] as const

const ROUTING_FORM_NAV = {
  to: PATHS.routingForms,
  label: 'Routing forms',
  icon: 'routing',
} as const

const WIDE_PAGES: readonly string[] = [...PRIMARY_NAV, ...INTEGRATION_NAV]
  .map(({ to }) => to)
  .filter(
    (to) =>
      to !== PATHS.settings &&
      to !== PATHS.teamSettings &&
      to !== PATHS.teamMembers &&
      to !== PATHS.workflows,
  )

export type AppShellContext = {
  publicUrl?: string | undefined
  workflowsEnabled: boolean | undefined
  routingFormsEnabled: boolean | undefined
  ssoOidcEnabled: boolean | undefined
  ssoSamlEnabled: boolean | undefined
  /**
   * The setting is off, but the server still reports stored SSO state for this session:
   * the read, recovery and trust-reducing views stay available. Undefined while loading.
   */
  ssoStored: boolean | undefined
  showSsoSettings: boolean
  enterpriseDiscoveryReady?: boolean
  scimResourcesEnabled: boolean
  customRolesAvailable?: boolean
  customDomainsEnabled?: boolean
  customRoleRenewalAvailable?: boolean
  accountDeletionEnabled?: boolean | undefined
  teamOwnershipTransferEnabled: boolean
}

const DESKTOP_NAVIGATION = '(min-width: 960px)'

function ShellNavLink({
  to,
  label,
  icon,
  onClick,
}: {
  to: string
  label: string
  icon: ShellIconName
  onClick?: () => void
}) {
  return (
    <li>
      <NavLink to={to} onClick={onClick}>
        <ShellIcon name={icon} />
        <span>{label}</span>
      </NavLink>
    </li>
  )
}

function IntegrationNav({
  pathname,
  compact,
  navigationOpen,
}: {
  pathname: string
  compact: boolean
  navigationOpen: boolean
}) {
  const { t } = useI18n()
  const menu = useShellDisclosure<HTMLUListElement>({ compact, navigationOpen })
  const current = INTEGRATION_NAV.some(({ to }) => matchPath(to, pathname))

  return (
    <section className="integration-nav" aria-label={t('Integrations')}>
      <p className="integration-heading" aria-hidden="true">
        {t('Integrations')}
      </p>
      <div {...menu.containerProps}>
        <button
          type="button"
          className="integration-toggle"
          aria-current={current && !menu.open ? 'location' : undefined}
          {...menu.triggerProps}
        >
          <ShellIcon name="plug" />
          {t('Integrations')}
          <ShellIcon name="chevron" />
        </button>
        <ul {...menu.panelProps} className="integration-links">
          {INTEGRATION_NAV.map((item) => (
            <ShellNavLink
              key={item.to}
              {...item}
              label={t(item.label)}
              onClick={menu.open ? menu.closeAndRestoreFocus : undefined}
            />
          ))}
        </ul>
      </div>
    </section>
  )
}

/** The frame around signed-in pages: header, navigation and the page itself. */
export function AppShell() {
  return (
    <TeamManagementProvider>
      <Shell />
    </TeamManagementProvider>
  )
}

/** Use the shell's instance discovery, before mounting anything that can request a form. */
export function RequireRoutingForms() {
  const enabled = useOutletContext<{ routingFormsEnabled?: boolean } | undefined>()
    ?.routingFormsEnabled
  if (enabled === undefined) return <PageSkeleton />
  return enabled === true ? <Outlet /> : <AppNotFoundPage />
}

function Shell() {
  const { t, ui } = useI18n()
  const teamAccess = useTeamManagementAccess()

  const me = useMe()
  // The shell already discovers instance policies. Use the same response for navigation
  // and the route gates so disabled and older instances make no additional request.
  const instance = useInstance()
  const workflowsEnabled =
    instance.status === 'loading'
      ? undefined
      : instance.status === 'ready' && instance.data?.workflowsEnabled === true
  const routingFormsEnabled =
    instance.status === 'loading'
      ? undefined
      : instance.status === 'ready' && instance.data?.routingFormsEnabled === true
  const managesTeam = teamAccess.status === 'ready' && teamAccess.role !== null
  const ssoOidcEnabled =
    instance.status === 'loading'
      ? undefined
      : instance.status === 'ready' && instance.data?.ssoOidcEnabled === true
  const ssoSamlEnabled =
    instance.status === 'loading'
      ? undefined
      : instance.status === 'ready' && instance.data?.ssoSamlEnabled === true
  const ssoStored =
    ssoOidcEnabled === undefined || ssoSamlEnabled === undefined
      ? undefined
      : !ssoOidcEnabled &&
        !ssoSamlEnabled &&
        (me.sso !== undefined || Boolean(me.ssoRecoveryTeams?.length))
  const managesSpace = me.principal.kind === 'session' && (me.organization.personal || managesTeam)
  const showWorkflows =
    workflowsEnabled === true &&
    (teamPageAllows(me, 'workflows.read', managesSpace) ||
      teamPageAllows(me, 'workflows.create', false) ||
      teamPageAllows(me, 'workflows.preview', false))
  const showRoutingForms =
    routingFormsEnabled === true &&
    (teamPageAllows(me, routingFormPermissions.read, managesSpace) ||
      teamPageAllows(me, routingFormPermissions.create, false))
  const showMeetingPolls = me.organization.personal || managesTeam
  const showAuditLog =
    teamAccess.status === 'ready' &&
    teamAccess.roles?.some((role) => role === 'owner' || role === 'admin') === true
  const { signOut, notice, setNotice } = useSession()
  const [signOutError, setSignOutError] = useState<UiText | null>(null)
  const [spaceError, setSpaceError] = useState<UiText | null>(null)
  const [compact, setCompact] = useState(
    () => window.matchMedia?.(DESKTOP_NAVIGATION).matches === false,
  )
  const [navigationOpen, setNavigationOpen] = useState(false)
  const navigationId = useId()
  const navigationToggle = useRef<HTMLButtonElement>(null)
  const navigationPanel = useRef<HTMLDivElement>(null)
  const resizeFocus = useRef<'toggle' | 'link' | 'account' | null>(null)
  const focusMainAfterClose = useRef(false)
  const main = useRef<HTMLElement>(null)
  const location = useLocation()
  const { pathname } = location
  const canRenewHere =
    me.teamPermissionRenewalRequired === true &&
    [PATHS.eventTypes, PATHS.routingForms, PATHS.workflows].some((path) =>
      matchPath({ path, end: false }, pathname),
    )
  const widePage = WIDE_PAGES.includes(pathname) || matchPath(`${PATHS.eventTypes}/:id`, pathname)
  const previousLocation = useRef(location)
  const confirmLeave = useConfirmLeave()

  useEffect(() => {
    const desktop = window.matchMedia?.(DESKTOP_NAVIGATION)
    if (!desktop) return

    function resize({ matches }: MediaQueryListEvent) {
      const focused = document.activeElement
      if (
        matches &&
        (focused === navigationToggle.current || focused?.matches('.integration-toggle'))
      ) {
        resizeFocus.current = 'link'
      } else if (matches && focused?.closest('.account-menu')) {
        resizeFocus.current = 'account'
      } else if (!matches && navigationPanel.current?.contains(focused)) {
        resizeFocus.current = 'toggle'
      }
      setNavigationOpen(false)
      setCompact(!matches)
    }

    desktop.addEventListener('change', resize)
    return () => desktop.removeEventListener('change', resize)
  }, [])

  useLayoutEffect(() => {
    if (!navigationOpen && focusMainAfterClose.current) {
      focusMainAfterClose.current = false
      main.current?.focus()
    } else if (compact && resizeFocus.current === 'toggle') {
      navigationToggle.current?.focus()
    } else if (resizeFocus.current === 'account') {
      navigationPanel.current?.querySelector<HTMLButtonElement>('.account-toggle')?.focus()
    }
    if (resizeFocus.current === 'link' || navigationOpen) {
      navigationPanel.current?.querySelector<HTMLAnchorElement>('nav a')?.focus()
    }
    resizeFocus.current = null
  }, [compact, navigationOpen])

  // Move focus to the content on a new page, as a full page load would.
  useLayoutEffect(() => {
    const previous = previousLocation.current
    if (previous === location) return
    previousLocation.current = location
    if (previous.pathname !== pathname) {
      setSpaceError(null)
      // The inline panel changes the content's scroll position when it collapses.
      if (navigationOpen) focusMainAfterClose.current = true
      else main.current?.focus()
    } else if (navigationOpen && navigationPanel.current?.contains(document.activeElement)) {
      navigationToggle.current?.focus()
    }
    setNavigationOpen(false)
  }, [location, navigationOpen, pathname])

  function closeNavigation() {
    setNavigationOpen(false)
    navigationToggle.current?.focus()
  }

  function handleNavigationKeys(event: KeyboardEvent<HTMLDivElement>) {
    if (navigationOpen && event.key === 'Escape' && !event.defaultPrevented) {
      event.preventDefault()
      event.stopPropagation()
      closeNavigation()
    }
  }

  // A notice belongs to one page: drop it once the person is elsewhere, also when it arrives
  // after they left. (Not on the page starting over in place, which is what it explains.)
  useEffect(() => {
    if (notice && notice.path !== null && notice.path !== pathname) setNotice(null)
  }, [notice, pathname, setNotice])
  const shownNotice =
    notice && !notice.joinedTeam && (notice.path === null || notice.path === pathname)
      ? notice.message
      : null

  // A link that leaves a page with unsaved changes asks first (see unsaved-changes.tsx).
  // Capturing: this runs before the link's own handler, which then sees the click cancelled.
  function guardLinks(event: MouseEvent<HTMLDivElement>) {
    const anchor = (event.target as Element).closest?.('a[href]')
    if (!(anchor instanceof HTMLAnchorElement) || !leavesPage(event, anchor, location)) return
    if (!confirmLeave()) {
      event.preventDefault()
      event.stopPropagation()
    }
  }

  async function handleSignOut() {
    setSignOutError(null)
    try {
      await signOut()
    } catch (err) {
      setSignOutError(msg('Could not sign out. {0}', { '0': errorMessage(err) }))
    }
  }

  return (
    <div className="shell" onClickCapture={guardLinks}>
      <a className="skip-link" href="#main">
        {t('Skip to content')}
      </a>
      <header className="topbar">
        <div className="topbar-inner">
          <Link to={PATHS.home} className="brand" aria-label={t('Hourmere home')}>
            <Logo />
          </Link>
          {me.principal.kind === 'session' && (
            <div className="topbar-space">
              <SpaceSwitcher onError={setSpaceError} />
            </div>
          )}
        </div>
      </header>
      {signOutError && (
        <p className="alert alert-error shell-alert" role="alert">
          {ui(signOutError)}
        </p>
      )}
      {spaceError && (
        <div className="alert alert-error shell-alert notice">
          <p role="alert">{ui(spaceError)}</p>
          <button type="button" className="button button-small" onClick={() => setSpaceError(null)}>
            {t('Dismiss')}
          </button>
        </div>
      )}
      <div className="layout">
        {/* biome-ignore lint/a11y/noStaticElementInteractions: Escape is handled for the focused disclosure controls. */}
        <div className="sidebar" data-compact={compact} onKeyDown={handleNavigationKeys}>
          <button
            type="button"
            className="navigation-toggle"
            ref={navigationToggle}
            hidden={!compact}
            aria-expanded={navigationOpen}
            aria-controls={navigationId}
            onClick={() => {
              if (navigationOpen) closeNavigation()
              else setNavigationOpen(true)
            }}
          >
            <ShellIcon name={navigationOpen ? 'close' : 'menu'} />
            {t('Navigation menu')}
          </button>
          <div
            id={navigationId}
            className="sidebar-inner"
            ref={navigationPanel}
            hidden={compact && !navigationOpen}
          >
            <nav className="sidenav" aria-label={t('Main')}>
              <ul className="sidenav-primary">
                {(showRoutingForms ? [...PRIMARY_NAV, ROUTING_FORM_NAV] : PRIMARY_NAV)
                  .filter(({ to }) => {
                    if (to === PATHS.teamBookings) return managesTeam
                    if (to === PATHS.teamMembers)
                      return (
                        !me.organization.personal &&
                        teamAccess.status === 'ready' &&
                        !!teamAccess.roles
                      )
                    if (to === PATHS.teamSettings) return !me.organization.personal
                    if (to === PATHS.meetingPolls) return showMeetingPolls
                    if (to === PATHS.workflows) return showWorkflows
                    if (to === PATHS.auditLog) return showAuditLog
                    return true
                  })
                  .map((item) => (
                    <ShellNavLink key={item.to} {...item} label={t(item.label)} />
                  ))}
              </ul>
              <IntegrationNav
                pathname={pathname}
                compact={compact}
                navigationOpen={navigationOpen}
              />
            </nav>
            <AccountMenu
              user={me.user}
              compact={compact}
              navigationOpen={navigationOpen}
              confirmLeave={confirmLeave}
              onSignOut={handleSignOut}
            />
          </div>
        </div>
        <main
          id="main"
          className={widePage ? 'main-content-wide' : 'main-content'}
          ref={main}
          tabIndex={-1}
        >
          <JoinedTeamNotice />
          {canRenewHere && (
            <div className="alert alert-info">
              <p>
                {t(
                  'Your team permissions changed. Verify your identity to use your current access in this browser.',
                )}
              </p>
              <Link to={`${PATHS.teamMembers}#team-access-renewal-heading`}>
                {t('Renew team access')}
              </Link>
            </div>
          )}
          {shownNotice && (
            <div className="alert alert-info notice">
              <p role={notice?.path === null ? 'status' : 'alert'}>{ui(shownNotice)}</p>
              <button type="button" className="button button-small" onClick={() => setNotice(null)}>
                {t('Dismiss')}
              </button>
            </div>
          )}
          <Suspense fallback={<PageSkeleton />}>
            <Outlet
              context={
                {
                  publicUrl: instance.status === 'ready' ? instance.data?.publicUrl : undefined,
                  workflowsEnabled,
                  routingFormsEnabled,
                  ssoOidcEnabled,
                  ssoSamlEnabled,
                  ssoStored,
                  customRolesAvailable:
                    instance.status === 'ready' && instance.data?.customRolesAvailable === true,
                  customDomainsEnabled:
                    instance.status === 'ready' && instance.data?.customDomainsEnabled === true,
                  customRoleRenewalAvailable:
                    instance.status === 'ready' &&
                    instance.data?.customRoleRenewalAvailable === true,
                  enterpriseDiscoveryReady:
                    instance.status === 'ready' &&
                    typeof instance.data?.ssoOidcEnabled === 'boolean' &&
                    typeof instance.data?.ssoSamlEnabled === 'boolean',
                  scimResourcesEnabled:
                    instance.status === 'ready' && instance.data?.scimResourcesEnabled === true,
                  accountDeletionEnabled:
                    instance.status === 'loading'
                      ? undefined
                      : instance.status === 'ready' &&
                        instance.data?.accountDeletionEnabled === true,
                  teamOwnershipTransferEnabled:
                    instance.status === 'ready' &&
                    instance.data?.teamOwnershipTransferEnabled === true,
                  showSsoSettings:
                    (ssoOidcEnabled === true ||
                      ssoSamlEnabled === true ||
                      (ssoStored === true && me.sso !== undefined)) &&
                    managesTeam &&
                    me.principal.kind === 'session',
                } satisfies AppShellContext
              }
            />
          </Suspense>
        </main>
      </div>
      {instance.status === 'ready' && <LegalLinks {...instance.data} />}
    </div>
  )
}
