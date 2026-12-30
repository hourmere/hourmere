import '../i18n/admin.ts'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { describe, expect, it } from 'vitest'
import type { Schemas } from '../api/client.ts'
import { AccountLanguage, InterfaceScope } from '../i18n/runtime.tsx'
import { fakeApi, json, later } from '../test/fake-api.tsx'
import { ScimDirectoryClaims } from './ScimDirectoryClaims.tsx'

const organizationId = '00000000-0000-7000-8000-000000000010'
const connectionId = '00000000-0000-7000-8000-000000000020'
const claimId = '00000000-0000-7000-8000-000000000030'
const scimUserId = '00000000-0000-7000-8000-000000000040'
const proofAttemptId = '00000000-0000-7000-8000-000000000050'
const provider = {
  id: '00000000-0000-7000-8000-000000000060',
  revision: 2,
  displayName: 'Test identity',
}
const samlProvider = {
  ...provider,
  id: claimId,
  protocol: 'saml' as const,
  displayName: 'SAML identity',
}
const binding = `/api/v1/organizations/${organizationId}/provisioning/sso-binding`
const renew = `POST /api/v1/organizations/${organizationId}/provisioning/users/${scimUserId}/renew-claim`
const send = 'POST /api/auth/sso/mailbox-proof/send'
const consume = 'POST /api/auth/sso/mailbox-proof/consume'

type Claim = NonNullable<Schemas['ScimSsoBindingRead']['claims']>['items'][number]
const expired: Claim = {
  scimUserId,
  expiresAt: '2026-10-05T13:00:00Z',
  status: 'expired',
  relatedScimUserIds: [],
  renewable: true,
}
const page = (
  items: Claim[] = [],
  providerId: string | null = provider.id,
  nextCursor: string | null = null,
  samlProviderSelection = false,
) =>
  json(200, {
    connectionId,
    providerId,
    revision: 7,
    claims: {
      items,
      providerAvailable: !!providerId && (providerId !== samlProvider.id || samlProviderSelection),
      nextCursor,
      ...(samlProviderSelection && { samlProviderSelection: true }),
    },
  })
const challenge = () =>
  json(403, {
    error: 'sso_reauthentication_required',
    attemptId: proofAttemptId,
    expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
    proofMethods: ['mailbox'],
  })
const mail = {
  [send]: () => json(202, { status: 'queued' }),
  [consume]: () => json(200, { status: 'proven' }),
}

function show(canWrite = true, locale = 'en') {
  return render(
    <MemoryRouter>
      <InterfaceScope surface="admin">
        <AccountLanguage locale={locale}>
          <ScimDirectoryClaims
            organizationId={organizationId}
            canWrite={canWrite}
            providers={[provider, samlProvider]}
            stepUpProviders={[]}
          />
        </AccountLanguage>
      </InterfaceScope>
    </MemoryRouter>,
  )
}

type User = ReturnType<typeof userEvent.setup>

async function prove(user: User) {
  const heading = await screen.findByRole('heading', {
    name: 'Confirm your identity to change directory claim settings.',
  })
  await waitFor(() => expect(document.activeElement).toBe(heading))
  const next = screen.getByRole<HTMLButtonElement>('button', { name: 'Continue' })
  expect(next.disabled).toBe(true)
  await user.click(screen.getByRole('button', { name: 'Send verification email' }))
  await user.click(await screen.findByLabelText('Email verification link'))
  await user.paste(
    `${window.location.origin}/app/mailbox-proof#attempt=${proofAttemptId}&token=fixture`,
  )
  await user.click(screen.getByRole('button', { name: 'Verify email link' }))
  await screen.findByText('Email verification complete.')
  await user.click(next)
}

