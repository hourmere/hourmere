import { readFileSync } from 'node:fs'
import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeAll, describe, expect, it } from 'vitest'
import type { EventType } from '../../api/resources.ts'
import { chooseLanguage } from '../../i18n/store.ts'
import { resolveEventTypeEditor } from '../../test/event-type-editor.ts'
import { fakeApi, json, later, ME, profile, renderApp, signedInAs } from '../../test/fake-api.tsx'
import { EVENT_TYPE_ID, eventType, schedule } from '../../test/fixtures.ts'

beforeAll(resolveEventTypeEditor)

function setup(saved = eventType()) {
  return fakeApi({
    ...signedInAs(ME),
    ...profile(),
    'GET /api/v1/schedules': () => json(200, { data: [schedule()] }),
    [`GET /api/v1/event-types/${EVENT_TYPE_ID}`]: () => json(200, saved),
    'POST /api/v1/event-types': ({ body }) => {
      saved = eventType(body as Partial<EventType>)
      return json(201, saved)
    },
    [`PATCH /api/v1/event-types/${EVENT_TYPE_ID}`]: ({ body }) => {
      saved = { ...saved, ...(body as Partial<EventType>) }
      return json(200, saved)
    },
  })
}

function disclosureFor(field: HTMLElement) {
  const group = field.closest('details')
  expect(group).not.toBeNull()
  return group as HTMLDetailsElement
}

it('shows precisely four editable controls outside closed settings on create', async () => {
  chooseLanguage('en')
  setup()
  const view = renderApp('/app/event-types/new')
  await screen.findByLabelText('Title', { exact: true })
  const controls = [
    ...view.container.querySelectorAll('form input, form select, form textarea'),
  ].filter((control) => !control.closest('details'))
  expect(controls.map((control) => control.id)).toEqual([
    'title',
    'slug',
    'durationMinutes',
    'location-kind',
  ])
  const index = readFileSync('apps/site/src/content/docs/docs/index.md', 'utf8')
  const fields = ['Title', 'Booking link', 'Duration (minutes)', 'Where the meeting happens']
  expect(controls.map((control) => control.id)).toEqual(
    fields.map((label) => screen.getByLabelText(label, { exact: true }).id),
  )
  expect(index.replace(/\s+/g, ' ')).toContain(
    'things: **Title**, **Booking link**, **Duration (minutes)** and **Where the meeting happens**.',
  )
  const groups = [...view.container.querySelectorAll('details')]
  expect(groups.length).toBeGreaterThanOrEqual(8)
  expect(groups.every((group) => !group.open)).toBe(true)
  for (const group of groups)
    expect(group.querySelector('summary')?.textContent?.trim()).toBeTruthy()
})

it('submits the essentials create body with default deadlines when only essentials are filled', async () => {
  chooseLanguage('en')
  const api = setup()
  const user = userEvent.setup()
  renderApp('/app/event-types/new')
  await user.type(await screen.findByLabelText('Title', { exact: true }), 'Intro')
  await user.selectOptions(screen.getByLabelText('Where the meeting happens'), 'google_meet')
  await user.click(screen.getByRole('button', { name: 'Create event type' }))
  await waitFor(() => expect(api.to('POST /api/v1/event-types')).toHaveLength(1))
  // Literal essentials contract, including additive default deadline settings.
  expect(api.to('POST /api/v1/event-types')[0]?.body).toEqual({
    title: 'Intro',
    slug: 'intro',
    description: null,
    durationMinutes: 30,
    slotStepMinutes: null,
    bufferBeforeMinutes: 0,
    bufferAfterMinutes: 0,
    minimumNoticeMinutes: 0,
    maxBookingsPerDay: null,
    maxBookingsPerWeek: null,
    maxBookingsPerMonth: null,
    bookingWindowDays: null,
    rescheduleCutoffMinutes: null,
    cancelCutoffMinutes: null,
    location: { kind: 'google_meet' },
    questions: [],
    scheduleId: null,
    position: 0,
    isActive: true,
    isHidden: false,
    allowGuests: false,
    smsRemindersEnabled: false,
  })
})

