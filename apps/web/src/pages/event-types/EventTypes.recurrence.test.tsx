import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeAll, describe, expect, it } from 'vitest'
import type { EventType } from '../../api/resources.ts'
import { chooseLanguage } from '../../i18n/store.ts'
import { resolveEventTypeEditor } from '../../test/event-type-editor.ts'
import {
  fakeApi,
  type Handler,
  json,
  later,
  ME,
  profile,
  renderApp,
  signedInAs,
} from '../../test/fake-api.tsx'
import { EVENT_TYPE_ID, eventType, schedule } from '../../test/fixtures.ts'

const PATH = `/app/event-types/${EVENT_TYPE_ID}`
const PATCH = `PATCH /api/v1/event-types/${EVENT_TYPE_ID}`
const CREATE = 'POST /api/v1/event-types'
const INSTANCE = 'GET /api/v1/instance'
const recurrence: NonNullable<EventType['recurrence']> = {
  allowedPatterns: ['weekly', 'monthly_weekday'],
  maxOccurrences: 5,
  timeZone: 'America/New_York',
}
const team = {
  ...ME,
  organization: {
    ...ME.organization,
    id: '00000000-0000-7000-8000-000000000003',
    personal: false,
  },
}
const teamEvent = eventType({ ownerUserId: null, organizationId: team.organization.id, recurrence })

const words = {
  en: {
    group: 'Recurring bookings',
    enabled: 'Allow recurring bookings',
    patterns: 'Allowed patterns',
    weekly: 'Weekly',
    fortnightly: 'Every two weeks',
    monthly: 'Monthly by weekday',
    timeZone: 'Time zone',
    maximum: 'Maximum occurrences',
    title: 'Title',
    create: 'Create event type',
  },
  'zh-CN': {
    group: '重复预约',
    enabled: '允许重复预约',
    patterns: '允许的重复方式',
    weekly: '每周',
    fortnightly: '每两周',
    monthly: '每月按星期重复',
    timeZone: '时区',
    maximum: '最多预约次数',
    title: '标题',
    create: '创建活动类型',
  },
} as const

beforeAll(resolveEventTypeEditor)

const instance = (enabled = true) => json(200, { recurringBookingsEnabled: enabled })

function setup(
  saved = eventType(),
  readInstance: Handler = () => instance(),
  me = ME,
  role = 'owner',
) {
  return fakeApi({
    ...signedInAs(me),
    ...profile(),
    'GET /api/auth/organization/get-active-member': () =>
      json(200, { userId: me.user.id, organizationId: me.organization.id, role }),
    [INSTANCE]: readInstance,
    'GET /api/v1/schedules': () => json(200, { data: [schedule({ timeZone: 'Asia/Tokyo' })] }),
    'GET /api/v1/event-type-hosts': () =>
      json(200, { data: [{ id: me.user.id, name: me.user.name }], nextAfter: null }),
    [`GET /api/v1/event-types/${EVENT_TYPE_ID}`]: () => json(200, saved),
    [PATCH]: ({ body }) => {
      saved = { ...saved, ...(body as Partial<EventType>) }
      return json(200, saved)
    },
    [CREATE]: ({ body }) => {
      saved = eventType(body as Partial<EventType>)
      return json(201, saved)
    },
  })
}

async function openSettings(
  user: ReturnType<typeof userEvent.setup>,
  label: string = words.en.group,
) {
  const summary = await screen.findByText(label, { selector: 'summary' })
  const outer = summary.parentElement?.parentElement?.closest('details')
  if (outer && !outer.open)
    await user.click(within(outer).getByText(/^(More settings|更多设置)$/, { selector: 'summary' }))
  const details = summary.parentElement as HTMLDetailsElement
  if (!details.open) await user.click(summary)
  return within(details)
}

function expectEditorHidden() {
  expect(screen.queryByText(words.en.group, { selector: 'summary' })).toBeNull()
  expect(screen.queryByRole('checkbox', { name: words.en.enabled, hidden: true })).toBeNull()
}

