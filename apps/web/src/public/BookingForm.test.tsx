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

  const touch = { pointerType: 'touch', isPrimary: true }
  const inset = () => document.documentElement.style.getPropertyValue('--booking-viewport-inset')

  it.each([
    { scale: 1, height: 640 },
    { scale: 1.0000001, height: 580 },
    { scale: 0, height: 0 },
    { scale: 1, height: 220 },
  ])(
    'keeps actions in flow from the first layout at scale $scale and height $height',
    (initial) => {
      const { viewport } = phoneViewport()
      Object.assign(viewport, initial)
      const submit = vi.fn()
      render(
        <div className="public">
          <Form onSubmit={submit} />
        </div>,
      )
      const email = screen.getByLabelText('Email')
      const confirm = screen.getByRole<HTMLButtonElement>('button', { name: 'Confirm booking' })
      const bar = confirm.parentElement
      const expectInFlow = () => {
        expect(confirm.form?.lastElementChild).toBe(bar)
        expect(bar?.hasAttribute('data-docked')).toBe(false)
        expect(bar?.style.top).toBe('')
        expect(bar?.style.bottom).toBe('')
        expect(document.documentElement.style.getPropertyValue('--booking-actions-height')).toBe('')
      }
      expectInFlow()
      fireEvent.pointerDown(email, touch)
      Object.assign(viewport, { scale: 1, height: 400 })
      viewport.dispatchEvent(new Event('resize'))
      act(() => email.focus())
      expectInFlow()
      fireEvent.pointerUp(email, touch)
      viewport.offsetTop = 10
      viewport.dispatchEvent(new Event('scroll'))
      expectInFlow()
      fireEvent.click(email)
      expectInFlow()
      expect(document.activeElement).toBe(email)
      expect(submit).not.toHaveBeenCalled()
      expect(inset()).toBe('230px')
      viewport.height = 640
      viewport.offsetTop = 0
      viewport.dispatchEvent(new Event('resize'))
      expectInFlow()
      expect(inset()).toBe('')
    },
  )

  it('defers keyboard scrolling until click or cancellation, even after pointerup', () => {
    const { viewport } = phoneViewport()
    let frame: FrameRequestCallback = () => {}
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frame = callback
      return 1
    })
    const scrollBy = vi.spyOn(window, 'scrollBy').mockImplementation(() => {})
    render(
      <div className="public">
        <Form />
      </div>,
    )
    const email = screen.getByLabelText('Email')
    vi.spyOn(email, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 321, 360, 44))
    fireEvent.pointerDown(email, touch)
    viewport.height = 361
    viewport.dispatchEvent(new Event('resize'))
    act(() => email.focus())
    frame(0)
    fireEvent.pointerUp(email, touch)
    expect(inset()).toBe('')
    expect(scrollBy).not.toHaveBeenCalled()
    fireEvent.click(email)
    expect(inset()).toBe('279px')
    frame(0)
    expect(scrollBy).toHaveBeenCalledExactlyOnceWith({ top: 12, behavior: 'instant' })

    fireEvent.pointerDown(email, touch)
    viewport.height = 630
    viewport.dispatchEvent(new Event('resize'))
    expect(inset()).toBe('279px')
    fireEvent.pointerCancel(email, touch)
    expect(inset()).toBe('10px')
  })

  it('resumes keyboard updates after a gesture without a click and cancels pending work on unmount', () => {
    vi.useFakeTimers()
    try {
      const { viewport } = phoneViewport()
      const { unmount } = render(
        <div className="public">
          <Form />
        </div>,
      )
      const email = screen.getByLabelText('Email')
      fireEvent.pointerDown(email, touch)
      viewport.height = 400
      viewport.dispatchEvent(new Event('resize'))
      fireEvent.pointerUp(email, touch)
      expect(inset()).toBe('')
      vi.runAllTimers()
      expect(inset()).toBe('240px')

      fireEvent.pointerDown(email, touch)
      viewport.height = 320
      viewport.dispatchEvent(new Event('resize'))
      fireEvent.pointerUp(email, touch)
      unmount()
      vi.runAllTimers()
      expect(inset()).toBe('')
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps a single native submit in tab order and limits keyboard insets to standalone phones', async () => {
    const { media, viewport } = phoneViewport()
    viewport.height = 420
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
    expect(inset()).toBe('220px')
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
    expect(inset()).toBe('')
    media.matches = true
    media.dispatchEvent(new Event('change'))
    expect(inset()).toBe('220px')
    rerender(form(true))
    expect(inset()).toBe('')
    expect(screen.getByRole('button', { name: 'Confirm booking' })).toBe(confirm)
  })

  it('tracks the keyboard inset and reveals the active field above the keyboard', () => {
    const { viewport } = phoneViewport()
    let frame: FrameRequestCallback = () => {}
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      frame = callback
      return 1
    })
    vi.stubGlobal('cancelAnimationFrame', vi.fn())
    const scrollBy = vi.spyOn(window, 'scrollBy').mockImplementation(() => {})
    const { unmount } = render(
      <div className="public">
        <Form />
      </div>,
    )
    const email = screen.getByLabelText('Email')
    vi.spyOn(email, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 321, 360, 44))
    act(() => email.focus())
    frame(0)
    expect(scrollBy).not.toHaveBeenCalled()
    expect(inset()).toBe('')

    viewport.height = 361
    viewport.dispatchEvent(new Event('resize'))
    frame(0)
    expect(inset()).toBe('279px')
    expect(scrollBy).toHaveBeenCalledExactlyOnceWith({ top: 12, behavior: 'instant' })
    expect(document.activeElement).toBe(email)

    viewport.offsetTop = 42
    viewport.dispatchEvent(new Event('scroll'))
    expect(inset()).toBe('237px')
    expect(scrollBy).toHaveBeenCalledTimes(1)

    viewport.height = 220
    viewport.dispatchEvent(new Event('resize'))
    expect(inset()).toBe('378px')
    frame(0)
    expect(scrollBy).toHaveBeenLastCalledWith({ top: 111, behavior: 'instant' })

    viewport.scale = 2
    viewport.dispatchEvent(new Event('resize'))
    expect(inset()).toBe('')
    viewport.scale = 1
    viewport.dispatchEvent(new Event('resize'))
    expect(inset()).toBe('378px')

    unmount()
    expect(inset()).toBe('')
    viewport.dispatchEvent(new Event('resize'))
    expect(inset()).toBe('')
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
