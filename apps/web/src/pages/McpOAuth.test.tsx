import { act, fireEvent, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { goTo } from '../browser.ts'
import { fakeApi, json, later, ME, renderApp, signedIn } from '../test/fake-api.tsx'

vi.mock('../browser.ts', () => ({ goTo: vi.fn() }))
const query = 'client_id=https%3A%2F%2Fconnector.test%2Fclient.json&sig=signed'
const info = {
  clientName: 'Synthetic AI app',
  clientId: 'https://connector.test/client.json',
  redirectUri: 'https://connector.test/callback',
  scopes: ['mcp:tools', 'offline_access'],
  organizations: [
    ME.organization,
    { id: '00000000-0000-7000-8000-000000000003', name: 'Team Alpha', slug: 'alpha' },
  ],
  selectedOrganization: null,
}

describe('MCP connection approval', () => {
  beforeEach(() => vi.mocked(goTo).mockClear())
  it('shows the signed request, requires an explicit organization, and submits only that organization', async () => {
    const user = userEvent.setup(),
      api = fakeApi({
        ...signedIn,
        'POST /api/v1/mcp-oauth/request': () => json(200, info),
        'POST /api/v1/mcp-oauth/select': () =>
          json(200, { redirectUrl: 'http://localhost/oauth/consent?sig=continued#intent=chosen' }),
      })
    renderApp(`/oauth/authorize?${query}`)
    await screen.findByText('Synthetic AI app')
    const header = screen.getByRole('combobox', { name: 'Interface language' }).closest('header')
    expect(header?.classList.contains('card-header')).toBe(true)
    expect(header?.querySelector('.logo')?.textContent).toBe('Hourmere')
    expect(header?.parentElement?.classList.contains('card')).toBe(true)
    expect(screen.getByText(/attendee information and answers/)).toBeDefined()
    expect(
      screen.getByText(/after you sign out, for up to 30 days from its original approval/),
    ).toBeDefined()
    expect(screen.getByText(/Refreshing does not extend that time/)).toBeDefined()
    expect(screen.getByText(/Leaving the organization or revoking access/)).toBeDefined()
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Continue' }).disabled).toBe(true)
    await user.selectOptions(
      screen.getByLabelText('Organization to connect'),
      info.organizations[1]?.id as string,
    )
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    expect(api.to('POST /api/v1/mcp-oauth/select')[0]?.body).toEqual({
      oauthQuery: query,
      organizationId: info.organizations[1]?.id,
    })
    expect(goTo).toHaveBeenCalledWith('http://localhost/oauth/consent?sig=continued#intent=chosen')
  })
  it.each([true, false])(
    'pins consent to the selected organization and submits accept=%s',
    async (accept) => {
      const user = userEvent.setup(),
        api = fakeApi({
          ...signedIn,
          'POST /api/v1/mcp-oauth/request': () =>
            json(200, { ...info, selectedOrganization: info.organizations[1] }),
          'POST /api/v1/mcp-oauth/consent': () =>
            json(200, { redirectUrl: 'https://connector.test/callback?code=synthetic' }),
        })
      renderApp(`/oauth/consent?${query}#intent=00000000-0000-7000-8000-000000000004`)
      await screen.findByText('Team Alpha')
      expect(screen.queryByRole('combobox', { name: 'Organization to connect' })).toBeNull()
      expect(api.to('POST /api/v1/mcp-oauth/request')[0]?.body).toEqual({
        oauthQuery: query,
        intentId: '00000000-0000-7000-8000-000000000004',
      })
      await user.click(screen.getByRole('button', { name: accept ? 'Allow access' : 'Deny' }))
      expect(api.to('POST /api/v1/mcp-oauth/consent')[0]?.body).toEqual({
        oauthQuery: query,
        intentId: '00000000-0000-7000-8000-000000000004',
        accept,
      })
      expect(goTo).toHaveBeenCalledWith('https://connector.test/callback?code=synthetic')
    },
  )
  it('reviews selected team actions before explicitly approving a new grant', async () => {
    const user = userEvent.setup()
    const intentId = '00000000-0000-7000-8000-000000000004'
    const authorizationId = '00000000-0000-7000-8000-000000000005'
    const requests = fakeApi({
      ...signedIn,
      'POST /api/v1/mcp-oauth/request': () =>
        json(200, {
          ...info,
          selectedOrganization: {
            ...info.organizations[1],
            teamAuthorizationReviewRequired: true,
            teamCredentialAuthorizationId: authorizationId,
            teamPermissionIds: ['branding.read'],
            teamFixedRole: 'member',
          },
        }),
      'POST /api/v1/mcp-oauth/consent': () =>
        json(200, { redirectUrl: 'https://connector.test/callback?code=synthetic' }),
    })
    renderApp(`/oauth/consent?${query}#intent=${intentId}`)
    await screen.findByRole('heading', { name: 'Review team access for this connection' })
    expect(screen.getByText('View team branding')).toBeDefined()
    expect(requests.to('POST /api/v1/mcp-oauth/consent')).toHaveLength(0)
    await user.click(screen.getByRole('button', { name: 'Allow access' }))
    const approved = requests.to('POST /api/v1/mcp-oauth/consent')[0]
    expect(approved?.body).toEqual({
      oauthQuery: query,
      intentId,
      accept: true,
      reviewedTeamAuthorization: true,
    })
    expect(approved?.headers.get('X-Hourmere-Reviewed-Team-Authorization')).toBe(authorizationId)
  })

  it('blocks consent from a stale team authorization and keeps denial available', async () => {
    const user = userEvent.setup()
    const intentId = '00000000-0000-7000-8000-000000000004'
    const requests = fakeApi({
      ...signedIn,
      'POST /api/v1/mcp-oauth/request': () =>
        json(200, {
          ...info,
          selectedOrganization: {
            ...info.organizations[1],
            teamAuthorizationRenewalRequired: true,
            teamAuthorizationReviewRequired: true,
            teamPermissionIds: ['branding.read'],
          },
        }),
      'POST /api/v1/mcp-oauth/consent': () =>
        json(200, { redirectUrl: 'https://connector.test/callback?error=access_denied' }),
    })
    renderApp(`/oauth/consent?${query}#intent=${intentId}`)
    await screen.findByText(
      'Renew your browser’s team access in Team members before issuing a new credential.',
    )
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Allow access' }).disabled).toBe(
      true,
    )
    expect(requests.to('POST /api/v1/mcp-oauth/consent')).toHaveLength(0)
    await user.click(screen.getByRole('button', { name: 'Deny' }))
    const denied = requests.to('POST /api/v1/mcp-oauth/consent')[0]
    expect(denied?.body).toEqual({ oauthQuery: query, intentId, accept: false })
    expect(denied?.headers.has('X-Hourmere-Reviewed-Team-Authorization')).toBe(false)
  })

  it('keeps explicit organization approval and grant wording intact across language changes', async () => {
    const user = userEvent.setup()
    const api = fakeApi({
      ...signedIn,
      'POST /api/v1/mcp-oauth/request': () => json(200, info),
      'POST /api/v1/mcp-oauth/select': () =>
        json(200, { redirectUrl: 'http://localhost/oauth/consent?sig=continued#intent=chosen' }),
    })
    renderApp(`/oauth/authorize?${query}`)
    await screen.findByText('Synthetic AI app')
    const organization = screen.getByLabelText<HTMLSelectElement>('Organization to connect')
    await user.selectOptions(organization, info.organizations[1]?.id as string)
    await user.selectOptions(screen.getByLabelText('Interface language'), 'zh-CN')
    expect(screen.getByLabelText('要连接的组织')).toBe(organization)
    expect(organization.value).toBe(info.organizations[1]?.id)
    expect(screen.getByText(/包括参会人信息和回答。它无法管理你的账号或 API 密钥/)).toBeDefined()
    expect(screen.getByText(/退出登录后继续连接，最长为首次批准起的 30 天/)).toBeDefined()
    expect(screen.getByText(/刷新令牌不会延长此期限/)).toBeDefined()
    expect(
      screen.getByText(
        (_, node) =>
          node?.tagName === 'P' &&
          /离开组织或在“已连接的应用”中撤销访问会立即终止连接/.test(node.textContent ?? ''),
      ),
    ).toBeDefined()
    expect(screen.getByText(/应用名称和返回地址均由该应用提供/)).toBeDefined()
    expect(screen.getByText('客户端：').textContent).toBe(`客户端：${info.clientId}`)
    expect(screen.getByText('返回地址：').textContent).toBe(`返回地址：${info.redirectUri}`)
    expect(api.to('POST /api/v1/mcp-oauth/request')).toHaveLength(1)
    expect(api.to('POST /api/v1/mcp-oauth/select')).toHaveLength(0)
    await user.click(screen.getByRole('button', { name: '继续' }))
    expect(api.to('POST /api/v1/mcp-oauth/select')[0]?.body).toEqual({
      oauthQuery: query,
      organizationId: info.organizations[1]?.id,
    })
    expect(goTo).toHaveBeenCalledWith('http://localhost/oauth/consent?sig=continued#intent=chosen')
  })

  it('changes already visible consent errors without dropping its captured intent or approving again', async () => {
    const user = userEvent.setup()
    const api = fakeApi({
      ...signedIn,
      'POST /api/v1/mcp-oauth/request': () =>
        json(200, { ...info, selectedOrganization: info.organizations[1] }),
      'POST /api/v1/mcp-oauth/consent': () =>
        json(403, { error: 'forbidden', message: 'Untranslated service prose' }),
    })
    renderApp(`/oauth/consent?${query}#intent=00000000-0000-7000-8000-000000000004`)
    await screen.findByText('Team Alpha')
    await user.click(screen.getByRole('button', { name: 'Allow access' }))
    expect(await screen.findByRole('alert')).toHaveProperty(
      'textContent',
      "You don't have permission to do that.",
    )
    await user.selectOptions(screen.getByLabelText('Interface language'), 'zh-CN')
    expect(screen.getByRole('alert').textContent).toBe('你没有执行此操作的权限。')
    expect(screen.getByRole('button', { name: '允许访问' })).toBeDefined()
    expect(screen.getByRole('button', { name: '拒绝' })).toBeDefined()
    expect(api.to('POST /api/v1/mcp-oauth/request')).toHaveLength(1)
    expect(api.to('POST /api/v1/mcp-oauth/consent')).toHaveLength(1)
    expect(api.to('POST /api/v1/mcp-oauth/consent')[0]?.body).toEqual({
      oauthQuery: query,
      intentId: '00000000-0000-7000-8000-000000000004',
      accept: true,
    })
    expect(goTo).not.toHaveBeenCalled()
  })

  it('requires restarting a consent page without its session-bound intent', async () => {
    const api = fakeApi(signedIn)
    renderApp(`/oauth/consent?${query}`)
    expect(await screen.findByText(/attempt was interrupted/)).toBeDefined()
    expect(api.to('POST /api/v1/mcp-oauth/request')).toHaveLength(0)
    expect(screen.queryByRole('button', { name: 'Allow access' })).toBeNull()
  })
  it.each(['request', 'select', 'consent'] as const)(
    'localizes malformed OAuth %s errors and presents them as alerts',
    async (endpoint) => {
      const user = userEvent.setup()
      const malformed = () =>
        json(400, {
          error: 'invalid_request',
          message: 'oauthQuery: Too small: expected string to have >=1 characters',
        })
      fakeApi({
        ...signedIn,
        'POST /api/v1/mcp-oauth/request':
          endpoint === 'request'
            ? malformed
            : () => json(200, { ...info, selectedOrganization: info.organizations[1] }),
        [`POST /api/v1/mcp-oauth/${endpoint}`]: malformed,
      })
      renderApp(
        endpoint === 'consent'
          ? `/oauth/consent?${query}#intent=00000000-0000-7000-8000-000000000004`
          : `/oauth/authorize?${query}`,
      )
      if (endpoint !== 'request') {
        await screen.findByText('Synthetic AI app')
        if (endpoint === 'select')
          await user.selectOptions(
            screen.getByLabelText('Organization to connect'),
            info.organizations[1]?.id as string,
          )
        await user.click(
          screen.getByRole('button', {
            name: endpoint === 'consent' ? 'Allow access' : 'Continue',
          }),
        )
      }
      const alert = await screen.findByRole('alert')
      expect(alert.textContent).toBe(
        'This connection request is invalid or expired. Restart it from your AI app.',
      )
      expect(alert.classList.contains('alert-error')).toBe(true)
      await user.selectOptions(
        screen.getByRole('combobox', { name: 'Interface language' }),
        'zh-CN',
      )
      expect(screen.getByRole('alert').textContent).toBe(
        '此连接请求无效或已过期。请从 AI 应用重新开始。',
      )
      expect(screen.getByRole('main').textContent).not.toContain('oauthQuery:')
    },
  )
  it('does not navigate when a slow authorization response arrives after leaving the page', async () => {
    const user = userEvent.setup(),
      pending = later()
    fakeApi({
      ...signedIn,
      'POST /api/v1/mcp-oauth/request': () => json(200, info),
      'POST /api/v1/mcp-oauth/select': () => pending.response,
    })
    const rendered = renderApp(`/oauth/authorize?${query}`)
    await screen.findByText('Synthetic AI app')
    await user.selectOptions(screen.getByLabelText('Organization to connect'), ME.organization.id)
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    rendered.unmount()
    await act(async () => pending.answer(json(200, { redirectUrl: 'https://connector.test/late' })))
    expect(goTo).not.toHaveBeenCalled()
  })
  it('says plainly that apps cannot connect while MCP OAuth is off, with a setup link', async () => {
    fakeApi({
      ...signedIn,
      'GET /api/v1/mcp-oauth/connections': () => json(409, { error: 'mcp_oauth_disabled' }),
    })
    renderApp('/app/connected-apps')
    const notice = await screen.findByText(/You can’t connect AI apps here right now\./)
    expect(within(notice).getByRole('link').getAttribute('href')).toBe(
      'https://hourmere.com/docs/mcp#oauth-21-connectors',
    )
    expect(screen.queryByText(/instance|administrator/i)).toBeNull()
    expect(screen.queryByText('No connected apps.')).toBeNull()
  })

  it('keeps other connection failures as errors that can be retried', async () => {
    fakeApi({
      ...signedIn,
      'GET /api/v1/mcp-oauth/connections': () => json(503, { error: 'unavailable' }),
    })
    renderApp('/app/connected-apps')
    expect(await screen.findByRole('button', { name: 'Try again' })).toBeDefined()
    expect(screen.queryByText(/You can’t connect AI apps/)).toBeNull()
  })

  it('lets the owner revoke an app, and explains disabled instances', async () => {
    let revoked = false
    const api = fakeApi({
      ...signedIn,
      'GET /api/v1/mcp-oauth/connections': () =>
        json(200, {
          data: revoked
            ? []
            : [
                {
                  id: '00000000-0000-7000-8000-000000000004',
                  clientName: 'Synthetic AI app',
                  clientId: info.clientId,
                  organizationName: 'Team Alpha',
                  createdAt: '2026-10-17T00:00:00Z',
                },
              ],
        }),
      'DELETE /api/v1/mcp-oauth/connections/00000000-0000-7000-8000-000000000004': () => {
        revoked = true
        return json(200, { success: true })
      },
    })
    renderApp('/app/connected-apps')
    await screen.findByText('Team Alpha')
    expect(
      screen
        .getByRole('heading', { name: 'Connected apps', level: 1 })
        .closest('.page-intro')
        ?.querySelector('.lede'),
    ).not.toBeNull()
    const item = screen.getByRole('heading', { name: 'Synthetic AI app' }).closest('li')
    expect(item?.classList.contains('panel')).toBe(true)
    expect(item?.classList.contains('card')).toBe(false)
    expect(item?.querySelectorAll('wbr').length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole('button', { name: 'Revoke access' }))
    expect(await screen.findByText('No connected apps.')).toBeDefined()
    expect(screen.getByRole('link', { name: 'Manage API keys' }).getAttribute('href')).toBe(
      '/app/api-keys',
    )
    expect(
      screen.getByRole('link', { name: 'Manage API keys' }).closest('.empty-actions'),
    ).not.toBeNull()
    expect(
      api.to('DELETE /api/v1/mcp-oauth/connections/00000000-0000-7000-8000-000000000004'),
    ).toHaveLength(1)
  })
})
