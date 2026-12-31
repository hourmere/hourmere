import {
  type KeyboardEvent,
  type MouseEvent,
  Suspense,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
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
import { ShellIcon } from './ShellIcon.tsx'
import { SpaceSwitcher } from './SpaceSwitcher.tsx'
import { useShellDisclosure } from './use-shell-disclosure.ts'

// "Bookings" is "My bookings" here only, to tell it apart from its group and from Team bookings.
const SCHEDULING_NAV = [
  { to: PATHS.eventTypes, label: 'Event types' },
  { to: PATHS.availability, label: 'Availability' },
  { to: PATHS.bookings, label: 'My bookings' },
  { to: PATHS.meetingPolls, label: 'Meeting polls' },
  { to: PATHS.routingForms, label: 'Routing forms' },
  { to: PATHS.workflows, label: 'Workflows' },
] as const

const TEAM_NAV = [
  { to: PATHS.teamBookings, label: 'Team bookings' },
  { to: PATHS.analytics, label: 'Booking activity' },
  { to: PATHS.teamMembers, label: 'Team members' },
  { to: PATHS.teamSettings, label: 'Team settings' },
  { to: PATHS.auditLog, label: 'Audit log' },
] as const

const INTEGRATION_NAV = [
  { to: PATHS.calendars, label: 'Calendars' },
  { to: PATHS.conferences, label: 'Conference accounts' },
  { to: PATHS.apiKeys, label: 'API keys' },
  { to: PATHS.connectedApps, label: 'Connected apps' },
] as const

type NavItem = (typeof SCHEDULING_NAV | typeof TEAM_NAV | typeof INTEGRATION_NAV)[number]

const WIDE_PAGES: readonly string[] = [
  PATHS.eventTypes,
  PATHS.availability,
  PATHS.bookings,
  PATHS.meetingPolls,
  PATHS.teamBookings,
  PATHS.analytics,
  PATHS.auditLog,
  ...INTEGRATION_NAV.map(({ to }) => to),
]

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

const DESKTOP_NAVIGATION = '(min-width: 760px)'

function ShellNavLink({
  to,
  label,
  onClick,
}: {
  to: string
  label: string
  onClick?: (() => void) | undefined
}) {
  return (
    <li>
      <NavLink to={to} onClick={onClick}>
        {label}
      </NavLink>
    </li>
  )
}

/**
 * Destinations under a heading; a group with nothing to show leaves no heading behind.
 * Further items follow a separator, for those that belong under no heading of their own.
 */
function NavGroup({
  heading,
  items,
  further = [],
}: {
  heading: string
  items: readonly NavItem[]
  further?: readonly NavItem[]
}) {
  const { t } = useI18n()
  if (items.length === 0 && further.length === 0) return null
  // Each list keeps its place, not a key taken from its items: a team's first item changes when
  // the person's role arrives, and a new key would replace a link being pressed or focused.
  const list = (entries: readonly NavItem[]) =>
    entries.length > 0 && (
      <ul>
        {entries.map(({ to, label }) => (
          <ShellNavLink key={to} to={to} label={t(label)} />
        ))}
      </ul>
    )
  return (
    <div className="nav-group">
      {/*
        Plain text read before its list. Not a heading, which would sit above the page's own
        outline, and not a label, which would answer to the same name as a page's form field.
      */}
      <p className="nav-heading">{heading}</p>
      {list(items)}
      {list(further)}
    </div>
  )
}

function subscribePageTitle(changed: () => void) {
  const observer = new MutationObserver(changed)
  observer.observe(document.head, { childList: true, characterData: true, subtree: true })
  return () => observer.disconnect()
}

/** The current page's title as the page itself sets it for the browser tab. */
function PageTitle() {
  const title = useSyncExternalStore(subscribePageTitle, () => document.title)
  // The page's own heading names it for assistive technology.
  return (
    <span className="topbar-title" aria-hidden="true">
      {title.replace(/ · Hourmere$/, '')}
    </span>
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
    <section className="nav-group integration-nav" aria-label={t('Integrations')}>
      <p className="nav-heading integration-heading" aria-hidden="true">
        {t('Integrations')}
      </p>
      <div {...menu.containerProps}>
        <button
          type="button"
          className="integration-toggle"
          aria-current={current && !menu.open ? 'location' : undefined}
          {...menu.triggerProps}
        >
          {t('Integrations')}
          <ShellIcon name="chevron" />
        </button>
        <ul {...menu.panelProps} className="integration-links">
          {INTEGRATION_NAV.map((item) => (
            <ShellNavLink
              key={item.to}
              to={item.to}
              label={t(item.label)}
              onClick={menu.open ? menu.closeAndRestoreFocus : undefined}
            />
          ))}
        </ul>
      </div>
    </section>
  )
}

/** The frame around signed-in pages: space switcher, navigation, account and the page itself. */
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
  const visible = (items: readonly NavItem[]) =>
    items.filter(({ to }) => {
      if (to === PATHS.meetingPolls) return showMeetingPolls
      if (to === PATHS.routingForms) return showRoutingForms
      if (to === PATHS.workflows) return showWorkflows
      if (to === PATHS.teamBookings) return managesTeam
      if (to === PATHS.teamMembers)
        return !me.organization.personal && teamAccess.status === 'ready' && !!teamAccess.roles
      if (to === PATHS.teamSettings) return !me.organization.personal
      if (to === PATHS.auditLog) return showAuditLog
      return true
    })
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
    if (!navigationOpen || event.defaultPrevented) return
    if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      closeNavigation()
    } else if (event.key === 'Tab' && !event.altKey && !event.ctrlKey && !event.metaKey) {
      // The rest of the page is inert. Wrap between the toggle and the drawer's last control.
      const controls =
        navigationPanel.current?.querySelectorAll<HTMLElement>('a[href], button, select')
      const order = [navigationToggle.current, ...(controls ?? [])].filter(
        (control) => control && !control.closest('[hidden]'),
      )
      const [first, last] = [order[0], order.at(-1)]
      const focused = document.activeElement
      if (focused === (event.shiftKey ? first : last)) {
        event.preventDefault()
        ;(event.shiftKey ? last : first)?.focus()
      } else if (focused === (event.shiftKey ? order[1] : first)) {
        // The inert space switcher stands between these two.
        event.preventDefault()
        ;(event.shiftKey ? first : order[1])?.focus()
      }
    }
  }

  // Taps on the backdrop or on the inert page land outside both parts of the drawer.
  useEffect(() => {
    if (!navigationOpen) return
    function closeOutside({ target }: Event) {
      if (
        !(target instanceof Node) ||
        navigationPanel.current?.contains(target) ||
        navigationToggle.current?.contains(target)
      )
        return
      setNavigationOpen(false)
      navigationToggle.current?.focus()
    }
    document.addEventListener('click', closeOutside)
    return () => document.removeEventListener('click', closeOutside)
  }, [navigationOpen])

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
      // The open drawer would cover the message and keep it from being announced.
      if (navigationOpen) closeNavigation()
      setSignOutError(msg('Could not sign out. {0}', { '0': errorMessage(err) }))
    }
  }

  return (
    <div className="shell" onClickCapture={guardLinks}>
      <a className="skip-link" href="#main" inert={navigationOpen}>
        {t('Skip to content')}
      </a>
      <div className="layout">
        {/* biome-ignore lint/a11y/noStaticElementInteractions: Escape and Tab are handled for the drawer's focused controls. */}
        <div
          className="sidebar"
          data-compact={compact}
          data-open={navigationOpen}
          onKeyDown={handleNavigationKeys}
        >
          <header className="topbar">
            <button
              type="button"
              className="button button-quiet navigation-toggle"
              ref={navigationToggle}
              hidden={!compact}
              aria-label={t('Navigation menu')}
              aria-expanded={navigationOpen}
              aria-controls={navigationId}
              onClick={() => {
                if (navigationOpen) closeNavigation()
                else setNavigationOpen(true)
              }}
            >
              <ShellIcon name={navigationOpen ? 'close' : 'menu'} />
            </button>
            {compact && <PageTitle />}
            <div className="topbar-space" inert={navigationOpen}>
              {me.principal.kind === 'session' ? (
                <SpaceSwitcher onError={setSpaceError} />
              ) : (
                <Link to={PATHS.home} className="brand" aria-label={t('Hourmere home')}>
                  <Logo />
                </Link>
              )}
            </div>
          </header>
          <div
            id={navigationId}
            className="sidebar-inner"
            ref={navigationPanel}
            hidden={compact && !navigationOpen}
          >
            <nav className="sidenav" aria-label={t('Main')}>
              {/* A personal space has no team, so what it shares with teams joins the first group. */}
              <NavGroup
                heading={t('navigation.scheduling')}
                items={visible(SCHEDULING_NAV)}
                further={me.organization.personal ? visible(TEAM_NAV) : []}
              />
              {!me.organization.personal && (
                <NavGroup heading={t('Team')} items={visible(TEAM_NAV)} />
              )}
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
        <div className="layout-content" inert={navigationOpen}>
          {signOutError && (
            <p className="alert alert-error shell-alert" role="alert">
              {ui(signOutError)}
            </p>
          )}
          {spaceError && (
            <div className="alert alert-error shell-alert notice">
              <p role="alert">{ui(spaceError)}</p>
              <button
                type="button"
                className="button button-small"
                onClick={() => setSpaceError(null)}
              >
                {t('Dismiss')}
              </button>
            </div>
          )}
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
                <button
                  type="button"
                  className="button button-small"
                  onClick={() => setNotice(null)}
                >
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
          {instance.status === 'ready' && <LegalLinks {...instance.data} />}
        </div>
      </div>
    </div>
  )
}
