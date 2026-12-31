import { screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it } from 'vitest'
import { fakeApi, json, ME, profile, renderApp, signedInAs } from '../test/fake-api.tsx'

const TEAM = {
  ...ME,
  organization: { ...ME.organization, personal: false, name: 'Research team' },
}
const line = () => document.querySelector('main .page-context')

function open(path: string, me = TEAM, role = 'admin') {
  fakeApi({
    ...signedInAs(me),
    ...profile(),
    'GET /api/auth/organization/get-active-member': () =>
      json(200, { organizationId: me.organization.id, userId: me.user.id, role }),
    'GET /api/v1/analytics/bookings': () => json(403, { error: 'insufficient_role' }),
    'GET /api/v1/audit-events': () => json(200, { data: [], nextCursor: null }),
    'GET /api/v1/audit-log/settings': () => json(403, { error: 'insufficient_role' }),
  })
  renderApp(path)
}

it.each([
  ['/app/analytics', 'Booking activity'],
  ['/app/audit-log', 'Audit log'],
])('names the team and role under the title of %s', async (path, title) => {
  open(path)
  await screen.findByRole('heading', { level: 1, name: title })
  await waitFor(() => expect(line()?.textContent).toBe('TeamResearch teamYour roleAdmin'))
})

it.each([
  ['/app/analytics', 'Booking activity'],
  ['/app/audit-log', 'Audit log'],
])('shows no team line in a personal space on %s', async (path, title) => {
  open(path, ME, 'owner')
  await screen.findByRole('heading', { level: 1, name: title })
  expect(line()).toBeNull()
})

it('keeps the admin language when the report is read in another one', async () => {
  open('/app/analytics')
  await userEvent.selectOptions(
    await screen.findByRole('combobox', { name: 'Interface language' }),
    'fr',
  )
  await waitFor(() =>
    expect(document.querySelector<HTMLElement>('.analytics-page')?.lang).toBe('fr'),
  )
  expect(line()?.textContent).toContain('Admin')
  expect(line()?.closest('[lang]')?.getAttribute('lang')).toBe('en')
})
