import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { PATHS } from '../paths.ts'
import { selectAdminLanguage } from '../test/account-menu.ts'
import {
  emptyTeamLists,
  fakeApi,
  json,
  later,
  ME,
  profile,
  type Routes,
  renderApp,
  signedInAs,
} from '../test/fake-api.tsx'

const READ = 'GET /api/v1/instance/embed'
const WRITE = `PUT /api/v1/organizations/${ME.organization.id}/embed-origins`
const LABEL = 'Allowed website origins'
const initial = {
  publicUrl: 'https://schedule.example.test',
  embedAllowedOrigins: ['https://one.example.test'],
  embedMaxOrigins: 2,
}

function settings(routes: Routes = {}, path: string = PATHS.settings) {
  const calls = fakeApi({
    ...signedInAs(ME),
    ...profile(),
    [READ]: () => json(200, initial),
    [WRITE]: ({ body }) => json(200, body),
    ...routes,
  })
  renderApp(path)
  return calls
}

describe('organization embed settings', () => {
  it('explains restricted embeds and integrations without exposing a plan on a personal space with no assignment', async () => {
    let plan: string | null = 'free'
    settings({
      'GET /api/v1/me': () =>
        json(200, {
          ...ME,
          organization: {
            ...ME.organization,
            entitlements: {
              plan,
              revision: 1,
              features: { 'embed.widget': false, slack: false, webhooks: false },
              limits: { 'embed.maxOrigins': 0 },
            },
          },
        }),
      [READ]: () => json(200, { ...initial, embedMaxOrigins: 0, embedAllowedOrigins: [] }),
    })
    await screen.findByLabelText(LABEL)
    for (const key of ['embed.widget', 'webhooks', 'slack']) {
      await waitFor(() =>
        expect(document.querySelector(`[data-entitlement="${key}"]`)?.textContent).toContain(
          'Unavailable in this space',
        ),
      )
    }
    plan = null
    fireEvent.focus(window)
    await waitFor(() => expect(document.querySelector('[data-entitlement]')).toBeNull())
  })

  it('refreshes the actual website limit on a denial and keeps the rejected draft', async () => {
    let revision = 1
    const calls = settings({
      'GET /api/v1/me': () =>
        json(200, {
          ...ME,
          organization: {
            ...ME.organization,
            entitlements: {
              plan: 'pro',
              revision,
              features: { 'embed.widget': true },
              limits: { 'embed.maxOrigins': revision === 1 ? 5 : 1 },
            },
          },
        }),
      [READ]: () => json(200, { ...initial, embedMaxOrigins: revision === 1 ? 2 : 1 }),
      [WRITE]: () => {
        revision++
        return json(403, { error: 'entitlement_denied', key: 'embed.maxOrigins' })
      },
    })
    const input = await screen.findByLabelText<HTMLTextAreaElement>(LABEL)
    expect(screen.queryByText(/limit for this space.*5/)).toBeNull()
    const draft = 'https://one.example.test\nhttps://two.example.test'
    fireEvent.change(input, { target: { value: draft } })
    fireEvent.click(screen.getByRole('button', { name: 'Save origins' }))
    expect(await screen.findByText('The instance limit for this space is 1.')).toBeTruthy()
    expect(screen.getByLabelText<HTMLTextAreaElement>(LABEL).value).toBe(draft)
    expect(calls.to(WRITE)).toHaveLength(1)
    expect(calls.to(READ)).toHaveLength(2)
  })

  it('replaces and clears the whole list by keyboard with the opening organization', async () => {
    const user = userEvent.setup()
    const calls = settings()
    const input = await screen.findByLabelText<HTMLTextAreaElement>(LABEL)
    expect(input.value).toBe(initial.embedAllowedOrigins[0])
    const help = document.getElementById(input.getAttribute('aria-describedby') ?? '')
    expect(help?.textContent).toContain('The instance limit for this space is 2.')
    await user.clear(input)
    await user.type(input, 'https://TWO.example.test/{Enter}http://localhost:4567')
    await user.tab()
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Save origins' }))
    await user.keyboard('{Enter}')
    await screen.findByText('Origins saved.')
    expect(input.value).toBe('https://two.example.test\nhttp://localhost:4567')
    expect(calls.to(WRITE)[0]?.body).toEqual({
      origins: ['https://two.example.test', 'http://localhost:4567'],
    })
    for (const route of [READ, WRITE]) {
      expect(calls.to(route)[0]?.headers.get('X-Expected-Organization-Id')).toBe(ME.organization.id)
    }
    await selectAdminLanguage(user, 'zh-CN')
    await user.clear(screen.getByLabelText('允许的网站来源'))
    await user.click(screen.getByRole('button', { name: '保存来源' }))
    await screen.findByText('来源已保存。')
    expect(calls.to(WRITE)[1]?.body).toEqual({ origins: [] })
  })

  it('rejects malformed or oversized lists locally and preserves the draft on server refusal', async () => {
    const calls = settings({
      [WRITE]: () => json(400, { error: 'embed_origin_not_allowed' }),
    })
    const field = await screen.findByLabelText<HTMLTextAreaElement>(LABEL)
    const panel = within(screen.getByRole('region', { name: 'Booking embeds' }))
    const save = panel.getByRole('button', { name: 'Save origins' })
    for (const value of [
      'https://*.example.test',
      'https://example.test/path',
      'http://example.test',
    ]) {
      fireEvent.change(field, { target: { value } })
      await userEvent.click(save)
      expect(panel.getByRole('alert').textContent).toContain('exact HTTPS origins')
      expect(document.activeElement).toBe(panel.getByRole('alert'))
    }
    fireEvent.change(field, {
      target: { value: 'https://one.test\nhttps://two.test\nhttps://three.test' },
    })
    await userEvent.click(save)
    expect(panel.getByRole('alert').textContent).toContain('exceeds the limit')
    expect(calls.to(WRITE)).toHaveLength(0)
    fireEvent.change(field, { target: { value: 'https://foreign.test' } })
    await userEvent.click(save)
    expect((await panel.findByRole('alert')).textContent).toContain('Check with the operator.')
    expect(field.value).toBe('https://foreign.test')
    expect(panel.queryByText('Origins saved.')).toBeNull()
  })

  it('locks a stale form after the active organization changes', async () => {
    const calls = settings({ [WRITE]: () => json(409, { error: 'organization_context_changed' }) })
    const field = await screen.findByLabelText(LABEL)
    await userEvent.clear(field)
    const save = screen.getByRole('button', { name: 'Save origins' })
    await userEvent.click(save)
    await screen.findByText('Your team context changed. Reload before making changes.')
    expect(field.closest('fieldset')?.disabled).toBe(true)
    await userEvent.click(save)
    expect(calls.to(WRITE)).toHaveLength(1)
  })

  it('does not interpret a failed read as an empty editable list or edit instance settings', async () => {
    const pending = later()
    let attempt = 0
    const calls = settings({
      [READ]: () =>
        ++attempt === 1
          ? pending.response
          : json(200, { embedAllowedOrigins: ['https://operator.example.test'] }),
    })
    await waitFor(() => expect(calls.to(READ)).toHaveLength(1))
    expect(screen.queryByLabelText(LABEL)).toBeNull()
    await pending.answer(json(403, { error: 'embed_configuration_access_denied' }))
    const panel = screen.getByRole('region', { name: 'Booking embeds' })
    expect(panel.textContent).toContain('Could not load embedding settings.')
    expect(screen.queryByLabelText(LABEL)).toBeNull()
    await userEvent.click(within(panel).getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(panel.isConnected).toBe(false))
    expect(screen.queryByLabelText(LABEL)).toBeNull()
  })

  it.each(['admin', 'member'])('only loads the team list for a manager (%s)', async (role) => {
    const me = {
      ...ME,
      organization: {
        ...ME.organization,
        personal: false,
        id: '00000000-0000-7000-8000-000000000012',
      },
    }
    const calls = settings(
      {
        ...signedInAs(me),
        ...emptyTeamLists,
        'GET /api/auth/organization/get-active-member': () =>
          json(200, { organizationId: me.organization.id, userId: me.user.id, role }),
      },
      PATHS.teamSettings,
    )
    if (role === 'admin') {
      await screen.findByLabelText(LABEL)
      expect(calls.to(READ)[0]?.headers.get('X-Expected-Organization-Id')).toBe(me.organization.id)
    } else {
      await screen.findByText(
        'Only the personal owner or team owners and admins can manage branding.',
      )
      expect(calls.to(READ)).toHaveLength(0)
      expect(screen.queryByLabelText(LABEL)).toBeNull()
    }
  })
})
