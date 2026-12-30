import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { chooseLanguage } from '../../i18n/store.ts'
import { PATHS } from '../../paths.ts'
import {
  fakeApi,
  json,
  later,
  ME,
  renderApp,
  signedIn,
  signedInAs,
  signedOut,
} from '../../test/fake-api.tsx'

const instance = { 'GET /api/v1/instance': () => json(200, { accountDeletionEnabled: true }) }
const receipt = '00000000-0000-7000-8000-000000000123'
const attemptId = '00000000-0000-7000-8000-000000000234'
const providerId = '00000000-0000-7000-8000-000000000345'
const hour = 3600000
function status(state = 'pending', now = Date.now()) {
  return {
    state,
    receipt,
    requestedAt: new Date(now).toISOString(),
    cancelBefore: new Date(now + 672 * hour).toISOString(),
    purgeBefore: new Date(now + 720 * hour).toISOString(),
    pendingExternalCopies: 0,
    unresolvedExternalCopies: 3,
    failedCancellationNotices: 2,
  }
}
async function lookup() {
  fireEvent.change(await screen.findByLabelText('Private receipt'), { target: { value: receipt } })
  fireEvent.click(screen.getByRole('button', { name: 'Check status' }))
}
afterEach(() => {
  vi.useRealTimers()
})

describe('deletion status and recovery', () => {
  it('keeps cancellation open through long browser timer limits and closes at 672 hours even before claim', async () => {
    const now = Date.now()
    fakeApi({
      ...signedOut,
      ...instance,
      'POST /api/v1/account/deletion/status': () => json(200, status('pending', now)),
    })
    renderApp(PATHS.accountDeletion)
    await screen.findByLabelText('Private receipt')
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    vi.setSystemTime(now)
    await act(async () => {
      fireEvent.change(screen.getByLabelText('Private receipt'), { target: { value: receipt } })
      fireEvent.click(screen.getByRole('button', { name: 'Check status' }))
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(screen.getByText('Account deletion pending')).toBeTruthy()
    act(() => vi.advanceTimersByTime(672 * hour - 1))
    expect(screen.getByRole('button', { name: 'Send recovery code' })).toBeTruthy()
    act(() => vi.advanceTimersByTime(1))
    expect(screen.getByText(/deadline has passed/)).toBeTruthy()
    expect(screen.queryByLabelText('Email')).toBeNull()
  })
  it('clears private receipt and mailbox proof when another session signs in', async () => {
    let signed = false
    fakeApi({
      ...signedIn,
      ...instance,
      'GET /api/v1/me': () => (signed ? json(200, ME) : json(401, {})),
      'POST /api/v1/account/deletion/status': () => json(200, status()),
      'POST /api/v1/account/deletion/recovery': () => json(202, { accepted: true }),
    })
    renderApp(PATHS.accountDeletion)
    await lookup()
    await screen.findByText('Account deletion pending')
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'private@example.test' } })
    await userEvent.click(screen.getByRole('button', { name: 'Send recovery code' }))
    fireEvent.change(await screen.findByLabelText('Recovery code'), {
      target: { value: 'private' },
    })
    signed = true
    fireEvent.focus(window)
    await screen.findByRole('link', { name: 'Settings' })
    expect(screen.queryByText(receipt)).toBeNull()
    expect(screen.queryByLabelText('Recovery code')).toBeNull()
    expect(screen.getByLabelText<HTMLInputElement>('Private receipt').value).toBe('')
    expect(screen.getByLabelText<HTMLInputElement>('Email').value).toBe('')
  })
  it('requires explicit confirmation and serializes recovery with status checks', async () => {
    const pending = later()
    const server = fakeApi({
      ...signedOut,
      ...instance,
      'POST /api/v1/account/deletion/recovery': () => json(202, { accepted: true }),
      'POST /api/v1/account/deletion/cancel': () => pending.response,
    })
    renderApp(PATHS.accountDeletion)
    fireEvent.change(await screen.findByLabelText('Email'), {
      target: { value: 'owner@example.test' },
    })
    await userEvent.click(screen.getByRole('button', { name: 'Send recovery code' }))
    expect(await screen.findByText(/If recovery is available/)).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Recovery code'), { target: { value: 'proof' } })
    expect(server.to('POST /api/v1/account/deletion/cancel')).toHaveLength(0)
    await userEvent.click(screen.getByRole('button', { name: 'Cancel account deletion' }))
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Check status' }).disabled).toBe(
      true,
    )
    expect(screen.getByLabelText<HTMLInputElement>('Private receipt').readOnly).toBe(true)
    await pending.answer(json(200, status('cancelled')))
    await screen.findByText('Account deletion cancelled')
    expect(screen.getByText('Previous deletion deadline')).toBeTruthy()
    expect(screen.queryByText(/Backup copies expire/)).toBeNull()
    expect(screen.getByTestId('location').textContent).toBe(PATHS.accountDeletion)
  })
  it.each(['purging', 'purged'])(
    'shows retained outcomes without recovery for %s in Chinese',
    async (state) => {
      chooseLanguage('zh-CN')
      fakeApi({
        ...signedOut,
        ...instance,
        'POST /api/v1/account/deletion/status': () => json(200, status(state)),
      })
      renderApp(PATHS.accountDeletion)
      fireEvent.change(await screen.findByLabelText('私密回执'), { target: { value: receipt } })
      fireEvent.click(screen.getByRole('button', { name: '查询状态' }))
      await screen.findByText(state === 'purged' ? '删除已完成' : '正在删除，已无法取消。')
      expect(screen.getByText('可能仍保留的外部副本').nextElementSibling?.textContent).toBe('3')
      expect(screen.getByText('发送失败的会议取消通知').nextElementSibling?.textContent).toBe('2')
      expect(screen.queryByLabelText('邮箱')).toBeNull()
    },
  )
  it('uses only challenge-bound providers for team recovery from a personal space', async () => {
    const route = 'POST /api/v1/team/deletion/cancel'
    const start = 'POST /api/auth/sign-in/sso'
    const server = fakeApi({
      ...signedIn,
      ...instance,
      'POST /api/v1/team/deletion/status': () => json(200, status()),
      [route]: ({ body }) =>
        body && typeof body === 'object' && 'proofAttemptId' in body
          ? json(200, status('cancelled'))
          : json(403, {
              error: 'sso_reauthentication_required',
              attemptId,
              providerIds: [providerId],
              proofMethods: ['sso'],
              expiresAt: new Date(Date.now() + 600000).toISOString(),
            }),
      [start]: () => json(200, { url: 'https://idp.example.test/step' }),
    })
    renderApp(PATHS.teamDeletion)
    await lookup()
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel team deletion' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Start SSO verification' }))
    await screen.findByRole('link', { name: /Open identity provider/ })
    expect(server.to(start)[0]?.body).toMatchObject({ providerId, attemptId, intent: 'step_up' })
    expect(server.to(start)[0]?.headers.has('X-Expected-Organization-Id')).toBe(false)
    expect(server.to(route)).toHaveLength(1)
    await userEvent.click(screen.getByRole('button', { name: 'Cancel team deletion' }))
    await screen.findByText('Team deletion cancelled')
    expect(server.to(route)[1]?.body).toEqual({ receipt, confirm: true, proofAttemptId: attemptId })
  })
})

