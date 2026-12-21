import { act, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { chooseLanguage } from '../i18n/store.ts'
import type { UiText } from '../i18n/translate.ts'
import { BookingForm, type BookingFormValues, validateBookingForm } from './BookingForm.tsx'
import { EmbeddedContext } from './embed-context.ts'
import type { FieldErrors, Question } from './validation.ts'

const valid: BookingFormValues = {
  name: 'Ada',
  email: 'ada@example.com',
  guests: [],
  answers: {},
}
const topics: Question = {
  id: 'topics',
  label: 'Topics',
  type: 'multi_select',
  required: true,
  options: ['One', 'Two'],
}

function Form({
  initial = valid,
  questions = [],
  serverErrors = {},
  formError = null,
  onSubmit = vi.fn(),
}: {
  initial?: BookingFormValues
  questions?: Question[]
  serverErrors?: FieldErrors
  formError?: UiText | null
  onSubmit?: () => void
}) {
  const [values, setValues] = useState(initial)
  return (
    <BookingForm
      allowGuests
      questions={questions}
      values={values}
      onChange={setValues}
      serverErrors={serverErrors}
      formError={formError}
      submitting={false}
      onSubmit={onSubmit}
    />
  )
}

describe('public booking form polish', () => {
  it('ignores untouched guests but validates both fields of every partially completed row', () => {
    expect(
      validateBookingForm([], {
        ...valid,
        guests: [{ name: ' ', email: '\t' }],
      }),
    ).toEqual({})
    expect(
      validateBookingForm([], {
        ...valid,
        guests: [
          { name: '', email: '' },
          { name: 'Guest', email: '' },
          { name: '', email: 'other@example.com' },
        ],
      }),
    ).toEqual({
      'guest-1-email': 'Enter an email address.',
      'guest-2-name': 'Enter a name.',
    })
    expect(
      validateBookingForm([], {
        ...valid,
        guests: [
          ...Array.from({ length: 10 }, () => ({ name: 'Guest', email: 'guest@example.com' })),
          { name: '', email: '' },
        ],
      }),
    ).toEqual({})
    expect(
      validateBookingForm([], {
        ...valid,
        guests: Array.from({ length: 11 }, () => ({ name: 'Guest', email: 'guest@example.com' })),
      }).guests,
    ).toBeDefined()
  })

  it('allows an added empty guest row to submit and keeps compact row hooks', async () => {
    const user = userEvent.setup(),
      onSubmit = vi.fn()
    render(<Form onSubmit={onSubmit} />)
    await user.click(screen.getByRole('button', { name: 'Add a guest' }))
    const guest = screen.getByLabelText('Guest 1 name').closest('.guest')
    expect(guest?.children).toHaveLength(3)
    expect(guest?.children[0]?.className).toBe('field')
    expect(guest?.children[1]?.className).toBe('field')
    expect(guest?.lastElementChild?.classList.contains('guest-remove')).toBe(true)
    await user.click(screen.getByRole('button', { name: 'Confirm booking' }))
    expect(onSubmit).toHaveBeenCalledOnce()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('focuses a linked error summary on every failed attempt and scrolls to fields', async () => {
    const user = userEvent.setup(),
      onSubmit = vi.fn(),
      scrollIntoView = vi.fn()
    render(<Form initial={{ ...valid, name: '', email: '' }} onSubmit={onSubmit} />)
    await user.click(screen.getByRole('button', { name: 'Confirm booking' }))
    expect(screen.queryAllByRole('alert')).toHaveLength(1)
    const summary = screen.getByRole('alert'),
      name = screen.getByLabelText('Your name')
    expect(summary.classList.contains('error-summary')).toBe(true)
    expect(summary.parentElement?.firstElementChild).toBe(summary)
    expect(document.activeElement).toBe(summary)
    expect(within(summary).getByRole('heading').textContent).toBe('Please check the form')
    expect(onSubmit).not.toHaveBeenCalled()
    Object.defineProperty(name, 'scrollIntoView', { configurable: true, value: scrollIntoView })
    await user.click(within(summary).getByRole('link', { name: 'Your name: Enter your name.' }))
    expect(document.activeElement).toBe(name)
    expect(scrollIntoView).toHaveBeenCalledWith({ block: 'center' })
    await user.click(screen.getByRole('button', { name: 'Confirm booking' }))
    expect(document.activeElement).toBe(summary)
    fireEvent.change(name, { target: { value: 'Ada' } })
    expect(within(summary).queryByRole('link', { name: /Your name:/ })).toBeNull()
  })

  it('links server errors to guest rows and option groups with unique focusable IDs', async () => {
    const user = userEvent.setup()
    render(
      <Form
        initial={{ ...valid, guests: [{ name: 'Guest', email: '' }] }}
        questions={[topics]}
        serverErrors={{
          guests: 'The host no longer allows guests. Remove the guests to continue.',
          'q-topics': 'Choose at least one option.',
          'guest-0-email': 'Enter an email address.',
        }}
      />,
    )
    const summary = screen.getByRole('alert')
    for (const link of within(summary).getAllByRole('link')) {
      const target = document.getElementById(link.getAttribute('href')?.slice(1) ?? '')
      expect(target).not.toBeNull()
      await user.click(link)
      expect(document.activeElement).toBe(target)
    }
    expect(screen.getByRole('group', { name: 'Topics' }).classList.contains('choices')).toBe(true)
    expect(screen.getAllByRole('checkbox').every((box) => box.closest('.choice'))).toBe(true)
  })

  it.each(['client', 'server'] as const)(
    'lists %s errors in the rendered field order with questions before guests',
    async (source) => {
      const user = userEvent.setup()
      render(
        <Form
          initial={{
            ...valid,
            name: '',
            email: '',
            guests: [{ name: 'Guest', email: '' }],
          }}
          questions={[
            topics,
            { id: 'company', label: 'Company', type: 'short_text', required: true },
          ]}
          serverErrors={
            source === 'server'
              ? {
                  'guest-0-email': 'Enter an email address.',
                  'q-company': 'Enter an answer.',
                  guests: 'The host no longer allows guests. Remove the guests to continue.',
                  email: 'Enter an email address.',
                  'q-topics': 'Choose at least one option.',
                  name: 'Enter your name.',
                }
              : {}
          }
        />,
      )
      if (source === 'client') {
        await user.click(screen.getByRole('button', { name: 'Confirm booking' }))
      }
      const links = within(screen.getByRole('alert')).getAllByRole('link')
      const fields = links.map((link) =>
        document.getElementById(link.getAttribute('href')?.slice(1) ?? ''),
      )
      expect(fields.map((field) => field?.getAttribute('data-field'))).toEqual([
        'name',
        'email',
        'q-topics',
        'q-company',
        ...(source === 'server' ? ['guests'] : []),
        'guest-0-email',
      ])
      for (let i = 1; i < fields.length; i++) {
        expect(
          (fields[i - 1]?.compareDocumentPosition(fields[i] as HTMLElement) ?? 0) &
            Node.DOCUMENT_POSITION_FOLLOWING,
        ).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
      }
    },
  )

  it.each([
    [
      'en',
      'What would you like to discuss?',
      'What would you like to discuss? This answer is required.',
      'Your name: Enter your name.',
    ],
    [
      'en',
      '🙂 42 مرحبا (Topic)?',
      '🙂 42 مرحبا (Topic)? This answer is required.',
      'Your name: Enter your name.',
    ],
    ['zh-CN', '你想讨论什么？', '你想讨论什么？此问题为必答项。', '你的姓名：请输入你的姓名。'],
    ['zh-CN', '请补充：', '请补充：此问题为必答项。', '你的姓名：请输入你的姓名。'],
    ['zh-CN', '请补充。', '请补充。此问题为必答项。', '你的姓名：请输入你的姓名。'],
    [
      'zh-CN',
      'What would you like to discuss?',
      'What would you like to discuss? 此问题为必答项。',
      '你的姓名：请输入你的姓名。',
    ],
    ['zh-CN', 'Topic:', 'Topic: 此问题为必答项。', '你的姓名：请输入你的姓名。'],
    [
      'en',
      '你想讨论什么？',
      '你想讨论什么？ This answer is required.',
      'Your name: Enter your name.',
    ],
  ] as const)(
    'adds no second colon after a %s question label that already ends in punctuation',
    async (language, label, expected, plainLabel) => {
      chooseLanguage(language)
      const user = userEvent.setup()
      render(
        <Form
          initial={{ ...valid, name: '' }}
          questions={[{ id: 'topic', label, type: 'short_text', required: true }]}
        />,
      )
      await user.click(
        screen.getByRole('button', { name: language === 'en' ? 'Confirm booking' : '确认预约' }),
      )
      const summary = screen.getByRole('alert')
      const link = within(summary).getByRole('link', { name: expected })
      expect(link.querySelector('bdi')?.textContent).toBe(label)
      await user.click(link)
      expect(document.activeElement).toBe(screen.getByLabelText(label))
      expect(within(summary).getByRole('link', { name: plainLabel })).toBeDefined()
    },
  )

  it('uses automatic direction for names, free-text answers and custom option labels', async () => {
    const user = userEvent.setup()
    const onSubmit = vi.fn()
    const name = '🙂 42 مرحبا (Name)'
    const notes = 'שלום (Details)\n\n中文'
    const option = 'العربية (Option 1)'
    render(
      <Form
        initial={{ ...valid, name, guests: [{ name: 'אביגיל', email: 'guest@example.invalid' }] }}
        questions={[
          { id: 'notes', label: 'تفاصيل (Notes)', type: 'long_text', required: true },
          {
            id: 'choice',
            label: '选择 (Choice)',
            type: 'select',
            required: true,
            options: [option],
          },
        ]}
        onSubmit={onSubmit}
      />,
    )
    expect(screen.getByLabelText('Your name').getAttribute('dir')).toBe('auto')
    expect(screen.getByLabelText('Guest 1 name').getAttribute('dir')).toBe('auto')
    const answer = screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'تفاصيل (Notes)' })
    expect(answer.getAttribute('dir')).toBe('auto')
    fireEvent.change(answer, { target: { value: notes } })
    expect(answer.value).toBe(notes)
    const choice = screen.getByRole<HTMLSelectElement>('combobox', { name: '选择 (Choice)' })
    expect(screen.getByRole('option', { name: option }).getAttribute('dir')).toBe('auto')
    await user.selectOptions(choice, option)
    expect(choice.value).toBe(option)
    expect(screen.getByLabelText<HTMLInputElement>('Your name').value).toBe(name)
    await user.click(screen.getByRole('button', { name: 'Confirm booking' }))
    expect(onSubmit).toHaveBeenCalledOnce()
  })

  it('shows form-wide failures once in the same summary and localizes public headings', () => {
    chooseLanguage('zh-CN')
    const { rerender } = render(<Form formError="Check the form and try again." />)
    expect(screen.getAllByRole('alert')).toHaveLength(1)
    expect(screen.getByRole('heading').textContent).toBe('无法保存')
    expect(screen.getByRole('alert').textContent).toContain('请检查表单后重试。')
    rerender(<Form serverErrors={{ email: 'Enter an email address.' }} />)
    expect(screen.getByRole('heading').textContent).toBe('请检查表单')
    expect(screen.getByRole('link').textContent).toBe('邮箱：请输入邮箱地址。')
  })
})

describe('phone booking actions', () => {
  function phoneViewport() {
    const media = Object.assign(new EventTarget(), { matches: true })
    const viewport = Object.assign(new EventTarget(), { height: 640, offsetTop: 0, scale: 1 })
    vi.stubGlobal('innerHeight', 640)
    vi.stubGlobal('matchMedia', () => media)
    vi.stubGlobal('visualViewport', viewport)
    return { media, viewport }
  }

  it.each([
    { scale: 1.0000001, height: 640 },
    { scale: 0, height: 0 },
  ])('reserves the dock on initial layout at scale $scale and height $height', (initial) => {
    const { viewport } = phoneViewport()
    Object.assign(viewport, initial)
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 360, 61))
    render(
      <div className="public">
        <Form />
      </div>,
    )
    const bar = screen.getByRole('button', { name: 'Confirm booking' }).parentElement
    const root = document.documentElement
    expect(bar?.hasAttribute('data-docked')).toBe(true)
    expect(bar?.hasAttribute('data-viewport-constrained')).toBe(false)
    expect(root.style.getPropertyValue('--booking-actions-height')).toBe('61px')
    expect(root.style.getPropertyValue('--booking-viewport-inset')).toBe('0px')
  })

  it('defers docking through touchend and applies the latest viewport on click or cancel', () => {
    const { viewport } = phoneViewport()
    viewport.scale = 2
    render(
      <div className="public">
        <Form />
      </div>,
    )
    const email = screen.getByLabelText('Email')
    const bar = screen.getByRole('button', { name: 'Confirm booking' }).parentElement
    const inset = () => document.documentElement.style.getPropertyValue('--booking-viewport-inset')
    expect(bar?.hasAttribute('data-docked')).toBe(false)
    fireEvent.touchStart(email)
    viewport.scale = 1
    viewport.height = 400
    viewport.dispatchEvent(new Event('resize'))
    fireEvent.touchEnd(email, { touches: [] })
    viewport.offsetTop = 10
    viewport.dispatchEvent(new Event('scroll'))
    expect(bar?.hasAttribute('data-docked')).toBe(false)
    expect(inset()).toBe('')
    fireEvent.click(email)
    expect(bar?.hasAttribute('data-docked')).toBe(true)
    expect(inset()).toBe('230px')

    fireEvent.touchStart(email)
    viewport.height = 630
    viewport.dispatchEvent(new Event('resize'))
    expect(inset()).toBe('230px')
    fireEvent.touchCancel(email)
    expect(inset()).toBe('0px')
  })

  it('resumes viewport updates after a gesture without a click and clears pending work on unmount', () => {
    vi.useFakeTimers()
    try {
      const { viewport } = phoneViewport()
      const { unmount } = render(
        <div className="public">
          <Form />
        </div>,
      )
      const email = screen.getByLabelText('Email')
      const bar = screen.getByRole('button', { name: 'Confirm booking' }).parentElement
      fireEvent.touchStart(email)
      viewport.scale = 2
      viewport.dispatchEvent(new Event('resize'))
      fireEvent.touchEnd(email, { touches: [] })
      expect(bar?.hasAttribute('data-docked')).toBe(true)
      vi.runAllTimers()
      expect(bar?.hasAttribute('data-docked')).toBe(false)

      fireEvent.touchStart(email)
      viewport.scale = 1
      viewport.dispatchEvent(new Event('resize'))
      fireEvent.touchEnd(email, { touches: [] })
      unmount()
      vi.runAllTimers()
      expect(document.documentElement.style.getPropertyValue('--booking-actions-height')).toBe('')
    } finally {
      vi.useRealTimers()
    }
  })

  it('docks a single native submit at the end of the form and leaves desktop and embeds in flow', async () => {
    const { media } = phoneViewport()
    const user = userEvent.setup()
    const submit = vi.fn()
    const form = (embedded: boolean) => (
      <div className="public">
        <EmbeddedContext value={embedded}>
          <Form onSubmit={submit} />
        </EmbeddedContext>
      </div>
    )
    const { rerender } = render(form(false))
    const confirm = screen.getByRole<HTMLButtonElement>('button', { name: 'Confirm booking' })
    const bar = confirm.parentElement
    expect(bar?.hasAttribute('data-docked')).toBe(true)
    expect(confirm.form?.lastElementChild).toBe(bar)
    expect(confirm.type).toBe('submit')
    await user.tab()
    expect(document.activeElement).toBe(screen.getByLabelText('Your name'))
    await user.tab()
    expect(document.activeElement).toBe(screen.getByLabelText('Email'))
    await user.tab()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Add a guest' }))
    await user.tab()
    expect(document.activeElement).toBe(confirm)
    await user.keyboard('{Enter}')
    expect(submit).toHaveBeenCalledOnce()

    media.matches = false
    media.dispatchEvent(new Event('change'))
    expect(bar?.hasAttribute('data-docked')).toBe(false)
    media.matches = true
    media.dispatchEvent(new Event('change'))
    expect(bar?.hasAttribute('data-docked')).toBe(true)
    rerender(form(true))
    expect(bar?.hasAttribute('data-docked')).toBe(false)
    expect(screen.getByRole('button', { name: 'Confirm booking' })).toBe(confirm)
  })

  it('tracks the keyboard inset and scrolls the active field clear of the dock', () => {
    const { viewport } = phoneViewport()
    let frame: FrameRequestCallback = () => {}
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frame = callback
      return 1
    })
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
    const scrollBy = vi.spyOn(window, 'scrollBy').mockImplementation(() => {})
    const root = document.documentElement
    const dockHeight = 61
    const rect = Element.prototype.getBoundingClientRect
    vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: Element,
    ) {
      if (this.classList.contains('booking-form-actions')) {
        const inset = Number.parseFloat(root.style.getPropertyValue('--booking-viewport-inset'))
        return { ...rect.call(this), height: dockHeight, top: 640 - inset - dockHeight }
      }
      return this.getAttribute('data-field') === 'email'
        ? { ...rect.call(this), top: 321, height: 44, bottom: 365 }
        : rect.call(this)
    })
    const { unmount } = render(
      <div className="public">
        <Form />
      </div>,
    )
    const confirm = screen.getByRole('button', { name: 'Confirm booking' })
    const email = screen.getByLabelText('Email')
    act(() => email.focus())
    frame(0)
    expect(scrollBy).not.toHaveBeenCalled()
    expect(root.style.getPropertyValue('--booking-actions-height')).toBe('61px')

    viewport.height = 361
    viewport.dispatchEvent(new Event('resize'))
    frame(0)
    expect(root.style.getPropertyValue('--booking-viewport-inset')).toBe('279px')
    expect(scrollBy).toHaveBeenCalledExactlyOnceWith({ top: 73, behavior: 'instant' })
    expect(document.activeElement).toBe(email)

    viewport.offsetTop = 42
    viewport.dispatchEvent(new Event('scroll'))
    expect(root.style.getPropertyValue('--booking-viewport-inset')).toBe('237px')
    expect(scrollBy).toHaveBeenCalledTimes(1)

    viewport.height = 220
    viewport.dispatchEvent(new Event('resize'))
    expect(confirm.parentElement?.hasAttribute('data-docked')).toBe(false)
    expect(root.style.getPropertyValue('--booking-viewport-inset')).toBe('378px')
    frame(0)
    expect(scrollBy).toHaveBeenLastCalledWith({ top: 111, behavior: 'instant' })
    viewport.height = 640
    viewport.offsetTop = 0
    viewport.dispatchEvent(new Event('resize'))
    expect(confirm.parentElement?.hasAttribute('data-docked')).toBe(true)
    expect(root.style.getPropertyValue('--booking-viewport-inset')).toBe('0px')

    viewport.scale = 2
    viewport.dispatchEvent(new Event('resize'))
    expect(confirm.parentElement?.hasAttribute('data-docked')).toBe(false)
    viewport.scale = 1
    viewport.dispatchEvent(new Event('resize'))
    expect(confirm.parentElement?.hasAttribute('data-docked')).toBe(true)

    unmount()
    expect(root.style.getPropertyValue('--booking-actions-height')).toBe('')
    expect(root.style.getPropertyValue('--booking-viewport-inset')).toBe('')
    viewport.dispatchEvent(new Event('resize'))
    expect(root.style.getPropertyValue('--booking-actions-height')).toBe('')
  })
})

