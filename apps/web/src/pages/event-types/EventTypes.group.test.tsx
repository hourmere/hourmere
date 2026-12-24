import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeAll, describe, expect, it } from 'vitest'
import { RequestError } from '../../api/errors.ts'
import { chooseLanguage } from '../../i18n/store.ts'
import { msg } from '../../i18n/translate.ts'
import { resolveEventTypeEditor } from '../../test/event-type-editor.ts'
import { fakeApi, json, ME, profile, renderApp, signedInAs } from '../../test/fake-api.tsx'
import { EVENT_TYPE_ID, eventType, schedule } from '../../test/fixtures.ts'
import {
  draftFromEventType,
  emptyDraft,
  serverErrors,
  toInput,
  toPatchInput,
  validateDraft,
} from './event-type-form.ts'

beforeAll(resolveEventTypeEditor)

describe('group event editor', () => {
  it.each(['en', 'zh-CN'] as const)('creates a group event in %s', async (language) => {
    chooseLanguage(language)
    let body: Record<string, unknown> | undefined
    fakeApi({
      ...signedInAs(ME),
      ...profile(),
      'GET /api/v1/schedules': () => json(200, { data: [schedule()] }),
      [`GET /api/v1/event-types/${EVENT_TYPE_ID}`]: () =>
        json(200, eventType({ bookingMode: 'group', groupCapacity: 8 })),
      'GET /api/v1/event-types': () => json(200, { data: [] }),
      'POST /api/v1/event-types': (call) => {
        body = call.body as Record<string, unknown>
        return json(201, eventType({ bookingMode: 'group', groupCapacity: 8 }))
      },
    })
    renderApp('/app/event-types/new')
    const user = userEvent.setup()
    await user.type(await screen.findByLabelText(language === 'en' ? 'Title' : '标题'), 'Workshop')
    await user.click(
      screen.getByText(language === 'en' ? 'More settings' : '更多设置', { selector: 'summary' }),
    )
    await user.click(screen.getByText(language === 'en' ? 'Group events' : '群组活动'))
    await user.selectOptions(
      screen.getByLabelText(language === 'en' ? 'Booking mode' : '预约模式'),
      'group',
    )
    const capacity = screen.getByLabelText(language === 'en' ? 'Seats per session' : '每场席位数')
    await user.clear(capacity)
    await user.type(capacity, '8')
    await user.click(
      screen.getByRole('button', {
        name: language === 'en' ? 'Create event type' : '创建活动类型',
      }),
    )
    await waitFor(() => expect(body).toMatchObject({ bookingMode: 'group', groupCapacity: 8 }))
  })
  it('round trips stored settings and omits untouched settings from metadata updates', () => {
    const draft = draftFromEventType(eventType({ bookingMode: 'group', groupCapacity: 17 }))
    expect(toInput(draft)).toMatchObject({ bookingMode: 'group', groupCapacity: 17 })
    expect(toPatchInput({ ...draft, title: 'Changed' }, draft)).not.toHaveProperty('bookingMode')
    expect(toPatchInput({ ...draft, title: 'Changed' }, draft)).not.toHaveProperty('groupCapacity')
    expect(toPatchInput({ ...draft, bookingMode: 'individual' }, draft)).toMatchObject({
      bookingMode: 'individual',
      groupCapacity: null,
    })
  })
  it('validates constraints without silently discarding incompatible settings', () => {
    const draft = {
      ...emptyDraft(),
      title: 'Workshop',
      slug: 'workshop',
      bookingMode: 'group' as const,
    }
    expect(validateDraft(draft)).toEqual({})
    expect(validateDraft({ ...draft, groupCapacity: '101' })).toHaveProperty('groupCapacity')
    expect(validateDraft({ ...draft, allowGuests: true })).toHaveProperty('bookingMode')
    expect(validateDraft({ ...draft, waitlistEnabled: true })).not.toHaveProperty('bookingMode')
    expect(validateDraft({ ...draft, schedulingType: 'collective' })).toHaveProperty('bookingMode')
    expect(validateDraft({ ...draft, schedulingType: 'round_robin' })).toHaveProperty('bookingMode')
    expect(
      validateDraft({ ...draft, locationKind: 'phone', phoneAskInvitee: true }),
    ).toHaveProperty('bookingMode')
    const choices = {
      ...draft,
      locationOptions: [
        { id: 'room', kind: 'in_person' as const, address: 'Room', isDefault: true as const },
        { id: 'phone', kind: 'phone' as const, askInvitee: true as const },
      ],
    }
    expect(validateDraft(choices)).not.toHaveProperty('bookingMode')
    // Seats always use the shared default, so new extra choices are refused up front.
    expect(validateDraft(choices)).toHaveProperty('location-kind')
    expect(validateDraft(choices, { ...choices, bookingMode: 'individual' })).toHaveProperty(
      'location-kind',
    )
    expect(validateDraft({ ...choices, title: 'Renamed' }, choices)).toEqual({})
    expect(
      validateDraft({ ...choices, locationOptions: choices.locationOptions.slice(0, 1) }),
    ).toEqual({})
    expect(
      serverErrors(new RequestError(409, 'group_mode_has_bookings', ''), draft).fields,
    ).toHaveProperty('bookingMode')
    // The hint names neither range, so each refusal does.
    expect(validateDraft({ ...draft, groupCapacity: '101' }).groupCapacity).toEqual(
      msg('Enter a number from {0} to {1}.', { '0': '2', '1': '100' }),
    )
  })

  it('says the booking mode is locked only after a switch was refused', async () => {
    const user = userEvent.setup()
    const locked = 'Booking mode cannot change while upcoming confirmed bookings exist.'
    fakeApi({
      ...signedInAs(ME),
      ...profile(),
      'GET /api/v1/schedules': () => json(200, { data: [schedule()] }),
      [`GET /api/v1/event-types/${EVENT_TYPE_ID}`]: () => json(200, eventType()),
      [`PATCH /api/v1/event-types/${EVENT_TYPE_ID}`]: () =>
        json(409, { error: 'group_mode_has_bookings' }),
    })
    renderApp(`/app/event-types/${EVENT_TYPE_ID}`)
    const mode = await screen.findByLabelText('Booking mode')
    const hint = 'Several people book the same session with one host. They can’t bring guests.'
    expect(screen.queryByText(hint)).toBeNull()
    expect(screen.queryByText(locked)).toBeNull()
    await user.selectOptions(mode, 'group')
    expect(screen.getByText(hint)).toBeDefined()
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() =>
      expect(document.getElementById('bookingMode-error')?.textContent).toContain(locked),
    )
  })
})