describe('deletion preview boundaries', () => {
  it.each([PATHS.deleteAccount, PATHS.deleteTeam, PATHS.teamDeletion, PATHS.accountDeletion])(
    'hides disabled route %s',
    async (path) => {
      const server = fakeApi({ ...signedIn })
      renderApp(path)
      await screen.findByRole('heading', { name: 'Page not found' })
      expect(server.calls.filter((call) => call.path.includes('/deletion'))).toEqual([])
    },
  )
  it('checks the selected team before offering transfer or deletion from a blocked personal preview', async () => {
    const organization = { id: providerId, name: 'Research', slug: 'research', personal: false }
    let active = false
    const change = 'POST /api/auth/organization/set-active'
    const server = fakeApi({
      ...signedInAs({ ...ME, organization }),
      ...instance,
      'GET /api/v1/me': () => json(200, active ? { ...ME, organization } : ME),
      'GET /api/auth/organization/list': () => json(200, [organization]),
      'GET /api/v1/account/deletion': () =>
        json(200, {
          blockedTeams: [providerId],
          transferEnabled: true,
          revision: 'unchanged',
          estimated: status(),
        }),
      [change]: () => {
        active = true
        return json(200, organization)
      },
    })
    renderApp(PATHS.deleteAccount)
    const open = await screen.findByRole('button', { name: 'Open team Research' })
    expect(screen.queryByRole('link', { name: 'Delete team' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Send confirmation code' })).toBeNull()
    await userEvent.click(open)
    await screen.findByRole('link', { name: 'Transfer ownership' })
    expect(screen.getByRole('link', { name: 'Delete team' }).getAttribute('href')).toBe(
      PATHS.deleteTeam,
    )
    expect(server.to(change)[0]?.headers.get('X-Expected-Organization-Id')).toBe(ME.organization.id)
    expect(server.to(change)[0]?.body).toEqual({ organizationId: organization.id })
    expect(server.to('GET /api/v1/account/deletion')).toHaveLength(2)
  })
  it('blocks non-session principals before loading a preview', async () => {
    const server = fakeApi({
      ...signedInAs({ ...ME, principal: { kind: 'api_key', apiKeyId: 'key' } }),
      ...instance,
    })
    renderApp(PATHS.deleteAccount)
    await screen.findByRole('heading', { name: 'Page not found' })
    expect(server.to('GET /api/v1/account/deletion')).toEqual([])
  })
  it('restarts with a new revision after a stale preview and keeps the final write explicit', async () => {
    let revision = 'first'
    const confirm = 'POST /api/v1/account/deletion'
    const server = fakeApi({
      ...signedIn,
      ...instance,
      'GET /api/v1/account/deletion': () =>
        json(200, { blockedTeams: [], revision, estimated: status() }),
      'POST /api/v1/account/deletion/challenge': () => json(202, { accepted: true }),
      [confirm]: () => json(409, { error: 'deletion_preview_changed' }),
    })
    renderApp(PATHS.deleteAccount)
    await userEvent.click(await screen.findByRole('button', { name: 'Send confirmation code' }))
    expect(server.to(confirm)).toHaveLength(0)
    fireEvent.change(await screen.findByLabelText('Confirmation code'), {
      target: { value: 'proof' },
    })
    await userEvent.click(screen.getByRole('button', { name: 'Confirm account deletion' }))
    await screen.findByText(/The preview changed/)
    revision = 'second'
    await userEvent.click(screen.getByRole('button', { name: 'Review again' }))
    await userEvent.click(await screen.findByRole('button', { name: 'Send confirmation code' }))
    await waitFor(() =>
      expect(server.to('POST /api/v1/account/deletion/challenge').map((call) => call.body)).toEqual(
        [{ revision: 'first' }, { revision: 'second' }],
      ),
    )
    expect(server.to(confirm).map((call) => call.body)).toEqual([
      { revision: 'first', code: 'proof', confirm: true },
    ])
  })
})