describe.each(['en', 'zh-CN'] as const)('settings disclosures in %s', (language) => {
  it('uses native keyboard-operable summaries and preserves entered values when collapsed', async () => {
    chooseLanguage(language)
    setup()
    const user = userEvent.setup()
    renderApp('/app/event-types/new')
    await screen.findByLabelText(language === 'en' ? 'Title' : '标题', { exact: true })
    const field = document.getElementById('description') as HTMLTextAreaElement
    await user.click(
      screen.getByText(language === 'en' ? 'More settings' : '更多设置', { selector: 'summary' }),
    )
    const group = disclosureFor(field)
    const summary = group.querySelector('summary') as HTMLElement
    summary.focus()
    expect(document.activeElement).toBe(summary)
    // jsdom does not implement summary's native keyboard default; click is its activation event.
    await user.click(summary)
    expect(group.open).toBe(true)
    await user.type(field, 'Keep this description')
    await user.click(summary)
    expect(group.open).toBe(false)
    await user.click(summary)
    expect(field.value).toBe('Keep this description')
  })

  it('opens a closed settings group and focuses its invalid field on submit', async () => {
    chooseLanguage(language)
    setup()
    const user = userEvent.setup()
    renderApp('/app/event-types/new')
    await user.type(
      await screen.findByLabelText(language === 'en' ? 'Title' : '标题', { exact: true }),
      'Intro',
    )
    const field = document.getElementById('bufferBeforeMinutes') as HTMLInputElement
    const group = disclosureFor(field)
    group.open = true
    fireEvent.change(field, { target: { value: '-1' } })
    group.open = false
    await user.click(
      screen.getByRole('button', {
        name: language === 'en' ? 'Create event type' : '创建活动类型',
      }),
    )
    await waitFor(() => expect(group.open).toBe(true))
    await waitFor(() => expect(document.activeElement).toBe(field))
    expect(field.getAttribute('aria-invalid')).toBe('true')
  })
})

it('keeps custom sections open inside collapsed More settings and preserves their values after a collapsed title-only save', async () => {
  chooseLanguage('en')
  const original = eventType({
    description: 'Retained description',
    isActive: false,
    isHidden: true,
    position: 9,
    allowedDurationsMinutes: [15, 30, 60],
    bufferBeforeMinutes: 10,
    bufferAfterMinutes: 15,
    minimumNoticeMinutes: 120,
    bookingWindowDays: 42,
    slotStepMinutes: 15,
    maxBookingsPerDay: 2,
    maxBookingsPerWeek: 5,
    maxBookingsPerMonth: 12,
    allowGuests: true,
    waitlist: { enabled: true },
    questions: [{ id: 'topic', label: 'Topic', type: 'short_text', required: true }],
    notifications: {
      reminders: [],
      followUps: [
        {
          id: 'thanks',
          offsetMinutes: 60,
          recipients: { invitee: true, host: false, guests: false },
        },
      ],
    },
    successRedirect: {
      url: 'https://example.com/thanks',
      parameters: ['start'],
      includeInviteePersonalData: false,
      allowEmbedParent: true,
    },
  })
  const api = setup(original)
  const user = userEvent.setup()
  const view = renderApp(`/app/event-types/${EVENT_TYPE_ID}`)
  const title = await screen.findByLabelText('Title', { exact: true })
  const more = screen.getByText('More settings', { selector: 'summary' })
  expect(disclosureFor(more).open).toBe(false)
  expect(more.textContent).toContain('Sections with custom settings: 5')
  expect(disclosureFor(more).contains(document.getElementById('one-time-links'))).toBe(true)
  expect(document.getElementById('delete-heading')?.closest('details')).toBeNull()
  expect(
    more.compareDocumentPosition(document.getElementById('delete-heading') as HTMLElement) &
      Node.DOCUMENT_POSITION_FOLLOWING,
  ).toBeTruthy()
  await user.click(more)
  for (const id of [
    'description',
    'bufferBeforeMinutes',
    'allowedDurationsMinutes',
    'waitlist',
    'questions-heading',
    'successRedirect.url',
    'notifications',
  ]) {
    expect(disclosureFor(document.getElementById(id) as HTMLElement).open).toBe(true)
  }
  for (const group of view.container.querySelectorAll('details')) group.open = false
  await user.clear(title)
  await user.type(title, 'Renamed')
  await user.click(screen.getByRole('button', { name: 'Save changes' }))
  await screen.findByText('Saved.')
  const body = api.to(`PATCH /api/v1/event-types/${EVENT_TYPE_ID}`)[0]?.body as Partial<EventType>
  expect({ ...original, ...body }).toEqual({ ...original, title: 'Renamed' })
})