const locationChoices = [
  { id: 'office', kind: 'in_person', label: 'Our office' },
  { id: 'phone', kind: 'phone', askInvitee: true as const, isDefault: true as const },
]

function LocationForm({ single = false, onSubmit = vi.fn() }) {
  const [values, setValues] = useState(valid)
  return (
    <BookingForm
      allowGuests={false}
      questions={[]}
      values={values}
      onChange={setValues}
      locations={single ? locationChoices.slice(1) : locationChoices}
      serverErrors={{}}
      formError={null}
      submitting={false}
      onSubmit={onSubmit}
    />
  )
}

describe('invitee location choice', () => {
  it('uses native radios, selects the default, and supports keyboard changes', async () => {
    const user = userEvent.setup()
    render(<LocationForm />)
    const group = screen.getByRole('group', { name: 'Meeting location' })
    const phone = within(group).getByRole('radio', { name: 'Phone call' })
    const office = within(group).getByRole('radio', { name: 'Our office' })
    expect((phone as HTMLInputElement).checked).toBe(true)
    phone.focus()
    await user.keyboard('{ArrowLeft}')
    expect((office as HTMLInputElement).checked).toBe(true)
    expect(screen.queryByLabelText('Your phone number')).toBeNull()
    await user.keyboard('{ArrowRight}')
    expect((phone as HTMLInputElement).checked).toBe(true)
    expect(screen.getByLabelText('Your phone number').getAttribute('type')).toBe('tel')
  })

  it('collects a valid phone for a single option without showing a selector', async () => {
    const user = userEvent.setup()
    const submit = vi.fn()
    render(<LocationForm single onSubmit={submit} />)
    expect(screen.queryByRole('radio')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Confirm booking' }))
    expect(submit).not.toHaveBeenCalled()
    const phone = screen.getByLabelText('Your phone number')
    expect(phone.getAttribute('aria-invalid')).toBe('true')
    await user.type(phone, '+123')
    await user.click(screen.getByRole('button', { name: 'Confirm booking' }))
    expect(submit).not.toHaveBeenCalled()
    await user.clear(phone)
    await user.type(phone, '+1 (415) 555-0123')
    await user.click(screen.getByRole('button', { name: 'Confirm booking' }))
    expect(submit).toHaveBeenCalledOnce()
  })

  it('rejects removed choices and requires phone only for the chosen phone option', () => {
    expect(
      validateBookingForm([], { ...valid, locationOptionId: 'gone' }, locationChoices),
    ).toHaveProperty('locationOptionId')
    expect(validateBookingForm([], valid, locationChoices)).toHaveProperty('inviteePhone')
    expect(
      validateBookingForm([], { ...valid, locationOptionId: 'office' }, locationChoices),
    ).toEqual({})
    for (const inviteePhone of [
      '+01234567',
      '+123456',
      '+1234567890123456',
      '4155550123',
      '+1/4155550123',
    ]) {
      expect(validateBookingForm([], { ...valid, inviteePhone }, locationChoices)).toHaveProperty(
        'inviteePhone',
      )
    }
  })
})
