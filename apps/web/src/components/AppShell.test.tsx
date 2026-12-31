import { act, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { lazy, type ReactNode, Suspense } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { admin } from '../i18n/catalogues/zh-CN/admin.ts'
import { InterfaceScope } from '../i18n/runtime.tsx'
import { chooseLanguage } from '../i18n/store.ts'
import { registerCatalog } from '../i18n/translate.ts'
import { fakeApi, json } from '../test/fake-api.tsx'
import { UnsavedChangesProvider, useUnsavedChanges } from '../unsaved-changes.tsx'
import { AppShell } from './AppShell.tsx'

registerCatalog(admin)

const session = vi.hoisted(() => ({
  me: {
    user: { id: 'shell-user', name: 'Ada', email: 'shell@example.com' },
    personalOrganizationId: 'personal-space' as string | null,
    organization: { id: 'personal-space', name: 'Ada', slug: 'ada', personal: true },
    principal: { kind: 'session', apiKeyId: null },
  },
  accept: vi.fn(),
  signOut: vi.fn(),
}))

vi.mock('../session.tsx', () => ({
  useMe: () => session.me,
  useSession: () => ({
    accept: session.accept,
    beginContextSwitch: () => vi.fn(),
    signOut: session.signOut,
    notice: null,
    setNotice: vi.fn(),
  }),
}))

beforeEach(() => {
  session.me.organization = { id: 'personal-space', name: 'Ada', slug: 'ada', personal: true }
  session.me.personalOrganizationId = 'personal-space'
  session.me.principal.kind = 'session'
  session.accept.mockClear()
  session.signOut.mockClear()
  fakeApi({})
})

function ShellProviders({ children }: { children: ReactNode }) {
  return (
    <InterfaceScope surface="admin">
      <UnsavedChangesProvider>{children}</UnsavedChangesProvider>
    </InterfaceScope>
  )
}

function shell(path = '/app/event-types', content: ReactNode = <h1>Page content</h1>) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route element={<AppShell />}>
          <Route path="*" element={content} />
        </Route>
      </Routes>
    </MemoryRouter>,
    { wrapper: ShellProviders },
  )
}

function mobileViewport(reducedMotion = false) {
  const desktopQuery = Object.assign(new EventTarget(), { matches: false })
  vi.stubGlobal('matchMedia', (query: string) => {
    if (query === '(prefers-reduced-motion: reduce)') return { matches: reducedMotion }
    if (query !== '(min-width: 960px)') throw new Error(`Unexpected media query: ${query}`)
    return desktopQuery
  })
  return {
    setDesktop(matches: boolean) {
      act(() => {
        desktopQuery.matches = matches
        desktopQuery.dispatchEvent(Object.assign(new Event('change'), { matches }))
      })
    },
  }
}

function mobileMenu(label = 'Navigation menu') {
  const toggle = screen.getByRole('button', { name: label })
  const panel = document.getElementById(toggle.getAttribute('aria-controls') ?? '')
  if (!panel) throw new Error('The toggle must control a panel in the document')
  return { toggle, panel }
}

