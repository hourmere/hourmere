import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeAll, expect, it } from 'vitest'
import { resolveEventTypeEditor } from '../../test/event-type-editor.ts'
import { fakeApi, json, ME, profile, renderApp, signedInAs } from '../../test/fake-api.tsx'
import { EVENT_TYPE_ID, eventType, schedule } from '../../test/fixtures.ts'

beforeAll(resolveEventTypeEditor)

const me = { ...ME, organization: { ...ME.organization, personal: false, slug: 'design-team' } }
const route = `/api/v1/event-types/${EVENT_TYPE_ID}`
const path = `/app/event-types/${EVENT_TYPE_ID}`

function setup(plan: 'free' | null) {
  const entitlements = {
    plan,
    revision: 5,
    features: {
      'team.roundRobin': false,
      'team.collective': false,
      'booking.waitlist': false,
      'booking.group': false,
      'booking.recurring': false,
      'meetings.googleMeet': false,
      'meetings.zoom': false,
      'meetings.microsoftTeams': false,
    },
    limits: { 'waitlist.livePerEvent': 2 },
  }
  return fakeApi({
    ...signedInAs(me),
    ...profile(),
    'GET /api/v1/me': () =>
      json(200, { ...me, organization: { ...me.organization, entitlements } }),
    'GET /api/v1/instance': () =>
      json(200, {
        recurringBookingsEnabled: true,
        automaticGoogleMeet: true,
        automaticZoom: true,
      }),
    'GET /api/v1/schedules': () => json(200, { data: [schedule()] }),
    'GET /api/v1/event-type-hosts': () =>
      json(200, { data: [{ id: me.user.id, name: me.user.name }], nextAfter: null }),
    [`GET ${route}`]: () =>
      json(200, eventType({ ownerUserId: null, waitlist: { enabled: true } })),
    [`PATCH ${route}`]: () =>
      json(403, { error: 'entitlement_denied', key: 'team.members', message: 'internal details' }),
  })
}

it('explains restricted event settings and leaves an existing waitlist removable', async () => {
  setup('free')
  const user = userEvent.setup()
  renderApp(path)
  const mode = await screen.findByLabelText<HTMLSelectElement>('Scheduling')
  for (const option of mode.options) expect(option.disabled).toBe(option.value !== 'individual')
  await user.click(screen.getByText('More settings', { selector: 'summary' }))
  expect(
    screen.getByText('Booking waitlist', { selector: 'summary' }).closest('details')?.open,
  ).toBe(true)
  const waitlist = screen.getByLabelText<HTMLInputElement>(
    'Let invitees join a waitlist when no times are available',
  )
  expect(waitlist.checked).toBe(true)
  expect(waitlist.disabled).toBe(false)
  await user.click(waitlist)
  expect(waitlist.disabled).toBe(true)
  for (const key of [
    'team.roundRobin',
    'team.collective',
    'booking.waitlist',
    'waitlist.livePerEvent',
    'booking.group',
    'booking.recurring',
    'meetings.googleMeet',
    'meetings.zoom',
    'meetings.microsoftTeams',
  ]) {
    expect(document.querySelector(`[data-entitlement="${key}"]`)?.textContent).toBeTruthy()
  }
})

it('keeps unassigned controls unchanged and preserves the draft on a late denial', async () => {
  const api = setup(null)
  const user = userEvent.setup()
  renderApp(path)
  const mode = await screen.findByLabelText<HTMLSelectElement>('Scheduling')
  for (const option of mode.options) expect(option.disabled).toBe(false)
  expect(document.querySelector('[data-entitlement]')).toBeNull()
  const title = screen.getByLabelText<HTMLInputElement>('Title', { exact: true })
  await user.type(title, ' revised')
  await user.click(screen.getByRole('button', { name: 'Save changes' }))
  await screen.findByText(/Could not save the event type. This team has reached its member limit./)
  expect(screen.queryByText(/internal details/)).toBeNull()
  expect(title.value).toBe('Intro call revised')
  expect(api.to('GET /api/v1/me').length).toBeGreaterThan(1)
})
