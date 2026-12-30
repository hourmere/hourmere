import { registeredLocales } from '@hourmere/core/language'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { Schemas } from '../api/client.ts'
import { holdTestCatalogue } from '../i18n/catalogues.fixture.ts'
import { chooseLanguage } from '../i18n/store.ts'
import { openAccountMenu, selectAdminLanguage } from '../test/account-menu.ts'
import {
  emptyTeamLists,
  fakeApi,
  json,
  later,
  ME,
  PROFILE,
  profile,
  renderApp,
  signedIn,
  signedInAs,
} from '../test/fake-api.tsx'
import { schedule } from '../test/fixtures.ts'
import { LEAVE_WITH_UNSAVED_CHANGES } from '../unsaved-changes.tsx'
import { suggestHandle } from './Settings.tsx'

const input = (name: string) => screen.getByLabelText<HTMLInputElement>(name)
const zone = () => screen.getByRole<HTMLInputElement>('combobox', { name: 'Time zone' })

function profileServer(
  current: Schemas['Profile'] | null,
  put: (call: { body: unknown }) => Response | Promise<Response> = defaultPut,
) {
  return fakeApi({ ...signedIn, ...profile(current), 'PUT /api/v1/profile': put })
}

function defaultPut({ body }: { body: unknown }) {
  return json(200, { ...PROFILE, ...(body as object) })
}

async function chooseZone(name: string) {
  const user = userEvent.setup()
  await user.clear(zone())
  await user.type(zone(), name)
  await user.keyboard('{Enter}')
}