it('keeps move controls focused and omits locations when their original order is restored', async () => {
  chooseLanguage('en')
  const api = setup(
    eventType({
      location: { kind: 'google_meet' },
      locations: [
        { id: 'meet', kind: 'google_meet' },
        { id: 'zoom', kind: 'zoom' },
        { id: 'office', kind: 'in_person', address: '42 Main Street' },
      ],
    }),
  )
  const user = userEvent.setup()
  renderApp(`/app/event-types/${EVENT_TYPE_ID}`)
  const title = await screen.findByLabelText('Title', { exact: true })
  const office = await screen.findByRole('group', { name: 'In person' })
  const up = within(office).getByRole('button', { name: 'Move location up' })
  const down = within(office).getByRole('button', { name: 'Move location down' })
  const save = screen.getByRole('button', { name: 'Save changes' })
  const patch = `PATCH /api/v1/event-types/${EVENT_TYPE_ID}` as const

  up.focus()
  await user.keyboard('{Enter}')
  expect(document.activeElement).toBe(up)
  await user.keyboard('{Enter}')
  expect(document.activeElement).toBe(down)
  expect(screen.getByText('Save your changes before sharing this address.')).toBeTruthy()
  await user.keyboard('{Enter}')
  expect(document.activeElement).toBe(down)
  await user.keyboard('{Enter}')
  expect(document.activeElement).toBe(up)
  expect(screen.queryByText('Save your changes before sharing this address.')).toBeNull()

  await user.click(save)
  await screen.findByText('No changes to save.')
  expect(api.to(patch)).toHaveLength(0)
  await user.type(title, ' updated')
  await user.click(save)
  await screen.findByText('Saved.')
  expect(api.to(patch)).toHaveLength(1)
  expect(api.to(patch)[0]?.body).toMatchObject({ title: 'Intro call updated' })
  expect(api.to(patch)[0]?.body).not.toHaveProperty('locations')
})

it('reopens a group when returning from the error summary after it was collapsed again', async () => {
  chooseLanguage('en')
  setup()
  const user = userEvent.setup()
  renderApp('/app/event-types/new')
  await user.type(await screen.findByLabelText('Title', { exact: true }), 'Intro')
  const field = document.getElementById('bufferAfterMinutes') as HTMLInputElement
  const group = disclosureFor(field)
  fireEvent.change(field, { target: { value: '-1' } })
  await user.click(screen.getByRole('button', { name: 'Create event type' }))
  await waitFor(() => expect(group.open).toBe(true))
  await user.click(group.querySelector('summary') as HTMLElement)
  expect(group.open).toBe(false)
  const link = document.querySelector('a[href="#bufferAfterMinutes"]') as HTMLAnchorElement
  expect(link).not.toBeNull()
  await user.click(link)
  expect(group.open).toBe(true)
  expect(document.activeElement).toBe(field)
})

describe.each(['en', 'zh-CN'] as const)('first-screen feedback in %s', (language) => {
  it('focuses the summary for a visible duration error and links to the invalid input', async () => {
    chooseLanguage(language)
    setup()
    const user = userEvent.setup()
    renderApp('/app/event-types/new')
    await screen.findByLabelText(language === 'en' ? 'Title' : '标题', { exact: true })
    fireEvent.change(document.getElementById('title') as HTMLElement, {
      target: { value: 'Intro' },
    })
    const duration = document.getElementById('durationMinutes') as HTMLInputElement
    fireEvent.change(duration, { target: { value: '2000' } })
    await user.click(
      screen.getByRole('button', {
        name: language === 'en' ? 'Create event type' : '创建活动类型',
      }),
    )
    const summary = document.querySelector('.error-summary') as HTMLElement
    expect(document.activeElement).toBe(summary)
    expect(duration.getAttribute('aria-invalid')).toBe('true')
    expect(document.querySelectorAll('.field-error')).toHaveLength(1)
    expect(
      disclosureFor(document.getElementById('allowedDurationsMinutes') as HTMLElement).open,
    ).toBe(false)
    const link = within(summary).getByRole('link')
    expect(link.textContent).toContain(language === 'en' ? 'Duration (minutes)' : '时长（分钟）')
    await user.click(link)
    expect(document.activeElement).toBe(duration)
  })
})