describe('admin shell layout', () => {
  it('offers space switching only to browser sessions', () => {
    session.me.principal.kind = 'api_key'
    const api = fakeApi({})
    shell()
    expect(screen.queryByRole('button', { name: /^Switch space/ })).toBeNull()
    expect(api.to('GET /api/auth/organization/list')).toHaveLength(0)
    expect(api.to('GET /api/auth/organization/get-active-member')).toHaveLength(0)
  })

  it('keeps navigation and the header mounted while a route chunk suspends', () => {
    const Pending = lazy(() => new Promise<{ default: () => null }>(() => {}))
    render(
      <MemoryRouter initialEntries={['/app/settings']}>
        <Suspense fallback={<p>Outer loading</p>}>
          <Routes>
            <Route element={<AppShell />}>
              <Route path="*" element={<Pending />} />
            </Route>
          </Routes>
        </Suspense>
      </MemoryRouter>,
      { wrapper: ShellProviders },
    )
    expect(screen.queryByRole('banner')).not.toBeNull()
    expect(screen.queryByRole('navigation', { name: 'Main' })).not.toBeNull()
    expect(screen.getByRole('main').querySelector('.page-skeleton')).not.toBeNull()
    expect(screen.queryByText('Outer loading')).toBeNull()
  })

  it.each([
    ['en', 'Main', 'Integrations', 'Event types', 'Calendars'],
    ['zh-CN', '主导航', '集成', '活动类型', '日历'],
  ] as const)(
    'keeps everyday links and groups integrations in %s',
    (language, main, integrations, eventTypes, calendars) => {
      chooseLanguage(language)
      shell('/app/calendars')
      const nav = screen.getByRole('navigation', { name: main })
      const group = within(nav).getByRole('region', { name: integrations })
      expect(within(nav).getByRole('link', { name: eventTypes })).toBeDefined()
      expect(
        within(nav)
          .getAllByRole('link')
          .map((link) => link.getAttribute('href')),
      ).toEqual(
        expect.arrayContaining([
          '/app/event-types',
          '/app/availability',
          '/app/bookings',
          '/app/analytics',
        ]),
      )
      expect(
        within(group).getByRole('link', { name: calendars }).getAttribute('aria-current'),
      ).toBe('page')
      expect(
        within(group)
          .getAllByRole('link')
          .map((link) => link.getAttribute('href')),
      ).toEqual(['/app/conferences', '/app/calendars', '/app/api-keys', '/app/connected-apps'])
      for (const link of within(nav).getAllByRole('link')) {
        expect(link.querySelector('svg[aria-hidden="true"]')).not.toBeNull()
      }
    },
  )

  it('exposes the current integration in the compact navigation disclosure', async () => {
    mobileViewport()
    const user = userEvent.setup()
    shell('/app/api-keys')
    await user.click(mobileMenu().toggle)
    const group = screen.getByRole('region', { name: 'Integrations' })
    const { toggle: trigger, panel: links } = mobileMenu('Integrations')
    const reveal = vi.fn()
    links.scrollIntoView = reveal
    // JSDOM does not switch to :focus-visible on keyboard input.
    const matches = trigger.matches.bind(trigger)
    vi.spyOn(trigger, 'matches').mockImplementation(
      (selector) => selector === ':focus-visible' || matches(selector),
    )
    expect(trigger.getAttribute('aria-current')).toBe('location')
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    trigger.focus()
    await user.keyboard('{Enter}')
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    expect(trigger.getAttribute('aria-current')).toBeNull()
    expect(reveal).toHaveBeenCalledExactlyOnceWith({ block: 'nearest', behavior: 'instant' })
    expect(within(group).getByRole('list')).toBe(links)
    expect(within(links).getByRole('link', { name: 'API keys' }).getAttribute('aria-current')).toBe(
      'page',
    )
    await user.tab()
    expect(document.activeElement).toBe(
      within(links).getByRole('link', { name: 'Conference accounts' }),
    )
    await user.keyboard('{Escape}')
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(trigger.getAttribute('aria-current')).toBe('location')
    expect(document.activeElement).toBe(trigger)
    await user.keyboard('{Enter}')
    await user.click(within(links).getByRole('link', { name: 'Calendars' }))
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(mobileMenu().panel.hidden).toBe(true)
    expect(document.activeElement).toBe(screen.getByRole('main'))
  })

  it.each([
    ['en', 'Account menu', 'Hourmere home', 'Switch space', 'Interface language', 'Sign out'],
    ['zh-CN', '账户菜单', 'Hourmere 主页', '切换空间', '界面语言', '退出登录'],
  ] as const)(
    'opens the %s account menu by keyboard and restores focus on Escape',
    async (language, account, home, switchSpace, languagePicker, signOut) => {
      chooseLanguage(language)
      const user = userEvent.setup()
      shell()
      const header = within(screen.getByRole('banner'))
      expect(header.getByRole('link', { name: home })).toBeDefined()
      expect(header.getByRole('button', { name: new RegExp(`^${switchSpace}`) })).toBeDefined()
      expect(header.queryByRole('combobox')).toBeNull()
      expect(header.queryByRole('button', { name: signOut })).toBeNull()
      expect(header.queryByText(session.me.user.email)).toBeNull()
      const trigger = screen.getByRole('button', { name: account })
      expect(within(trigger).getByText('A').getAttribute('aria-hidden')).toBe('true')
      expect(trigger.getAttribute('aria-expanded')).toBe('false')
      expect(screen.queryByRole('combobox', { name: languagePicker })).toBeNull()
      expect(screen.queryByRole('button', { name: signOut })).toBeNull()
      trigger.focus()
      await user.keyboard('{Enter}')
      expect(trigger.getAttribute('aria-expanded')).toBe('true')
      const panel = screen.getByRole('region', { name: account })
      expect(panel.id).toBe(trigger.getAttribute('aria-controls'))
      const email = within(panel).getByText(session.me.user.email)
      expect(email.title).toBe(session.me.user.email)
      const select = within(panel).getByRole('combobox', { name: languagePicker })
      await user.tab()
      expect(document.activeElement).toBe(select)
      await user.tab()
      expect(document.activeElement).toBe(within(panel).getByRole('button', { name: signOut }))
      await user.keyboard('{Escape}')
      expect(screen.queryByRole('region', { name: account })).toBeNull()
      expect(trigger.getAttribute('aria-expanded')).toBe('false')
      expect(document.activeElement).toBe(trigger)
    },
  )

  it('closes the account menu when clicked again or on pointer and focus outside', async () => {
    const user = userEvent.setup()
    shell()
    const trigger = screen.getByRole('button', { name: 'Account menu' })
    await user.click(trigger)
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    await user.click(trigger)
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(trigger)

    await user.click(trigger)
    await user.click(screen.getByRole('heading', { name: 'Page content' }))
    expect(trigger.getAttribute('aria-expanded')).toBe('false')

    await user.click(trigger)
    const link = within(screen.getByRole('navigation')).getByRole('link', { name: 'Bookings' })
    fireEvent.focusIn(link)
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
  })

  it.each([
    ['/app/event-types', 'main-content-wide'],
    ['/app/availability', 'main-content-wide'],
    ['/app/bookings', 'main-content-wide'],
    ['/app/meeting-polls', 'main-content-wide'],
    ['/app/team/bookings', 'main-content-wide'],
    ['/app/analytics', 'main-content-wide'],
    ['/app/conferences', 'main-content-wide'],
    ['/app/calendars', 'main-content-wide'],
    ['/app/api-keys', 'main-content-wide'],
    ['/app/connected-apps', 'main-content-wide'],
    ['/app/audit-log', 'main-content-wide'],
    ['/app/settings', 'main-content'],
    ['/app/event-types/new', 'main-content-wide'],
    ['/app/event-types/example', 'main-content-wide'],
    ['/app/availability/example', 'main-content'],
    ['/app/bookings/example', 'main-content'],
  ])('applies the content width for %s', (path, className) => {
    shell(path)
    expect(screen.getByRole('main').className).toBe(className)
  })
})