describe('the profile settings', () => {
  it('saves time preferences and applies them to weekly hours while navigating', async () => {
    const user = userEvent.setup()
    const work = schedule({
      weeklyHours: {
        monday: [{ start: '09:00', end: '17:00' }],
        saturday: [{ start: '18:00', end: '21:00' }],
      },
    })
    const requests = fakeApi({
      ...signedIn,
      ...profile(),
      'PUT /api/v1/profile': defaultPut,
      'GET /api/v1/schedules': () => json(200, { data: [work] }),
    })
    renderApp('/app/settings')
    const clock = await screen.findByLabelText<HTMLSelectElement>('Time format')
    const weekStart = screen.getByLabelText<HTMLSelectElement>('First day of the week')
    expect(clock.value).toBe('auto')
    expect(weekStart.value).toBe('auto')
    await user.selectOptions(clock, '12h')
    await user.selectOptions(weekStart, 'saturday')
    expect(screen.getByText('Unsaved changes')).toBeDefined()
    await user.click(screen.getByRole('button', { name: 'Save profile' }))
    await screen.findByText('Saved.')
    expect(requests.to('PUT /api/v1/profile')[0]?.body).toMatchObject({
      clock: '12h',
      weekStart: 'saturday',
    })

    await user.click(screen.getByRole('link', { name: 'Availability' }))
    expect(await screen.findByText(/Sat 6:00 PM–9:00 PM · Mon 9:00 AM–5:00 PM/)).toBeDefined()
  })

  it('keeps the Chinese personal suffix beside the organization without an extra space', async () => {
    const user = userEvent.setup()
    profileServer(PROFILE)
    renderApp('/app/settings')
    await screen.findByDisplayValue('ada')
    await selectAdminLanguage(user, 'zh-CN')
    const suffix = screen.getByText('（个人）')
    expect(suffix.parentElement?.textContent).toBe(`${ME.organization.name}（个人）`)
  })

  it('offers only supported notification languages and keeps the interface choice separate', async () => {
    const user = userEvent.setup()
    const api = profileServer(PROFILE)
    renderApp('/app/settings')
    const bookingLanguage = await screen.findByRole<HTMLSelectElement>('combobox', {
      name: 'Notification language',
    })
    expect(bookingLanguage.tagName).toBe('SELECT')
    expect([...bookingLanguage.options].map((option) => option.value)).toEqual(
      registeredLocales.map(({ code }) => code),
    )
    const explanation = document.getElementById(
      bookingLanguage.getAttribute('aria-describedby') ?? '',
    )
    expect(explanation?.textContent).toBe(
      'The language of emails you receive and team invitations you send. Pages and emails for visitors use each visitor’s own language. Set the interface language separately in the account menu at the bottom left.',
    )
    await user.selectOptions(bookingLanguage, 'zh-CN')
    await openAccountMenu(user)
    expect(
      screen.getByRole<HTMLSelectElement>('combobox', { name: 'Interface language' }).value,
    ).toBe('en')
    expect(screen.getByText('Unsaved changes')).toBeDefined()
    expect(api.to('PUT /api/v1/profile')).toHaveLength(0)
    await selectAdminLanguage(user, 'zh-CN')
    expect(screen.getByLabelText<HTMLSelectElement>('通知语言').value).toBe('zh-CN')
    expect(explanation?.textContent).toBe(
      '你收到的邮件、以及你发出的团队邀请所用的语言。访客看到的页面和邮件跟随访客自己的语言。界面语言在左下角账户菜单里另外设置。',
    )
    await user.click(screen.getByRole('button', { name: '保存个人资料' }))
    await screen.findByText('已保存。')
    expect(api.to('PUT /api/v1/profile')[0]?.body).toMatchObject({ locale: 'zh-CN' })
  })

  it('explains the handle in one sentence and names the limits only when it breaks them', async () => {
    const user = userEvent.setup()
    profileServer(PROFILE)
    renderApp('/app/settings')
    const handle = await screen.findByLabelText('Handle')
    const hint = document.getElementById(handle.getAttribute('aria-describedby') ?? '')
    expect(hint?.textContent).toBe('Your booking links start with /ada/.')
    expect(hint?.querySelector('.mono.preview')?.textContent).toBe('/ada/')
    await selectAdminLanguage(user, 'zh-CN')
    expect(hint?.textContent).toBe('你的预约链接以 /ada/ 开头。')
    expect(hint?.querySelector('.mono.preview')?.textContent).toBe('/ada/')
    await user.clear(handle)
    await user.type(handle, 'accept545-zh')
    expect(hint?.textContent).toContain('你的预约链接以 /accept545-zh/ 开头。')
    expect(hint?.querySelector('.mono.preview')?.textContent).toBe('/accept545-zh/')
    for (const [value, problem] of [
      ['a'.repeat(41), '最多 40 个字符。'],
      ['Ada!', '请使用小写字母、数字和连字符，首尾须为字母或数字。'],
    ] as const) {
      await user.clear(handle)
      await user.type(handle, value)
      await user.click(screen.getByRole('button', { name: '保存个人资料' }))
      const error = await waitFor(() => {
        const element = document.getElementById('handle-error')
        expect(element?.textContent).toContain(problem)
        return element
      })
      expect(handle.getAttribute('aria-describedby')).toContain(error?.id)
    }
    const timeZone = screen.getByRole('combobox', { name: '时区' })
    expect(timeZone.getAttribute('placeholder')).toBe('搜索城市（例如上海）或时差')
    expect(
      document.getElementById(timeZone.getAttribute('aria-describedby') ?? '')?.textContent,
    ).toBe('预约以此时区显示。输入城市搜索，例如“上海”。')
  })

  it.each([false, true])(
    'normalizes a legacy stored locale on any explicit save (handle edited: %s)',
    async (editHandle) => {
      const user = userEvent.setup()
      const requests = profileServer({ ...PROFILE, locale: 'en-GB' })
      renderApp('/app/settings')
      const language = await screen.findByRole<HTMLSelectElement>('combobox', {
        name: 'Notification language',
      })
      expect(language.value).toBe('en')
      expect(screen.queryByText('Unsaved changes')).toBeNull()
      if (editHandle) await user.type(input('Handle'), '-new')
      await user.click(screen.getByRole('button', { name: 'Save profile' }))
      await waitFor(() => expect(requests.to('PUT /api/v1/profile')).toHaveLength(1))
      await screen.findByText('Saved.')
      expect(requests.to('PUT /api/v1/profile')[0]?.body).toEqual({
        handle: editHandle ? 'ada-new' : 'ada',
        timeZone: PROFILE.timeZone,
        locale: 'en',
      })
      expect(language.value).toBe('en')
    },
  )

  it('suggests a profile to people without one, and creates it', async () => {
    const user = userEvent.setup()
    const api = profileServer(null, ({ body }) => json(201, { ...PROFILE, ...(body as object) }))
    renderApp('/app/settings')
    expect(await screen.findByText(/Choose a handle to get booking links/)).toBeDefined()
    // From the email address ada@example.com.
    expect(input('Handle').value).toBe('ada')
    expect(document.getElementById('handle-hint')?.textContent).toContain(
      'Your booking links start with /ada/.',
    )
    await chooseZone('lisbon')
    await user.selectOptions(screen.getByLabelText('Notification language'), 'zh-CN')
    await user.click(screen.getByRole('button', { name: 'Create profile' }))

    const status = await screen.findByText('Profile created. Your booking links are ready.')
    expect(document.activeElement).toBe(status)
    expect(api.to('PUT /api/v1/profile').map((c) => c.body)).toEqual([
      { handle: 'ada', timeZone: 'Europe/Lisbon', locale: 'zh-CN' },
    ])
    expect(screen.getByRole('button', { name: 'Save profile' })).toBeDefined()
  })

  it('defaults a new profile to the requested notification language during catalogue download', async () => {
    chooseLanguage('zh-CN')
    const download = holdTestCatalogue('zh-CN', 'admin')
    const api = profileServer(null)
    renderApp('/app/settings')
    const create = await screen.findByRole('button', { name: 'Create profile' })
    await userEvent.click(create)
    await screen.findByText('Profile created. Your booking links are ready.')
    expect(download).toHaveBeenCalledOnce()
    expect(api.to('PUT /api/v1/profile')[0]?.body).toMatchObject({ locale: 'zh-CN' })
  })

  it('saves a changed handle, warning that shared links stop working', async () => {
    const user = userEvent.setup()
    const api = profileServer(PROFILE)
    renderApp('/app/settings')
    await screen.findByDisplayValue('ada')
    expect(zone().value).toBe('Europe/Berlin')
    expect(screen.queryByText(/will stop working/)).toBeNull()
    await user.clear(input('Handle'))
    await user.type(input('Handle'), 'ada-l')
    expect(screen.getByText(/Links you have already shared will stop working\./)).toBeDefined()
    expect(screen.getByText('Unsaved changes')).toBeDefined()
    await user.click(screen.getByRole('button', { name: 'Save profile' }))
    expect(await screen.findByText('Saved.')).toBeDefined()
    expect(api.to('PUT /api/v1/profile')[0]?.body).toEqual({
      handle: 'ada-l',
      timeZone: 'Europe/Berlin',
      locale: 'en',
    })
    expect(screen.queryByText(/will stop working/)).toBeNull()
  })

  it.each([
    [
      json(400, { error: 'handle_reserved', message: 'This handle is reserved' }),
      'Handle',
      'This handle is reserved. Choose another one.',
    ],
    [
      json(409, { error: 'handle_taken', message: 'This handle is already taken' }),
      'Handle',
      'This handle is already taken. Choose another one.',
    ],
    [
      json(400, { error: 'invalid_handle', message: 'handle must be …' }),
      'Handle',
      'Use lowercase letters, digits and hyphens, starting and ending with a letter or digit.',
    ],
    [
      json(400, { error: 'invalid_time_zone', message: 'timeZone is not a known IANA time zone' }),
      'Time zone',
      'This is not a time zone the server knows. Choose one from the list.',
    ],
    [
      json(400, { error: 'invalid_locale', message: 'locale must be a BCP 47 language tag' }),
      'Notification language',
      'Choose a supported notification language.',
    ],
  ])('shows the server refusing it at the field (%#)', async (response, label, message) => {
    const user = userEvent.setup()
    profileServer(PROFILE, () => response)
    renderApp('/app/settings')
    await screen.findByDisplayValue('ada')
    await user.clear(input('Handle'))
    await user.type(input('Handle'), 'admin')
    await user.click(screen.getByRole('button', { name: 'Save profile' }))
    const summary = await screen.findByRole('alert')
    expect(within(summary).getByRole('link').textContent).toBe(`${label}: ${message}`)
    const control = screen.getByLabelText(label)
    expect(control.getAttribute('aria-invalid')).toBe('true')
    expect(screen.queryByText('Saved.')).toBeNull()
  })

  it('checks the handle, time zone and language before sending', async () => {
    const user = userEvent.setup()
    const api = profileServer(PROFILE)
    renderApp('/app/settings')
    await screen.findByDisplayValue('ada')
    await user.clear(input('Handle'))
    await user.type(input('Handle'), 'Ada Lovelace')
    await chooseZone('Nowhere/Land')
    fireEvent.change(screen.getByLabelText('Notification language'), { target: { value: '' } })
    await user.click(screen.getByRole('button', { name: 'Save profile' }))
    const summary = await screen.findByRole('alert')
    expect(
      within(summary)
        .getAllByRole('link')
        .map((a) => a.textContent),
    ).toEqual([
      'Handle: Use lowercase letters, digits and hyphens, starting and ending with a letter or digit.',
      'Time zone: Choose a time zone from the list, e.g. Europe/Berlin.',
      'Notification language: Choose a supported notification language.',
    ])
    expect(api.to('PUT /api/v1/profile')).toHaveLength(0)
  })

  it('shows the account, which comes from signing in', async () => {
    profileServer(PROFILE)
    renderApp('/app/settings')
    const account = await screen.findByRole('region', { name: 'Account' })
    expect(account.textContent).toContain('ada@example.com')
    expect(account.textContent).toContain('Ada (personal)')
  })
})

