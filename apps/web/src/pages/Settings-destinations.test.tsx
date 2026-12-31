import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { PATHS } from '../paths.ts'
import {
  emptyTeamLists,
  fakeApi,
  instance,
  json,
  later,
  ME,
  profile,
  renderApp,
  signedInAs,
  signedOut,
} from '../test/fake-api.tsx'

const team = { ...ME, organization: { ...ME.organization, personal: false, name: 'Example team' } }
const tokens = `GET /api/v1/organizations/${team.organization.id}/provisioning-tokens`
const mappings = 'GET /api/v1/scim/team-mappings'
const member = 'GET /api/auth/organization/get-active-member'
const members = 'GET /api/auth/organization/list-members'
const invites = 'GET /api/v1/team/invitations'
const capabilities = { ssoOidcEnabled: true, ssoSamlEnabled: false, scimResourcesEnabled: true }
const routes = {
  ...signedInAs({
    ...team,
    sso: { requireSso: false, providers: [], links: [], proofs: [], attempts: [] },
  }),
  ...profile(),
  ...emptyTeamLists,
  'GET /api/v1/instance': () => json(200, capabilities),
  [mappings]: () => json(200, { connectionId: null, linkGeneration: null, mappings: [] }),
}

describe('settings destinations', () => {
  it.each(['owner', 'admin', 'member'])(
    'separates the three pages for a verified %s',
    async (role) => {
      const user = userEvent.setup()
      const api = fakeApi({
        ...routes,
        [member]: () =>
          json(200, { userId: team.user.id, organizationId: team.organization.id, role }),
      })
      renderApp(PATHS.settings)
      await screen.findByRole('heading', { name: 'Personal settings', level: 1 })
      const nav = within(screen.getByRole('navigation', { name: 'Main' }))
      expect(screen.getByRole('link', { name: 'Create team' })).toBeDefined()
      expect(screen.queryByRole('heading', { name: 'Integrations' })).toBeNull()
      expect(api.to(members)).toHaveLength(0)
      expect(api.to(tokens)).toHaveLength(0)
      await user.click(await nav.findByRole('link', { name: 'Team members' }))
      await screen.findByText('No team members found.')
      expect(screen.getByTestId('location').textContent).toBe(PATHS.teamMembers)
      expect(screen.queryByRole('region', { name: 'Profile' })).toBeNull()
      if (role !== 'member') {
        await user.click(await screen.findByRole('button', { name: 'Invite member' }))
        await screen.findByRole('region', { name: 'Invite member' })
      } else expect(screen.queryByRole('button', { name: 'Invite member' })).toBeNull()
      expect(api.to(invites)).toHaveLength(role === 'member' ? 0 : 1)
      expect(api.to(tokens)).toHaveLength(0)
      await user.click(nav.getByRole('link', { name: 'Team settings' }))
      await screen.findByRole('heading', { name: 'Integrations' })
      await screen.findByText(role === 'owner' ? 'Owner' : role === 'admin' ? 'Admin' : 'Member', {
        selector: 'dd',
      })
      expect(screen.getByTestId('location').textContent).toBe(PATHS.teamSettings)
      expect(screen.queryByRole('region', { name: 'Team members' })).toBeNull()
      expect(api.to(members)).toHaveLength(1)
      if (role === 'member') {
        expect(api.to(tokens)).toHaveLength(0)
        expect(api.to(mappings)).toHaveLength(0)
        expect(screen.queryByRole('region', { name: 'Team details' })).toBeNull()
      }
    },
  )
  it('never offers members without a confirmed membership', async () => {
    const response = later()
    fakeApi({ ...routes, [member]: () => response.response.then((r) => r.clone()) })
    renderApp(PATHS.settings)
    await screen.findByText('Loading your team role…')
    expect(screen.queryByRole('link', { name: 'Team members' })).toBeNull()
    await response.answer(json(403, { code: 'MEMBER_NOT_FOUND' }))
    await screen.findByText('Could not load your team role.')
    expect(screen.queryByRole('link', { name: 'Team members' })).toBeNull()
  })
  it.each([PATHS.teamMembers, PATHS.teamSettings])(
    'falls back from %s in personal space without touching team data',
    async (path) => {
      const api = fakeApi({ ...signedInAs(ME), ...profile() })
      renderApp(path)
      await screen.findByRole('heading', { name: 'Personal settings' })
      expect(screen.getByTestId('location').textContent).toBe(PATHS.settings)
      expect(screen.queryByRole('link', { name: /Team members|Team settings/ })).toBeNull()
      expect(screen.getByRole('heading', { name: 'Integrations' })).toBeDefined()
      for (const key of [member, members, invites, mappings, tokens])
        expect(api.to(key)).toHaveLength(0)
    },
  )
  it('focuses a legacy renewal link when permissions arrive after membership', async () => {
    const pending = later()
    fakeApi({
      ...routes,
      'GET /api/v1/instance': () => json(200, { customRoleRenewalAvailable: true }),
      [`GET /api/v1/teams/${team.organization.id}/permissions`]: () => pending.response,
    })
    renderApp(`${PATHS.settings}#team-access-renewal-heading`)
    await screen.findByText('No team members found.')
    await pending.answer(
      json(200, {
        decisions: [],
        membershipGeneration: 7,
        permissionIds: [],
        policyVersion: { masterEpoch: 4, teamEpoch: 6 },
        renewalRequired: true,
        fixedRole: 'owner',
      }),
    )
    const heading = await screen.findByRole('heading', { name: 'Renew team access' })
    await waitFor(() => expect(document.activeElement).toBe(heading))
  })
  it('preserves the query and focuses pending invitations after legacy navigation', async () => {
    fakeApi(routes)
    renderApp(`${PATHS.settings}?view=all#pending-invitations-heading`)
    const heading = await screen.findByRole('heading', { name: 'Pending invitations' })
    await waitFor(() => expect(document.activeElement).toBe(heading))
    expect(screen.getByTestId('location').textContent).toBe(`${PATHS.teamMembers}?view=all`)
  })
  it.each([
    ['#team-members', '#team-members'],
    ['#sso-link=private', ''],
    ['#unknown', ''],
  ])('forwards only recognized section names through sign-in (%s)', async (hash, kept) => {
    fakeApi({ ...signedOut, ...instance() })
    renderApp(PATHS.settings + hash)
    await screen.findByRole('heading', { name: 'Sign in to Hourmere' })
    expect(screen.getByTestId('location').textContent).toBe(
      `/sign-in?next=${encodeURIComponent(PATHS.settings + kept)}`,
    )
  })
})