describe('event recurrence settings', () => {
  it.each(['en', 'zh-CN'] as const)('creates a configured event in %s', async (locale) => {
    chooseLanguage(locale)
    const copy = words[locale]
    const api = setup()
    const user = userEvent.setup()
    renderApp('/app/event-types/new')
    const settings = await openSettings(user, copy.group)
    const enabled = settings.getByRole<HTMLInputElement>('checkbox', { name: copy.enabled })
    expect(enabled.checked).toBe(false)
    expect(settings.queryByRole('combobox', { name: copy.timeZone })).toBeNull()
    await user.click(enabled)

    const patterns = within(settings.getByRole('group', { name: copy.patterns }))
    await user.click(patterns.getByRole('checkbox', { name: copy.weekly }))
    await user.click(patterns.getByRole('checkbox', { name: copy.fortnightly }))
    expect(patterns.getByRole<HTMLInputElement>('checkbox', { name: copy.monthly }).checked).toBe(
      false,
    )
    expect(settings.getByRole<HTMLInputElement>('combobox', { name: copy.timeZone }).value).toBe(
      'Asia/Tokyo',
    )
    expect(settings.getByLabelText<HTMLInputElement>(copy.maximum).value).toBe('12')
    await user.type(screen.getByLabelText(copy.title, { exact: true }), 'Consultation')
    await user.click(screen.getByRole('button', { name: copy.create }))
    await waitFor(() => expect(screen.getByTestId('location').textContent).toBe(PATH))
    expect(api.to(CREATE)).toHaveLength(1)
    expect(api.to(CREATE)[0]?.body).toHaveProperty('recurrence', {
      allowedPatterns: ['weekly', 'fortnightly'],
      maxOccurrences: 12,
      timeZone: 'Asia/Tokyo',
    })
    expect(api.to(CREATE)[0]?.headers.get('X-Expected-Organization-Id')).toBe(ME.organization.id)
  })

  it('round-trips saved settings, disables recurrence and omits it from unrelated saves', async () => {
    const api = setup(teamEvent, () => instance(), team, 'admin')
    const user = userEvent.setup()
    renderApp(PATH)
    const settings = await openSettings(user)
    const enabled = settings.getByRole<HTMLInputElement>('checkbox', { name: words.en.enabled })
    const save = screen.getByRole('button', { name: 'Save changes' })
    expect(enabled.checked).toBe(true)
    expect(
      settings.getByRole<HTMLInputElement>('combobox', { name: words.en.timeZone }).value,
    ).toBe(recurrence.timeZone)
    expect(settings.getByLabelText<HTMLInputElement>(words.en.maximum).value).toBe('5')
    expect(
      settings.getByRole<HTMLInputElement>('checkbox', { name: words.en.weekly }).checked,
    ).toBe(true)
    expect(
      settings.getByRole<HTMLInputElement>('checkbox', { name: words.en.monthly }).checked,
    ).toBe(true)

    await user.click(enabled)
    await user.click(enabled)
    await user.type(screen.getByLabelText('Title', { exact: true }), ' renamed')
    await user.click(save)
    await screen.findByText('Saved.')
    expect(api.to(PATCH)[0]?.body).not.toHaveProperty('recurrence')

    await user.click(enabled)
    await user.click(save)
    await screen.findByText('Saved.')
    expect(api.to(PATCH)[1]?.body).toHaveProperty('recurrence', null)
    expect(api.to(PATCH)[1]?.headers.get('X-Expected-Organization-Id')).toBe(team.organization.id)
    expect(
      settings.getByRole<HTMLInputElement>('checkbox', { name: words.en.enabled }).checked,
    ).toBe(false)
    expect(settings.queryByRole('combobox', { name: words.en.timeZone })).toBeNull()
  })

  it('keeps recurrence out of a notification-only team editor', async () => {
    const api = setup(
      teamEvent,
      () => instance(),
      { ...team, teamManagementPermissions: ['event_types.read', 'event_notifications.update'] },
      'member',
    )
    const user = userEvent.setup()
    renderApp(PATH)
    await user.click(await screen.findByText('More settings', { selector: 'summary' }))
    await user.click(await screen.findByText('Reminders and follow-ups', { selector: 'summary' }))
    expectEditorHidden()
    await user.click(screen.getByRole('checkbox', { name: 'SMS reminders' }))
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await screen.findByText('Saved.')
    expect(api.to(PATCH)[0]?.body).toEqual({ smsRemindersEnabled: true })
  })

  it('keeps recurrence out of a fixed-role team member’s editor', async () => {
    setup(teamEvent, () => instance(), team, 'member')
    renderApp(PATH)
    await screen.findByLabelText('Title', { exact: true })
    expectEditorHidden()
  })

  it('covers validation for patterns, IANA time zone and a whole number from 2 to 12', async () => {
    const api = setup()
    const user = userEvent.setup()
    renderApp(PATH)
    const settings = await openSettings(user)
    await user.click(settings.getByRole('checkbox', { name: words.en.enabled }))
    const zone = settings.getByRole('combobox', { name: words.en.timeZone })
    const maximum = settings.getByLabelText(words.en.maximum)
    await user.clear(zone)
    await user.type(zone, 'Not/A_Zone')
    await user.clear(maximum)
    await user.type(maximum, '2.5')
    const save = screen.getByRole('button', { name: 'Save changes' })
    await user.click(save)
    const summary = await screen.findByRole('alert', { name: 'Please check the form' })
    expect(document.activeElement).toBe(summary)
    const errors = within(summary)
    const patternsError = errors.getByRole('link', {
      name: /Select at least one recurrence pattern/,
    })
    await user.click(patternsError)
    expect(document.activeElement?.id).toBe('recurrencePatterns-error')
    expect(errors.getByRole('link', { name: /Choose a time zone from the list/ })).toBeDefined()
    const maxError = errors.getByRole('link', { name: /Enter a whole number from 2 to 12/ })
    await user.click(maxError)
    expect(document.activeElement).toBe(maximum)
    expect(maximum.getAttribute('aria-invalid')).toBe('true')
    expect(maximum.getAttribute('aria-describedby')).toBe('recurrenceMaxOccurrences-error')
    expect(zone.getAttribute('aria-invalid')).toBe('true')
    expect(api.to(PATCH)).toHaveLength(0)

    await user.click(settings.getByRole('checkbox', { name: words.en.monthly }))
    await user.clear(zone)
    await user.type(zone, 'Europe/Paris')
    await user.clear(maximum)
    await user.type(maximum, '13')
    await user.click(save)
    expect(api.to(PATCH)).toHaveLength(0)
    const rangeError = await screen.findByRole('alert', { name: 'Please check the form' })
    expect(
      within(rangeError).getByRole('link', { name: /Enter a whole number from 2 to 12/ }),
    ).toBeDefined()

    await user.clear(maximum)
    await user.type(maximum, '2')
    await user.click(save)
    await screen.findByText('Saved.')
    expect(api.to(PATCH)[0]?.body).toHaveProperty('recurrence', {
      allowedPatterns: ['monthly_weekday'],
      maxOccurrences: 2,
      timeZone: 'Europe/Paris',
    })
  })

  it.each([false, undefined])(
    'omits any recurrence write when the instance flag is %s, even with saved settings',
    async (admission) => {
      const api = setup(eventType({ recurrence }), () =>
        json(200, { recurringBookingsEnabled: admission }),
      )
      renderApp(PATH)
      const user = userEvent.setup()
      await user.type(await screen.findByLabelText('Title', { exact: true }), ' renamed')
      expectEditorHidden()
      await user.click(screen.getByRole('button', { name: 'Save changes' }))
      await screen.findByText('Saved.')
      expect(api.to(PATCH)[0]?.body).not.toHaveProperty('recurrence')
    },
  )

  it('waits for admission discovery before showing the editor', async () => {
    const pending = later()
    const api = setup(eventType({ recurrence }), () => pending.response)
    renderApp(PATH)
    await waitFor(() => expect(api.to(INSTANCE).length).toBeGreaterThan(0))
    expect(screen.getByRole('status', { name: 'Loading…' })).toBeDefined()
    expectEditorHidden()
    await pending.answer(instance())
    await screen.findByText(words.en.group, { selector: 'summary' })
  })

  it.each([403, 500])(
    'keeps admission unknown after an instance %s and retries',
    async (status) => {
      let failed = true
      setup(eventType({ recurrence }), () =>
        failed
          ? json(status, { error: status === 403 ? 'forbidden' : 'internal_error' })
          : instance(),
      )
      renderApp(PATH)
      expect(await screen.findByText(/Could not load the event type/)).toBeDefined()
      expectEditorHidden()
      failed = false
      await userEvent.setup().click(screen.getByRole('button', { name: 'Try again' }))
      await screen.findByText(words.en.group, { selector: 'summary' })
    },
  )
})