describe('unsaved profile changes', () => {
  const leaving = () => {
    const event = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(event)
    return event.defaultPrevented
  }

  it('are protected before the first save', async () => {
    const user = userEvent.setup()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    const api = fakeApi({
      ...signedIn,
      ...profile(null),
      'GET /api/v1/bookings': () => json(200, { data: [], nextCursor: null }),
      'POST /api/auth/sign-out': () => json(200, { success: true }),
    })
    renderApp('/app/settings')
    await screen.findByText(/Choose a handle to get booking links/)
    // The suggestions alone are nothing to lose.
    expect(leaving()).toBe(false)
    await user.click(screen.getByRole('link', { name: 'Bookings' }))
    await screen.findByText('No upcoming bookings.')
    expect(confirm).not.toHaveBeenCalled()
    await user.click(screen.getByRole('link', { name: 'Personal settings' }))

    await user.clear(await screen.findByLabelText('Handle'))
    await user.type(input('Handle'), 'ada-lovelace')
    expect(screen.getByText('Unsaved changes')).toBeDefined()
    expect(leaving()).toBe(true)
    await user.click(screen.getByRole('link', { name: 'Bookings' }))
    expect(confirm).toHaveBeenCalledWith(LEAVE_WITH_UNSAVED_CHANGES)
    await openAccountMenu(user)
    await user.click(screen.getByRole('button', { name: 'Sign out' }))
    expect(confirm).toHaveBeenCalledTimes(2)
    expect(api.to('POST /api/auth/sign-out')).toHaveLength(0)
    expect(input('Handle').value).toBe('ada-lovelace')
  })

  it('are still protected after a failed create', async () => {
    const user = userEvent.setup()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    profileServer(null, () => json(500, { error: 'internal_error' }))
    renderApp('/app/settings')
    await user.clear(await screen.findByLabelText('Handle'))
    await user.type(input('Handle'), 'ada-lovelace')
    await user.click(screen.getByRole('button', { name: 'Create profile' }))
    expect((await screen.findByRole('alert')).textContent).toContain('Could not save your profile.')
    expect(leaving()).toBe(true)
    await user.click(screen.getByRole('link', { name: 'Bookings' }))
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(screen.getByTestId('location').textContent).toBe('/app/settings')
  })

  it('are locked while saving, so none is overwritten', async () => {
    const user = userEvent.setup()
    const save = later()
    profileServer(PROFILE, () => save.response)
    renderApp('/app/settings')
    await screen.findByDisplayValue('ada')
    await user.type(input('Handle'), '-l')
    await user.click(screen.getByRole('button', { name: 'Save profile' }))
    expect(document.activeElement?.textContent).toBe('Saving…')
    expect(input('Handle').matches(':disabled')).toBe(true)
    await user.type(input('Handle'), 'x')
    expect(input('Handle').value).toBe('ada-l')
    await save.answer(json(200, { ...PROFILE, handle: 'ada-l' }))
    expect(screen.getByText('Saved.')).toBeDefined()
    expect(input('Handle').matches(':disabled')).toBe(false)
    expect(screen.queryByText('Unsaved changes')).toBeNull()
  })
})