describe('enterprise disclosure', () => {
  it('recognizes the omitted disabled SCIM resource flag on an empty install', async () => {
    fakeApi({
      ...routes,
      ...signedInAs(team),
      'GET /api/v1/instance': () => json(200, { ssoOidcEnabled: false, ssoSamlEnabled: false }),
    })
    renderApp(PATHS.teamSettings)
    const state = await screen.findByText('Not configured')
    expect(state.closest('details')?.open).toBe(false)
  })
  it('keeps confirmed empty setup collapsed until the summary is activated', async () => {
    const user = userEvent.setup()
    fakeApi(routes)
    renderApp(PATHS.teamSettings)
    const summary = await screen.findByText('Enterprise sign-in and provisioning')
    await screen.findByText('Not configured')
    expect(summary.closest('details')?.open).toBe(false)
    summary.focus()
    expect(document.activeElement).toBe(summary)
    await user.click(summary)
    expect(summary.closest('details')?.open).toBe(true)
    expect(screen.getByRole('link', { name: 'Identity providers' }).getAttribute('href')).toBe(
      PATHS.sso,
    )
  })
  it.each(['sso', 'tokens', 'mapping', 'legacy link', 'direct link'])(
    'opens for %s',
    async (source) => {
      fakeApi({
        ...routes,
        ...(source === 'sso' && {
          'GET /api/v1/me': () =>
            json(200, {
              ...team,
              sso: { requireSso: true, providers: [], links: [], proofs: [], attempts: [] },
            }),
        }),
        ...(source === 'tokens' && {
          [tokens]: () =>
            json(200, {
              tokens: [{ id: '1', name: 'Existing', revokedAt: null }],
              nextCursor: null,
            }),
        }),
        ...(source === 'mapping' && {
          [mappings]: () =>
            json(200, { connectionId: 'existing', linkGeneration: 1, mappings: [] }),
        }),
      })
      renderApp(
        source === 'legacy link'
          ? `${PATHS.settings}#scim-heading`
          : source === 'direct link'
            ? `${PATHS.teamSettings}#enterprise-settings`
            : PATHS.teamSettings,
      )
      const summary = await screen.findByText('Enterprise sign-in and provisioning')
      await waitFor(() => expect(summary.closest('details')?.open).toBe(true))
      expect(screen.getByTestId('location').textContent).toBe(PATHS.teamSettings)
      if (source.endsWith('link')) await screen.findByText('Not configured')
      else await screen.findByText('Configured')
    },
  )
  it('reports neither loading nor denied provisioning access as missing setup', async () => {
    const pending = later()
    fakeApi({ ...routes, [tokens]: () => pending.response })
    renderApp(PATHS.teamSettings)
    await screen.findByText('Loading provisioning tokens…')
    expect(screen.getByText('Review configuration')).toBeDefined()
    await pending.answer(json(403, { error: 'forbidden' }))
    await screen.findByText('Could not load provisioning tokens.')
    expect(screen.queryByText('Not configured')).toBeNull()
  })
})
