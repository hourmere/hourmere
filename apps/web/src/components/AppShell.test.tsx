import { act, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { lazy, type ReactNode, Suspense } from 'react'
import { MemoryRouter, Route, Routes } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { admin } from '../i18n/catalogues/zh-CN/admin.ts'
import { InterfaceScope } from '../i18n/runtime.tsx'
import { chooseLanguage } from '../i18n/store.ts'
import { registerCatalog } from '../i18n/translate.ts'
import { fakeApi, json, later } from '../test/fake-api.tsx'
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
    if (query !== '(min-width: 760px)') throw new Error(`Unexpected media query: ${query}`)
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
  // The account button's name goes on with the email that it shows.
  const toggle = screen.getByRole('button', { name: new RegExp(`^${label}`) })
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
    ['en', 'Main', 'Integrations', 'Calendars', ['Scheduling', 'Integrations'], 'My bookings'],
    ['zh-CN', '主导航', '集成', '日历', ['预约', '集成'], '我的预约'],
  ] as const)(
    'groups the destinations of a personal space in %s',
    (language, main, integrations, calendars, headings, bookings) => {
      chooseLanguage(language)
      shell('/app/calendars')
      const nav = screen.getByRole('navigation', { name: main })
      const group = within(nav).getByRole('region', { name: integrations })
      expect(
        [...nav.querySelectorAll('.nav-heading')].map((heading) => heading.textContent),
      ).toEqual(headings)
      // Group labels stay out of the heading outline, which belongs to the page.
      expect(within(nav).queryAllByRole('heading')).toEqual([])
      expect(
        within(nav)
          .getAllByRole('link')
          .map((link) => link.getAttribute('href')),
      ).toEqual([
        '/app/event-types',
        '/app/availability',
        '/app/bookings',
        '/app/meeting-polls',
        '/app/analytics',
        '/app/audit-log',
        '/app/calendars',
        '/app/conferences',
        '/app/api-keys',
        '/app/connected-apps',
      ])
      expect(within(nav).getByRole('link', { name: bookings }).getAttribute('href')).toBe(
        '/app/bookings',
      )
      expect(
        within(group).getByRole('link', { name: calendars }).getAttribute('aria-current'),
      ).toBe('page')
      expect(
        within(group)
          .getAllByRole('link')
          .map((link) => link.getAttribute('href')),
      ).toEqual(['/app/calendars', '/app/conferences', '/app/api-keys', '/app/connected-apps'])
    },
  )

  it('separates shared pages in a personal space and heads them with Team in a team space', async () => {
    const lists = () =>
      [...document.querySelectorAll('.nav-group:not(.integration-nav)')].map((group) => [
        group.querySelector('.nav-heading')?.textContent,
        ...[...group.querySelectorAll('ul')].map((list) =>
          [...list.querySelectorAll('a')].map((link) => link.textContent),
        ),
      ])
    const scheduling = ['Event types', 'Availability', 'My bookings', 'Meeting polls']
    const personal = shell()
    expect(lists()).toEqual([['Scheduling', scheduling, ['Booking activity', 'Audit log']]])
    personal.unmount()

    session.me.organization = { id: 'team', name: 'Research', slug: 'research', personal: false }
    fakeApi({
      'GET /api/auth/organization/list': () => json(200, []),
      'GET /api/auth/organization/get-active-member': () =>
        json(200, { organizationId: 'team', userId: session.me.user.id, role: 'owner' }),
    })
    shell()
    await screen.findByRole('link', { name: 'Team bookings' })
    expect(lists()).toEqual([
      ['Scheduling', scheduling],
      ['Team', ['Team bookings', 'Booking activity', 'Team members', 'Team settings', 'Audit log']],
    ])
  })

  it('keeps a team link in place and focused when the role adds destinations above it', async () => {
    session.me.organization = { id: 'team-space', name: 'Design', slug: 'design', personal: false }
    const membership = later()
    fakeApi({ 'GET /api/auth/organization/get-active-member': () => membership.response })
    shell()
    const settings = screen.getByRole('link', { name: 'Team settings' })
    expect(screen.queryByRole('link', { name: 'Team bookings' })).toBeNull()
    settings.focus()
    await membership.answer(
      json(200, { organizationId: 'team-space', userId: 'shell-user', role: 'admin' }),
    )
    expect(screen.getByRole('link', { name: 'Team bookings' })).toBeTruthy()
    expect(screen.getByRole('link', { name: 'Team settings' })).toBe(settings)
    expect(document.activeElement).toBe(settings)
    fireEvent.click(settings)
    expect(settings.getAttribute('aria-current')).toBe('page')
  })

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
    expect(document.activeElement).toBe(within(links).getByRole('link', { name: 'Calendars' }))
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
    ['their name', { name: ' 李伟', email: 'shell@example.com' }, true, '李'],
    ['their address without a name', { name: ' ', email: 'shell@example.com' }, true, 'S'],
    ['the name of a team', { name: '李伟', email: 'shell@example.com' }, false, 'R'],
  ])('marks the current space with the first character of %s', (_, user, personal, initial) => {
    chooseLanguage('zh-CN')
    const original = session.me.user
    session.me.user = { ...original, ...user }
    session.me.organization = { ...session.me.organization, name: 'Research', personal }
    shell()
    expect(document.querySelector<HTMLElement>('.space-avatar')?.dataset.initial).toBe(initial)
    session.me.user = original
  })

  it.each([
    ['en', 'Account menu', 'Personal settings', 'Switch space', 'Interface language', 'Sign out'],
    ['zh-CN', '账户菜单', '个人设置', '切换空间', '界面语言', '退出登录'],
  ] as const)(
    'opens the %s account menu by keyboard and restores focus on Escape',
    async (language, account, settings, switchSpace, languagePicker, signOut) => {
      chooseLanguage(language)
      const user = userEvent.setup()
      shell()
      const header = within(screen.getByRole('banner'))
      expect(header.getByRole('button', { name: new RegExp(`^${switchSpace}`) })).toBeDefined()
      expect(header.queryByRole('combobox')).toBeNull()
      expect(header.queryByRole('button', { name: signOut })).toBeNull()
      expect(header.queryByText(session.me.user.email)).toBeNull()
      const trigger = screen.getByRole('button', {
        name: `${account} ${session.me.user.email}`,
      })
      expect(screen.queryByRole('link', { name: settings })).toBeNull()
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
      const link = within(panel).getByRole('link', { name: settings })
      expect(link.getAttribute('href')).toBe('/app/settings')
      expect(document.activeElement).toBe(link)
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
    const trigger = screen.getByRole('button', { name: /^Account menu/ })
    await user.click(trigger)
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    await user.click(trigger)
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(trigger)

    await user.click(trigger)
    await user.click(screen.getByRole('heading', { name: 'Page content' }))
    expect(trigger.getAttribute('aria-expanded')).toBe('false')

    await user.click(trigger)
    const link = within(screen.getByRole('navigation')).getByRole('link', { name: 'My bookings' })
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
    'keeps %s open across swipes but dismisses it on a tap elsewhere in the drawer',
    async (name) => {
      mobileViewport()
      const user = userEvent.setup()
      shell()
      const navigation = mobileMenu()
      await user.click(navigation.toggle)
      const { toggle, panel } = mobileMenu(name)
      await user.click(toggle)
      for (const target of [screen.getByRole('navigation'), screen.getByRole('main')]) {
        fireEvent.pointerDown(target, { pointerType: 'touch' })
        fireEvent.pointerCancel(target, { pointerType: 'touch' })
        fireEvent.scroll(target)
        expect(toggle.getAttribute('aria-expanded')).toBe('true')
        expect(panel.hidden).toBe(false)
      }
      await user.pointer({
        keys: '[TouchA]',
        target: within(screen.getByRole('navigation')).getByText('Scheduling'),
      })
      expect(toggle.getAttribute('aria-expanded')).toBe('false')
      if (name === 'Account menu') expect(panel.hidden).toBe(true)
      expect(navigation.panel.hidden).toBe(false)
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
    expect(document.activeElement).toBe(
      within(panel).getByRole('link', { name: 'Personal settings' }),
    )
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
    screen.getByRole('combobox').focus()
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

  it('keeps focus in the drawer and the rest of the page inert while it is open', async () => {
    mobileViewport()
    const user = userEvent.setup()
    shell()
    const main = screen.getByRole('main')
    const space = screen.getByRole('button', { name: /^Switch space/ })
    const { toggle, panel } = mobileMenu()
    expect(main.closest('[inert]')).toBeNull()
    await user.click(toggle)
    for (const outside of [main, space, screen.getByRole('link', { name: 'Skip to content' })])
      expect(outside.closest('[inert]')).not.toBeNull()
    expect(toggle.closest('[inert]')).toBeNull()
    expect(panel.closest('[inert]')).toBeNull()

    const account = screen.getByRole('button', { name: /^Account menu/ })
    account.focus()
    await user.tab()
    expect(document.activeElement).toBe(toggle)
    await user.tab({ shift: true })
    expect(document.activeElement).toBe(account)
    await user.keyboard('{Enter}')
    screen.getByRole('button', { name: 'Sign out' }).focus()
    await user.tab()
    expect(document.activeElement).toBe(toggle)
    expect(account.getAttribute('aria-expanded')).toBe('false')

    await user.keyboard('{Escape}')
    expect(panel.hidden).toBe(true)
    expect(main.closest('[inert]')).toBeNull()
    expect(space.closest('[inert]')).toBeNull()
  })

  it('closes on a tap outside the drawer and returns focus to the toggle', async () => {
    mobileViewport()
    const user = userEvent.setup()
    shell()
    const { toggle, panel } = mobileMenu()
    await user.click(toggle)
    await user.pointer({ keys: '[TouchA]', target: panel.parentElement as HTMLElement })
    expect(panel.hidden).toBe(true)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(toggle)
  })

  it('closes the drawer to show why signing out failed', async () => {
    mobileViewport()
    session.signOut.mockRejectedValueOnce(new Error('offline'))
    const user = userEvent.setup()
    shell()
    const { toggle, panel } = mobileMenu()
    await user.click(toggle)
    await user.click(mobileMenu('Account menu').toggle)
    await user.click(screen.getByRole('button', { name: 'Sign out' }))
    expect((await screen.findByRole('alert')).closest('[inert]')).toBeNull()
    expect(panel.hidden).toBe(true)
    expect(document.activeElement).toBe(toggle)
  })

  it('reaches Personal settings from the drawer and marks it as the current page', async () => {
    mobileViewport()
    const user = userEvent.setup()
    shell()
    const { toggle, panel } = mobileMenu()
    await user.click(toggle)
    await user.click(mobileMenu('Account menu').toggle)
    await user.click(screen.getByRole('link', { name: 'Personal settings' }))
    expect(panel.hidden).toBe(true)
    expect(document.activeElement).toBe(screen.getByRole('main'))
    await user.click(toggle)
    const account = mobileMenu('Account menu').toggle
    expect(account.getAttribute('aria-current')).toBe('location')
    await user.click(account)
    expect(
      screen.getByRole('link', { name: 'Personal settings' }).getAttribute('aria-current'),
    ).toBe('page')
  })

  it('shows the title of the page in the top bar', async () => {
    mobileViewport()
    document.title = 'Event types · Hourmere'
    shell()
    const banner = within(screen.getByRole('banner'))
    expect(banner.getByText('Event types').getAttribute('aria-hidden')).toBe('true')
    document.title = 'Edit event type · Hourmere'
    expect(await banner.findByText('Edit event type')).toBeDefined()
  })

  it('closes after a navigation and focuses the destination main content', async () => {
    mobileViewport()
    const user = userEvent.setup()
    shell()
    const { toggle, panel } = mobileMenu()
    await user.click(toggle)
    await user.click(screen.getByRole('link', { name: 'My bookings' }))
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(panel.hidden).toBe(true)
    expect(document.activeElement).toBe(screen.getByRole('main'))

    await user.click(toggle)
    expect(screen.getByRole('link', { name: 'My bookings' }).getAttribute('aria-current')).toBe(
      'page',
    )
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
    await user.click(screen.getByRole('link', { name: 'My bookings' }))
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