describe('display name settings', () => {
  const leaving = () => {
    const event = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(event)
    return event.defaultPrevented
  }

  it('saves a trimmed name for an unnamed account, refreshes identity and preserves an unsaved profile', async () => {
    const user = userEvent.setup()
    let name = ''
    const api = fakeApi({
      ...profile(PROFILE),
      'GET /api/v1/me': () => json(200, { ...ME, user: { ...ME.user, name } }),
      'PATCH /api/v1/profile/name': ({ body }) => {
        name = (body as { name: string }).name
        return json(200, { name })
      },
      'PUT /api/v1/profile': defaultPut,
    })
    renderApp('/app/settings')
    await screen.findByDisplayValue('ada')
    expect(input('Display name').value).toBe('')
    expect(leaving()).toBe(false)
    await user.type(input('Handle'), '-new')
    expect(input('Display name').dir).toBe('auto')
    await user.type(input('Display name'), '  נועה (Ada)  ')
    await user.click(screen.getByRole('button', { name: 'Save display name' }))
    expect(await screen.findByText('Display name saved.')).toBeDefined()
    expect(input('Display name').value).toBe('נועה (Ada)')
    expect(api.to('PATCH /api/v1/profile/name').map((call) => call.body)).toEqual([
      { name: 'נועה (Ada)' },
    ])
    expect(api.to('GET /api/v1/me')).toHaveLength(2)
    expect(input('Handle').value).toBe('ada-new')
    expect(leaving()).toBe(true)
    await user.click(screen.getByRole('button', { name: 'Save profile' }))
    expect(await screen.findByText('Saved.')).toBeDefined()
    expect(leaving()).toBe(false)
  })

  it.each(['', '   ', 'A'.repeat(201), 'A\u0000B', 'A\ud800B'])(
    'checks a bad display name before sending (%#)',
    async (value) => {
      const api = profileServer(PROFILE)
      renderApp('/app/settings')
      const control = await screen.findByLabelText('Display name')
      fireEvent.change(control, { target: { value } })
      fireEvent.submit(screen.getByRole('form', { name: 'Edit display name' }))
      expect((await screen.findByRole('alert')).textContent).toContain(
        'Display name: Enter a name on one line, up to 200 characters.',
      )
      expect(control.getAttribute('aria-invalid')).toBe('true')
      expect(api.to('PATCH /api/v1/profile/name')).toHaveLength(0)
    },
  )

  it('retains the draft and leave guard after a server refusal, then allows retry', async () => {
    const user = userEvent.setup()
    let fail = true
    const api = fakeApi({
      ...signedIn,
      ...profile(PROFILE),
      'PATCH /api/v1/profile/name': () =>
        fail ? json(400, { error: 'invalid_display_name' }) : json(200, { name: 'New name' }),
    })
    renderApp('/app/settings')
    await user.clear(await screen.findByLabelText('Display name'))
    await user.type(input('Display name'), 'New name')
    await user.click(screen.getByRole('button', { name: 'Save display name' }))
    const alert = await screen.findByRole('alert')
    expect(within(alert).getByRole('link').textContent).toContain('Display name:')
    expect(input('Display name').value).toBe('New name')
    expect(leaving()).toBe(true)
    fail = false
    await user.click(screen.getByRole('button', { name: 'Save display name' }))
    await screen.findByText('Display name saved.')
    expect(api.to('PATCH /api/v1/profile/name')).toHaveLength(2)
    expect(leaving()).toBe(false)
  })

  it('shows request failures without claiming a save', async () => {
    const user = userEvent.setup()
    fakeApi({
      ...signedIn,
      ...profile(PROFILE),
      'PATCH /api/v1/profile/name': () => json(500, { error: 'internal_error' }),
    })
    renderApp('/app/settings')
    await user.type(await screen.findByLabelText('Display name'), ' new')
    await user.click(screen.getByRole('button', { name: 'Save display name' }))
    expect((await screen.findByRole('alert')).textContent).toContain(
      'Could not save your display name.',
    )
    expect(screen.queryByText('Display name saved.')).toBeNull()
    expect(leaving()).toBe(true)
  })

  it('explains a managed-name conflict from the profile API and keeps the unsaved name', async () => {
    const user = userEvent.setup()
    const api = fakeApi({
      ...signedInAs({
        ...ME,
        organization: {
          id: '00000000-0000-7000-8000-000000000010',
          name: 'Example team',
          slug: 'example-team',
          personal: false,
        },
      }),
      ...profile(PROFILE),
      ...emptyTeamLists,
      'PATCH /api/v1/profile/name': () =>
        json(409, { error: 'scim_managed_resource', message: 'Untranslated server text' }),
    })
    renderApp('/app/settings')
    await user.type(await screen.findByLabelText('Display name'), ' new')
    await user.click(screen.getByRole('button', { name: 'Save display name' }))
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toContain(
      'Change your display name in your identity provider for this team.',
    )
    expect(alert.textContent).not.toContain('Untranslated server text')
    expect(screen.queryByText('Display name saved.')).toBeNull()
    expect(input('Display name').value).toBe('Ada new')
    expect(leaving()).toBe(true)
    expect(api.to('PATCH /api/v1/profile/name')).toHaveLength(1)
    expect(api.to('GET /api/v1/me')).toHaveLength(1)
  })

  it('locks the name through the save and refresh while keeping it protected', async () => {
    const user = userEvent.setup()
    const save = later()
    const refresh = later()
    let reads = 0
    fakeApi({
      ...profile(PROFILE),
      'GET /api/v1/me': () => (++reads === 1 ? json(200, ME) : refresh.response),
      'PATCH /api/v1/profile/name': () => save.response,
    })
    renderApp('/app/settings')
    await user.type(await screen.findByLabelText('Display name'), ' new')
    await user.click(screen.getByRole('button', { name: 'Save display name' }))
    expect(input('Display name').matches(':disabled')).toBe(true)
    expect(document.activeElement?.textContent).toBe('Saving…')
    expect(leaving()).toBe(true)
    await user.type(input('Display name'), 'x')
    expect(input('Display name').value).toBe('Ada new')
    await save.answer(json(200, { name: 'Ada new' }))
    expect(input('Display name').matches(':disabled')).toBe(true)
    await refresh.answer(json(200, { ...ME, user: { ...ME.user, name: 'Ada new' } }))
    expect(screen.getByText('Display name saved.')).toBeDefined()
    expect(input('Display name').matches(':disabled')).toBe(false)
    expect(leaving()).toBe(false)
  })

  it('does not clear an unsaved name when the separate profile form is saved', async () => {
    const user = userEvent.setup()
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false)
    profileServer(PROFILE)
    renderApp('/app/settings')
    await screen.findByDisplayValue('ada')
    await user.type(input('Display name'), ' new')
    await user.click(screen.getByRole('button', { name: 'Save profile' }))
    await screen.findByText('Saved.')
    await user.click(screen.getByRole('link', { name: 'Bookings' }))
    expect(confirm).toHaveBeenCalledWith(LEAVE_WITH_UNSAVED_CHANGES)
    expect(screen.getByTestId('location').textContent).toBe('/app/settings')
    expect(input('Display name').value).toBe('Ada new')
    expect(leaving()).toBe(true)
  })
})

describe('suggestHandle', () => {
  it.each([
    ['ada@example.com', 'ada'],
    ['Ada.Lovelace+cal@example.com', 'ada-lovelace-cal'],
    ['__x__@example.com', 'x'],
    [`${'a'.repeat(39)}.b@example.com`, 'a'.repeat(39)],
    ['@example.com', ''],
  ])('%s → %s', (email, handle) => {
    expect(suggestHandle(email)).toBe(handle)
  })
})