it('keeps focus on a reminder edit after the user closes a failed field group', async () => {
  chooseLanguage('en')
  setup()
  const user = userEvent.setup()
  renderApp('/app/event-types/new')
  await user.type(await screen.findByLabelText('Title', { exact: true }), 'Intro')
  const invalid = document.getElementById('bufferAfterMinutes') as HTMLInputElement
  fireEvent.change(invalid, { target: { value: '-1' } })
  await user.click(screen.getByRole('button', { name: 'Create event type' }))
  const group = disclosureFor(invalid)
  await user.click(group.querySelector('summary') as HTMLElement)
  expect(group.open).toBe(false)
  await user.click(screen.getByText('More settings', { selector: 'summary' }))
  const notifications = disclosureFor(document.getElementById('notifications') as HTMLElement)
  await user.click(notifications.querySelector('summary') as HTMLElement)
  const offset = notifications.querySelector('input[inputmode="numeric"]') as HTMLInputElement
  await user.click(offset)
  fireEvent.change(offset, { target: { value: '120' } })
  expect(group.open).toBe(false)
  expect(document.activeElement).toBe(offset)
})

it('shows the no-schedule notice on create without opening settings', async () => {
  chooseLanguage('en')
  fakeApi({
    ...signedInAs(ME),
    ...profile(),
    'GET /api/v1/schedules': () => json(200, { data: [] }),
  })
  renderApp('/app/event-types/new')
  await screen.findByLabelText('Title', { exact: true })
  const notice = screen.getByText(/You have no schedule yet/)
  expect(notice.closest('details')).toBeNull()
  expect(screen.getByRole('link', { name: 'Set your availability' })).toBeTruthy()
})

it('shows team-role loading and failure on create without an empty Hosts group', async () => {
  chooseLanguage('en')
  const me = { ...ME, organization: { ...ME.organization, personal: false } }
  const membership = later()
  fakeApi({
    ...signedInAs(me),
    ...profile(),
    'GET /api/v1/schedules': () => json(200, { data: [schedule()] }),
    'GET /api/auth/organization/get-active-member': () =>
      membership.response.then((response) => response.clone()),
  })
  renderApp('/app/event-types/new')
  await screen.findByLabelText('Title', { exact: true })
  const loading = screen.getByText('Loading your team role…')
  expect(loading.closest('details')).toBeNull()
  expect(loading.getAttribute('role')).toBe('status')
  expect(screen.queryByText('Hosts', { selector: 'summary' })).toBeNull()
  expect(screen.queryByRole('heading', { name: 'Hosts' })).toBeNull()

  await membership.answer(json(500, { message: 'Unavailable' }))
  const notice = await screen.findByText('Could not load your team role.')
  expect(notice.closest('details')).toBeNull()
  expect(notice.closest('[role="alert"]')).not.toBeNull()
  expect(screen.queryByText('Hosts', { selector: 'summary' })).toBeNull()
  expect(screen.queryByRole('heading', { name: 'Hosts' })).toBeNull()
})

it('reveals a nested deep link on initial load, including when both disclosures start closed', async () => {
  chooseLanguage('en')
  setup()
  renderApp(`/app/event-types/${EVENT_TYPE_ID}#description`)
  const field = await screen.findByLabelText('Description (optional)')
  await waitFor(() => expect(document.activeElement).toBe(field))
  expect(disclosureFor(field).open).toBe(true)
  expect(disclosureFor(screen.getByText('More settings', { selector: 'summary' })).open).toBe(true)
})

it('reopens both levels on validation and on a second visit from the error summary', async () => {
  chooseLanguage('zh-CN')
  const api = setup()
  const user = userEvent.setup()
  renderApp(`/app/event-types/${EVENT_TYPE_ID}`)
  const more = await screen.findByText('更多设置', { selector: 'summary' })
  const display = screen.getByText('说明与显示设置', { selector: 'summary' })
  const position = document.getElementById('position') as HTMLInputElement
  await user.click(more)
  await user.click(display)
  fireEvent.change(position, { target: { value: '1.2' } })
  expect(more.textContent).toContain('1 个分区已自定义')
  await user.click(display)
  await user.click(more)
  await user.click(screen.getByRole('button', { name: '保存更改' }))
  expect(position.getAttribute('aria-invalid')).toBe('true')
  expect(document.activeElement).toBe(position)
  expect(disclosureFor(more).open && disclosureFor(display).open).toBe(true)
  await user.click(display)
  await user.click(more)
  await user.click(document.querySelector('a[href="#position"]') as HTMLElement)
  expect(disclosureFor(more).open && disclosureFor(display).open).toBe(true)
  expect(document.activeElement).toBe(position)
  expect(api.calls.every((call) => call.method === 'GET')).toBe(true)
})