describe('Directory claim management', () => {
  it.each([403, 500])(
    'keeps loading and read refusal %i distinct from a confirmed empty page',
    async (status) => {
      const request = later()
      fakeApi({ [`GET ${binding}`]: () => request.response })
      show()
      expect(await screen.findByLabelText('Loading directory claims…')).toBeTruthy()
      const panel = within(screen.getByRole('region', { name: 'Directory claims' }))
      const announcement = panel.getByRole('status', { name: '' })
      expect(announcement.textContent).toBe('')
      expect(screen.queryByText('No directory claims on this page.')).toBeNull()
      await request.answer(json(status, { error: 'specific-private-reason' }))
      const message = await screen.findByText(
        status === 403
          ? 'Directory claim settings are unavailable in this team.'
          : 'Could not load directory claims.',
      )
      expect(panel.getByRole('status')).toBe(announcement)
      if (status === 403) expect(message).toBe(announcement)
      expect(screen.queryByText('specific-private-reason')).toBeNull()
      expect(screen.queryByText('No directory claims on this page.')).toBeNull()
      expect(screen.queryByLabelText('SSO connection')).toBeNull()
    },
  )

  it('shows read-only states in Chinese and follows one scoped page cursor at a time', async () => {
    const statuses = [
      ['awaiting_member_confirmation', '等待成员确认'],
      ['role_ineligible', '角色不符合条件'],
      ['awaiting_invitation_acceptance', '等待接受邀请'],
      ['resolve_duplicate_invitations', '处理重复邀请'],
      ['replace_invitation', '更换邀请'],
      ['competing_directory_entries', '目录条目存在冲突'],
      ['expired', '认领已过期'],
      ['invalidated', '认领已失效'],
      ['retired', '目录记录已退役'],
      ['completed', '目录账号已关联'],
      ['directory_inactive', '目录记录未启用'],
      ['pending', '认领待处理'],
      ['future_state', '认领状态不可用'],
    ] as const
    const claims = statuses.map(([status], idx) => ({
      ...expired,
      scimUserId: `${scimUserId.slice(0, -3)}${String(idx).padStart(3, '0')}`,
      status,
      renewable: status === 'expired',
      relatedScimUserIds: status === 'competing_directory_entries' ? [scimUserId] : [],
    }))
    const api = fakeApi({
      [`GET ${binding}`]: ({ path }) =>
        path.includes('?cursor=') ? page() : page(claims, provider.id, scimUserId),
    })
    show(false, 'zh-CN')
    const panel = await screen.findByRole('region', { name: '目录认领' })
    for (const [, label] of statuses) await within(panel).findByText(label)
    expect(within(panel).getByText('请团队所有者续期此认领。')).toBeTruthy()
    expect(within(panel).queryByLabelText('单点登录连接')).toBeNull()
    expect(within(panel).queryByRole('button', { name: /续期/ })).toBeNull()
    await userEvent.click(within(panel).getByRole('button', { name: '下一页' }))
    await within(panel).findByText('此页没有目录认领。')
    expect(within(panel).queryByText('等待成员确认')).toBeNull()
    expect(
      api
        .to(`GET ${binding}`)
        .map(({ path, headers }) => [path, headers.get('X-Expected-Organization-Id')]),
    ).toEqual([
      [binding, organizationId],
      [`${binding}?cursor=${scimUserId}`, organizationId],
    ])
  })

  it('freezes the selected OIDC binding during fresh proof and supports clearing it', async () => {
    let current: string | null = null
    const api = fakeApi({
      ...mail,
      [`GET ${binding}`]: () => page([], current),
      [`PUT ${binding}`]: ({ body }) => {
        const input = body as { proofAttemptId?: string; providerId: string | null }
        if (!input.proofAttemptId) return challenge()
        current = input.providerId
        return json(200, { providerId: current, connectionId, revision: 8 })
      },
    })
    const user = userEvent.setup()
    show()
    const select = await screen.findByLabelText<HTMLSelectElement>('SSO connection', {
      exact: true,
    })
    const announcement = screen.getByRole('status')
    expect(announcement.textContent).toBe('')
    expect(screen.queryByRole('option', { name: 'SAML identity' })).toBeNull()
    await user.selectOptions(select, provider.id)
    await user.click(screen.getByRole('button', { name: 'Save binding' }))
    expect(select.disabled || select.closest('fieldset')?.disabled).toBe(true)
    await prove(user)
    expect(await screen.findByText('Directory binding saved.')).toBe(announcement)
    expect(api.to(`PUT ${binding}`).map(({ body }) => body)).toEqual([
      { expectedRevision: 7, providerId: provider.id },
      { expectedRevision: 7, providerId: provider.id, proofAttemptId },
    ])
    const updated = await screen.findByLabelText<HTMLSelectElement>('SSO connection', {
      exact: true,
    })
    await user.selectOptions(updated, '')
    await user.click(screen.getByRole('button', { name: 'Save binding' }))
    expect(api.to(`PUT ${binding}`).at(-1)?.body).toEqual({ expectedRevision: 7, providerId: null })
  })

  it('lets owners select a SAML binding only when offered and clear it when SAML is unavailable', async () => {
    let current: string | null = null
    let samlProviderSelection = true
    const api = fakeApi({
      ...mail,
      [`GET ${binding}`]: () => page([], current, null, samlProviderSelection),
      [`PUT ${binding}`]: ({ body }) => {
        const input = body as { proofAttemptId?: string; providerId: string | null }
        if (!input.proofAttemptId) return challenge()
        current = input.providerId
        samlProviderSelection = false
        return json(200, { providerId: current, connectionId, revision: 8 })
      },
    })
    const user = userEvent.setup()
    show()
    const select = await screen.findByLabelText<HTMLSelectElement>('SSO connection')
    await user.selectOptions(select, samlProvider.id)
    await user.click(screen.getByRole('button', { name: 'Save binding' }))
    await prove(user)

    const updated = await screen.findByLabelText<HTMLSelectElement>('SSO connection')
    expect(updated.value).toBe(samlProvider.id)
    expect(
      screen.getByRole<HTMLOptionElement>('option', { name: 'Directory binding unavailable' })
        .disabled,
    ).toBe(true)
    await user.selectOptions(updated, '')
    await user.click(screen.getByRole('button', { name: 'Save binding' }))

    expect(api.to(`PUT ${binding}`).map(({ body }) => body)).toEqual([
      { expectedRevision: 7, providerId: samlProvider.id },
      { expectedRevision: 7, providerId: samlProvider.id, proofAttemptId },
      { expectedRevision: 7, providerId: null },
    ])
  })

  it.each([204, 409])(
    'retries the exact expired claim with fresh proof, then handles %i',
    async (status) => {
      const api = fakeApi({
        ...mail,
        [`GET ${binding}`]: () => page([{ ...expired, claimId, expectedAdmissionRevision: 4 }]),
        [renew]: ({ body }) =>
          !(body as { proofAttemptId?: string }).proofAttemptId
            ? challenge()
            : status === 204
              ? new Response(null, { status })
              : json(status, { error: 'specific-private-refusal' }),
      })
      const user = userEvent.setup()
      show()
      await user.click(await screen.findByRole('button', { name: `Renew claim for ${scimUserId}` }))
      await prove(user)
      await screen.findByText(
        status === 204
          ? 'Directory claim renewed.'
          : 'Could not change directory claim settings. Refresh and try again.',
      )
      expect(screen.queryByText('specific-private-refusal')).toBeNull()
      const expected = {
        predecessorClaimId: claimId,
        expectedAdmissionRevision: 4,
        expectedBindingRevision: 7,
      }
      expect(
        api
          .to(renew)
          .map(({ body, headers }) => [
            body,
            headers.get('X-Expected-Organization-Id'),
            headers.get('Authorization'),
          ]),
      ).toEqual([
        [expected, organizationId, null],
        [{ ...expected, proofAttemptId }, organizationId, null],
      ])
    },
  )

  it('leaves production binding metadata without any controls', async () => {
    const api = fakeApi({
      [`GET ${binding}`]: () => json(200, { connectionId, providerId: provider.id, revision: 7 }),
    })
    show()
    await waitFor(() => {
      expect(api.to(`GET ${binding}`)).toHaveLength(1)
      expect(screen.queryByRole('region', { name: 'Directory claims' })).toBeNull()
    })
  })
})