function UnsavedPage() {
  useUnsavedChanges(true)
  return <h1>Unsaved page</h1>
}

describe('the mobile admin navigation', () => {
  it.each([
    ['Account menu', false, 'smooth'],
    ['Account menu', true, 'instant'],
    ['Integrations', false, 'smooth'],
    ['Integrations', true, 'instant'],
  ] as const)('reveals %s on tap (reduced motion: %s)', async (name, reduce, behavior) => {
    mobileViewport(reduce)
    const user = userEvent.setup()
    shell()
    await user.click(mobileMenu().toggle)
    const { toggle, panel } = mobileMenu(name)
    const reveal = vi.fn()
    panel.scrollIntoView = reveal
    await user.pointer({ keys: '[TouchA]', target: toggle })
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(panel.hidden).toBe(false)
    expect(reveal).toHaveBeenCalledExactlyOnceWith({ block: 'nearest', behavior })
    await user.pointer({ keys: '[TouchA]', target: toggle })
    if (name === 'Account menu') expect(panel.hidden).toBe(true)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
  })

  it.each(['Account menu', 'Integrations'])(
    'keeps %s open across swipes but dismisses it on an outside tap',
    async (name) => {
      mobileViewport()
      const user = userEvent.setup()
      shell()
      await user.click(mobileMenu().toggle)
      const { toggle, panel } = mobileMenu(name)
      await user.click(toggle)
      for (const target of [screen.getByRole('navigation'), screen.getByRole('main')]) {
        fireEvent.pointerDown(target, { pointerType: 'touch' })
        fireEvent.pointerCancel(target, { pointerType: 'touch' })
        fireEvent.scroll(target)
        expect(toggle.getAttribute('aria-expanded')).toBe('true')
        expect(panel.hidden).toBe(false)
      }
      await user.pointer({ keys: '[TouchA]', target: screen.getByRole('heading') })
      expect(toggle.getAttribute('aria-expanded')).toBe('false')
      if (name === 'Account menu') expect(panel.hidden).toBe(true)
    },
  )

  it('keeps focus on a persistent integration link when widening and resets the disclosure', async () => {
    const viewport = mobileViewport()
    const user = userEvent.setup()
    shell('/app/calendars')
    const navigation = mobileMenu()
    await user.click(navigation.toggle)
    const { toggle, panel } = mobileMenu('Integrations')
    await user.click(toggle)
    const calendars = within(panel).getByRole('link', { name: 'Calendars' })
    calendars.focus()
    const reveal = vi.fn()
    panel.scrollIntoView = reveal
    viewport.setDesktop(true)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(calendars)
    expect(calendars.getAttribute('aria-current')).toBe('page')
    expect(within(panel).getAllByRole('link')).toHaveLength(4)
    viewport.setDesktop(false)
    expect(document.activeElement).toBe(navigation.toggle)
    await user.click(navigation.toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(reveal).not.toHaveBeenCalled()
  })

  it('restores account focus on Escape and sign-out, and resets with navigation', async () => {
    mobileViewport()
    const user = userEvent.setup()
    shell()
    const navigation = mobileMenu()
    await user.click(navigation.toggle)
    const { toggle, panel } = mobileMenu('Account menu')
    toggle.focus()
    await user.keyboard('{Enter}')
    await user.tab()
    expect(document.activeElement).toBe(within(panel).getByRole('combobox'))
    await user.keyboard('{Escape}')
    expect(panel.hidden).toBe(true)
    expect(document.activeElement).toBe(toggle)
    expect(navigation.panel.hidden).toBe(false)
    await user.keyboard('{Enter}')
    await user.click(within(panel).getByRole('button', { name: 'Sign out' }))
    expect(session.signOut).toHaveBeenCalledOnce()
    expect(panel.hidden).toBe(true)
    expect(document.activeElement).toBe(toggle)
    await user.click(toggle)
    await user.click(navigation.toggle)
    expect(document.activeElement).toBe(navigation.toggle)
    await user.click(navigation.toggle)
    expect(mobileMenu('Account menu').panel.hidden).toBe(true)
  })

  it('returns account focus to the wide toggle when compact navigation closes on resize', async () => {
    const viewport = mobileViewport()
    const user = userEvent.setup()
    shell()
    await user.click(mobileMenu().toggle)
    await user.click(mobileMenu('Account menu').toggle)
    await user.tab()
    expect(document.activeElement).toBe(screen.getByRole('combobox'))
    viewport.setDesktop(true)
    const { toggle, panel } = mobileMenu('Account menu')
    expect(panel.hidden).toBe(true)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(toggle)
  })

  it('does not reveal or retain an unfocused wide account panel when navigation hides', () => {
    const viewport = mobileViewport()
    shell()
    viewport.setDesktop(true)
    const { toggle, panel } = mobileMenu('Account menu')
    const reveal = vi.fn()
    panel.scrollIntoView = reveal
    // Safari can activate a button without focusing it.
    fireEvent.click(toggle)
    expect(panel.hidden).toBe(false)
    viewport.setDesktop(false)
    expect(mobileMenu().panel.hidden).toBe(true)
    expect(reveal).not.toHaveBeenCalled()
    viewport.setDesktop(true)
    expect(mobileMenu('Account menu').panel.hidden).toBe(true)
  })

  it.each([
    ['en', 'Navigation menu', 'Main', 'Event types'],
    ['zh-CN', '导航菜单', '主导航', '活动类型'],
  ] as const)(
    'names the toggle and focuses the first link when opened in %s',
    async (language, menuName, navName, firstLink) => {
      mobileViewport()
      chooseLanguage(language)
      const user = userEvent.setup()
      shell()
      const { toggle, panel } = mobileMenu(menuName)
      expect(toggle.getAttribute('aria-expanded')).toBe('false')
      expect(panel.hidden).toBe(true)
      expect(screen.queryByRole('navigation', { name: navName })).toBeNull()

      toggle.focus()
      await user.keyboard('{Enter}')
      const nav = within(panel).getByRole('navigation', { name: navName })
      expect(toggle.getAttribute('aria-expanded')).toBe('true')
      expect(toggle.getAttribute('aria-controls')).toBe(panel.id)
      expect(panel.hidden).toBe(false)
      expect(document.activeElement).toBe(within(nav).getByRole('link', { name: firstLink }))

      await user.keyboard('{Escape}')
      expect(toggle.getAttribute('aria-expanded')).toBe('false')
      expect(panel.hidden).toBe(true)
      expect(document.activeElement).toBe(toggle)
    },
  )

  it('dismisses with the toggle and returns focus to it', async () => {
    mobileViewport()
    const user = userEvent.setup()
    shell()
    const { toggle, panel } = mobileMenu()
    await user.click(toggle)
    expect(panel.hidden).toBe(false)

    await user.tab({ shift: true })
    expect(document.activeElement).toBe(toggle)
    await user.keyboard('[Space]')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(panel.hidden).toBe(true)
    expect(document.activeElement).toBe(toggle)
  })

  it('opens the navigation on a touch tap and closes it when tapped again', async () => {
    mobileViewport()
    const user = userEvent.setup()
    shell()
    const { toggle, panel } = mobileMenu()

    await user.pointer({ keys: '[TouchA]', target: toggle })
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(document.activeElement).toBe(within(panel).getByRole('link', { name: 'Event types' }))

    await user.pointer({ keys: '[TouchA]', target: toggle })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(panel.hidden).toBe(true)
    expect(document.activeElement).toBe(toggle)
  })

  it('keeps the surrounding page in the keyboard order while expanded', async () => {
    mobileViewport()
    const user = userEvent.setup()
    const activate = vi.fn()
    shell(
      '/app/event-types',
      <button type="button" onClick={activate}>
        Page action
      </button>,
    )
    const bodyOverflow = document.body.style.overflow
    const rootOverflow = document.documentElement.style.overflow
    const { toggle } = mobileMenu()
    await user.click(toggle)
    await user.tab()
    expect(document.activeElement).toBe(screen.getByRole('link', { name: 'Availability' }))

    screen.getByRole('button', { name: 'Account menu' }).focus()
    await user.tab()
    const action = screen.getByRole('button', { name: 'Page action' })
    expect(document.activeElement).toBe(action)
    expect(action.closest('[inert]')).toBeNull()
    await user.keyboard('{Enter}')
    expect(activate).toHaveBeenCalledOnce()
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(document.body.style.overflow).toBe(bodyOverflow)
    expect(document.documentElement.style.overflow).toBe(rootOverflow)
  })

  it('closes after a navigation and focuses the destination main content', async () => {
    mobileViewport()
    const user = userEvent.setup()
    shell()
    const { toggle, panel } = mobileMenu()
    await user.click(toggle)
    await user.click(screen.getByRole('link', { name: 'Bookings' }))
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(panel.hidden).toBe(true)
    expect(document.activeElement).toBe(screen.getByRole('main'))

    await user.click(toggle)
    expect(screen.getByRole('link', { name: 'Bookings' }).getAttribute('aria-current')).toBe('page')
  })

  it('closes after choosing the current page and returns focus to the toggle', async () => {
    mobileViewport()
    const user = userEvent.setup()
    shell()
    const { toggle, panel } = mobileMenu()
    await user.click(toggle)
    await user.keyboard('{Enter}')
    expect(panel.hidden).toBe(true)
    expect(document.activeElement).toBe(toggle)
  })

  it('stays open if the user cancels leaving a page with unsaved changes', async () => {
    mobileViewport()
    const user = userEvent.setup()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    shell('/app/event-types', <UnsavedPage />)
    const { toggle, panel } = mobileMenu()
    await user.click(toggle)
    await user.click(screen.getByRole('link', { name: 'Bookings' }))
    expect(confirm).toHaveBeenCalledOnce()
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(panel.hidden).toBe(false)
    expect(screen.getByRole('link', { name: 'Event types' }).getAttribute('aria-current')).toBe(
      'page',
    )
  })

  it('resets the disclosure on desktop and hides it again when narrowing the viewport', async () => {
    const viewport = mobileViewport()
    const user = userEvent.setup()
    shell()
    const { toggle, panel } = mobileMenu()
    await user.click(toggle)
    await user.tab({ shift: true })
    expect(document.activeElement).toBe(toggle)

    viewport.setDesktop(true)
    expect(screen.queryByRole('button', { name: 'Navigation menu' })).toBeNull()
    expect(panel.hidden).toBe(false)
    const firstLink = within(panel).getByRole('link', { name: 'Event types' })
    expect(document.activeElement).toBe(firstLink)

    viewport.setDesktop(false)
    expect(mobileMenu().toggle.getAttribute('aria-expanded')).toBe('false')
    expect(panel.hidden).toBe(true)
    expect(document.activeElement).toBe(mobileMenu().toggle)
  })
})

describe('the space selector in the admin frame', () => {
  const TEAM = {
    id: 'team-space',
    name: 'A very long team name that must remain available to every reader',
    slug: 'long-team',
    logo: null,
    createdAt: '2026-10-01T09:00:00.000Z',
  }

  it.each([
    ['en', false, 'Personal'],
    ['en', true, 'Personal'],
    ['zh-CN', false, '个人空间'],
    ['zh-CN', true, '个人空间'],
  ] as const)(
    'deduplicates Personal from the server marker on a cold %s start (personal: %s)',
    async (language, personal, label) => {
      chooseLanguage(language)
      const storedPersonal = {
        id: 'personal-space',
        name: 'Renamed private workspace',
        slug: 'renamed-workspace',
      }
      const sameNameTeam = { id: 'second-team', name: session.me.user.name, slug: 'ada-team' }
      session.me.organization = personal
        ? { ...storedPersonal, personal: true }
        : { ...TEAM, personal: false }
      fakeApi({
        'GET /api/auth/organization/list': () => json(200, [storedPersonal, TEAM, sameNameTeam]),
        'GET /api/auth/organization/get-active-member': () =>
          json(200, {
            organizationId: TEAM.id,
            userId: session.me.user.id,
            role: 'member',
          }),
      })
      shell()
      await userEvent.click(screen.getByRole('button', { name: /^(Switch space|切换空间)/ }))
      const menu = screen.getByRole('menu')
      await within(menu).findByRole('menuitemradio', { name: new RegExp(TEAM.name) })
      expect(within(menu).getAllByRole('menuitemradio')).toHaveLength(3)
      const personalOption = within(menu).getAllByRole('menuitemradio', {
        name: new RegExp(`^${label}`),
      })
      expect(personalOption).toHaveLength(1)
      expect(personalOption[0]?.getAttribute('aria-checked')).toBe(String(personal))
      expect(within(menu).queryByText(storedPersonal.name)).toBeNull()
      expect(within(menu).getByRole('menuitemradio', { name: sameNameTeam.name })).toBeDefined()
    },
  )

  it('keeps Personal and team choices usable when the personal marker is null', async () => {
    session.me.personalOrganizationId = null
    session.me.organization = { ...TEAM, personal: false }
    fakeApi({ 'GET /api/auth/organization/list': () => json(200, [TEAM]) })
    shell()
    await userEvent.click(screen.getByRole('button', { name: /^Switch space/ }))
    const menu = screen.getByRole('menu')
    await within(menu).findByRole('menuitemradio', { name: new RegExp(TEAM.name) })
    expect(within(menu).getAllByRole('menuitemradio')).toHaveLength(2)
    expect(within(menu).getByRole('menuitemradio', { name: 'Personal' })).toBeDefined()
  })

  it.each([
    ['owner', 'Owner'],
    ['admin', 'Admin'],
    ['member', 'Member'],
  ])('shows the current team and its %s role in words', async (role, label) => {
    session.me.organization = { ...TEAM, personal: false }
    fakeApi({
      'GET /api/auth/organization/list': () => json(200, [TEAM]),
      'GET /api/auth/organization/get-active-member': () =>
        json(200, {
          organizationId: TEAM.id,
          userId: session.me.user.id,
          role,
        }),
    })
    shell()
    const trigger = screen.getByRole('button', { name: /^Switch space/ })
    expect(trigger.textContent).toContain(TEAM.name)
    expect(await within(trigger).findByText(label)).toBeDefined()
    await userEvent.click(trigger)
    const selected = screen.getByRole('menuitemradio', { name: new RegExp(TEAM.name) })
    expect(selected.getAttribute('aria-checked')).toBe('true')
    expect(selected.querySelector(`[title="${TEAM.name}"]`)).not.toBeNull()
  })

  it.each([
    ['en', 'Switch space', 'Owner', 'Current space'],
    ['zh-CN', '切换空间', '所有者', '当前空间'],
  ] as const)(
    'keeps the team name between the %s switcher labels',
    async (locale, action, role, current) => {
      chooseLanguage(locale)
      const team = { ...TEAM, name: 'שלום (Research) [42]' }
      session.me.organization = { ...team, personal: false }
      fakeApi({
        'GET /api/auth/organization/list': () => json(200, [team]),
        'GET /api/auth/organization/get-active-member': () =>
          json(200, { organizationId: team.id, userId: session.me.user.id, role: 'owner' }),
      })
      const user = userEvent.setup()
      shell()
      const trigger = await screen.findByRole('button', {
        name: `${action} ${team.name} ${role}`,
      })
      const name = within(trigger).getByText(team.name)
      expect(name.dir).toBe('auto')
      expect(name.nextElementSibling?.textContent).toBe(role)

      await user.click(trigger)
      const choice = await screen.findByRole('menuitemradio', {
        name: `${team.name} ${current}`,
      })
      expect(within(choice).getByText(team.name).dir).toBe('auto')
      expect(choice.getAttribute('aria-checked')).toBe('true')
      await user.keyboard('{Escape}')
      expect(document.activeElement).toBe(trigger)
    },
  )

  it.each([
    ['another organization', 'another-team', 'shell-user'],
    ['another user', TEAM.id, 'another-user'],
  ])('does not borrow the owner role from %s', async (_, organizationId, userId) => {
    session.me.organization = { ...TEAM, personal: false }
    fakeApi({
      'GET /api/auth/organization/list': () => json(200, [TEAM]),
      'GET /api/auth/organization/get-active-member': () =>
        json(200, { organizationId, userId, role: 'owner' }),
    })
    shell()
    const trigger = screen.getByRole('button', { name: /^Switch space/ })
    expect(await within(trigger).findByText('Role unavailable')).toBeDefined()
    expect(within(trigger).queryByText('Owner')).toBeNull()
  })

  it.each([
    ['superowner', 'Role unavailable'],
    ['ownerish,member', 'Role unavailable'],
    ['member,admin', 'Member, Admin'],
    ['admin,owner', 'Admin, Owner'],
  ])('interprets %s as exact role words', async (role, label) => {
    session.me.organization = { ...TEAM, personal: false }
    fakeApi({
      'GET /api/auth/organization/list': () => json(200, [TEAM]),
      'GET /api/auth/organization/get-active-member': () =>
        json(200, { organizationId: TEAM.id, userId: session.me.user.id, role }),
    })
    shell()
    const trigger = screen.getByRole('button', { name: /^Switch space/ })
    expect(await within(trigger).findByText(label)).toBeDefined()
  })

  it('refreshes a changed role when the space menu reopens', async () => {
    session.me.organization = { ...TEAM, personal: false }
    let role = 'admin'
    fakeApi({
      'GET /api/auth/organization/list': () => json(200, [TEAM]),
      'GET /api/auth/organization/get-active-member': () =>
        json(200, { organizationId: TEAM.id, userId: session.me.user.id, role }),
    })
    shell()
    const trigger = screen.getByRole('button', { name: /^Switch space/ })
    expect(await within(trigger).findByText('Admin')).toBeDefined()
    role = 'member'
    await userEvent.click(trigger)
    expect(await within(trigger).findByText('Member')).toBeDefined()
    expect(within(trigger).queryByText('Admin')).toBeNull()
  })

  it('supports keyboard opening, menu navigation and Escape returning focus to the trigger', async () => {
    fakeApi({ 'GET /api/auth/organization/list': () => json(200, [TEAM]) })
    shell()
    const trigger = screen.getByRole('button', { name: /^Switch space/ })
    trigger.focus()
    await userEvent.keyboard('{Enter}')
    const menu = screen.getByRole('menu', { name: 'Spaces' })
    const options = within(menu).getAllByRole('menuitemradio')
    expect(options).toHaveLength(2)
    expect(options[0]?.getAttribute('aria-checked')).toBe('true')
    expect(document.activeElement).toBe(options[0])
    await userEvent.keyboard('{ArrowDown}')
    expect(document.activeElement).toBe(options[1])
    await userEvent.keyboard('{Home}')
    expect(document.activeElement).toBe(options[0])
    await userEvent.keyboard('{End}')
    expect(document.activeElement).toBe(options[1])
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByRole('menu')).toBeNull()
    expect(document.activeElement).toBe(trigger)
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
  })

  it.each([
    ['en', 'Switch space', 'Spaces', 'Personal', 'Owner'],
    ['zh-CN', '切换空间', '空间', '个人空间', '所有者'],
  ] as const)('translates the selector in %s', async (language, label, menu, personal, owner) => {
    chooseLanguage(language)
    shell()
    const trigger = screen.getByRole('button', { name: new RegExp(`^${label}`) })
    expect(trigger.textContent).toContain(personal)
    expect(await within(trigger).findByText(owner)).toBeDefined()
    expect(
      screen.getByRole('button', { name: new RegExp(`^${label}.*${personal}.*${owner}`) }),
    ).toBe(trigger)
    await userEvent.click(trigger)
    const choices = within(screen.getByRole('menu', { name: menu })).getAllByRole('menuitemradio')
    expect(choices[0]?.textContent).toContain(personal)
    expect(choices[0]?.getAttribute('aria-checked')).toBe('true')
  })
})
