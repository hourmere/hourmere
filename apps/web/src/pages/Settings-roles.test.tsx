import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { describe, expect, it, vi } from 'vitest'
import type { ListedOrganizationMember } from '../api/auth.ts'
import type { Schemas } from '../api/client.ts'
import { InterfaceScope } from '../i18n/runtime.tsx'
import { PATHS } from '../paths.ts'
import { selectAdminLanguage } from '../test/account-menu.ts'
import {
  fakeApi,
  json,
  later,
  ME,
  PROFILE,
  profile,
  type Routes,
  renderApp,
  signedInAs,
} from '../test/fake-api.tsx'
import { openRowMenu } from '../test/row-menu.ts'
import { UnsavedChangesProvider } from '../unsaved-changes.tsx'
import { TeamMembers } from './TeamMembers.tsx'

const TEAM_ID = '00000000-0000-7000-8000-000000000010'
const OTHER_TEAM_ID = '00000000-0000-7000-8000-000000000020'
const SELF_ID = '00000000-0000-7000-8000-000000000001'
const ROLE_ROUTE = 'POST /api/auth/organization/update-member-role'
const READINESS_ROUTE = `GET /api/v1/teams/${TEAM_ID}/member-readiness`

function member(number: number, name: string, role: string): ListedOrganizationMember {
  const userId = `00000000-0000-7000-8000-${String(number).padStart(12, '0')}`
  return {
    id: `00000000-0000-7000-8000-${String(number + 100).padStart(12, '0')}`,
    organizationId: TEAM_ID,
    userId,
    role,
    createdAt: '2026-10-27T10:00:00.000Z',
    user: { id: userId, name },
  }
}

const self = member(1, 'Current owner', 'owner')
const owner = member(2, 'Other owner', 'owner')
const admin = member(3, 'Team admin', 'admin')
const ordinaryMember = member(4, 'Team member', 'member')

function teamServer(routes: Routes = {}, members = [self, owner, admin, ordinaryMember]) {
  return fakeApi({
    'GET /api/auth/organization/list-members': () => json(200, { members, total: members.length }),
    'GET /api/v1/team/invitations': () => json(200, { data: [], nextCursor: null }),
    [READINESS_ROUTE]: () => json(200, { organizationId: TEAM_ID, members: [] }),
    [`GET /api/v1/teams/${OTHER_TEAM_ID}/member-readiness`]: () =>
      json(200, { organizationId: OTHER_TEAM_ID, members: [] }),
    ...routes,
  })
}

function contents({
  role = 'owner',
  organizationId = TEAM_ID,
  onReload = () => {},
}: {
  role?: string | null
  organizationId?: string
  onReload?: () => void
} = {}) {
  return (
    <MemoryRouter>
      <UnsavedChangesProvider>
        <InterfaceScope surface="admin">
          <TeamMembers
            organizationId={organizationId}
            currentUserId={SELF_ID}
            role={role}
            onReload={onReload}
          />
        </InterfaceScope>
      </UnsavedChangesProvider>
    </MemoryRouter>
  )
}

function memberRow(name: string) {
  const row = screen.getByText(name, { selector: 'li .user-content' }).closest('li')
  if (!row) throw new Error('Expected a joined member row')
  return within(row)
}

async function openRole(user: ReturnType<typeof userEvent.setup>, name = 'Team member') {
  await user.click(await screen.findByRole('button', { name: `Make admin: ${name}` }))
  await screen.findByRole('heading', { name: 'Change team role' })
}

function noSuccess() {
  expect(
    screen
      .queryAllByRole('status')
      .some((status) => /is now (Admin|Member)\./.test(status.textContent)),
  ).toBe(false)
}

describe('team role management in settings', () => {
  it('explains directory management and each blocker in both languages without hiding allowed actions', async () => {
    const user = userEvent.setup()
    const readiness = later()
    const active = member(5, 'Active managed member', 'member')
    const api = teamServer(
      {
        ...signedInAs({
          ...ME,
          organization: {
            id: TEAM_ID,
            name: 'Example team',
            slug: 'example-team',
            personal: false,
          },
        }),
        ...profile(PROFILE),
        'GET /api/auth/organization/get-active-member': () => json(200, self),
        [READINESS_ROUTE]: () => readiness.response,
      },
      [self, owner, ordinaryMember, active],
    )
    const managed = 'Managed by your identity provider'
    const guidance =
      'Restore this membership in your identity provider before making this member an admin.'
    renderApp(PATHS.teamMembers)
    await screen.findByText('Checking member configuration…')
    expect(screen.queryByText(managed)).toBeNull()
    expect(screen.queryByText('No default schedule')).toBeNull()
    const rows: Schemas['MemberReadinessPage']['members'] = [ordinaryMember, active, owner].map(
      (target) => ({
        memberId: target.id,
        displayName: target.user.name,
        summary: 'checks_passed',
        completeness: 'complete',
        evaluatedAt: '2026-10-27T10:00:00.000Z',
        reasonCodes: [],
        fixKinds: [],
        health: {
          defaultSchedule: 'satisfied',
          selectedCalendars: 'not_applicable',
          conferenceAccounts: 'not_connected',
        },
        ...(target !== owner && {
          managedMembership: {
            blockers:
              target === active ? [] : ['scim_suspension', 'local_suspension', 'local_removal'],
          },
        }),
      }),
    )
    await readiness.answer(
      json(200, {
        organizationId: TEAM_ID,
        members: rows.map((row) =>
          row.memberId === ordinaryMember.id
            ? {
                ...row,
                managedMembership: {
                  blockers: [...(row.managedMembership?.blockers ?? []), 'future_blocker'],
                },
              }
            : row,
        ),
      }),
    )
    const blocked = memberRow(ordinaryMember.user.name)
    const unblocked = memberRow(active.user.name)
    expect(blocked.getByText(managed)).toBeDefined()
    expect(blocked.getByText('Your identity provider suspended this membership.')).toBeDefined()
    expect(blocked.getByText('A team administrator suspended this membership.')).toBeDefined()
    expect(blocked.getByText('A previous team removal is blocking readmission.')).toBeDefined()
    expect(blocked.queryByText('future_blocker')).toBeNull()
    expect(blocked.getByText(guidance)).toBeDefined()
    const deniedPromotion = blocked.getByRole('button', { name: 'Make admin: Team member' })
    expect(deniedPromotion.matches(':disabled')).toBe(true)
    await user.click(deniedPromotion)
    expect(screen.queryByRole('heading', { name: 'Change team role' })).toBeNull()
    expect(api.to(ROLE_ROUTE)).toHaveLength(0)
    const menu = await openRowMenu(ordinaryMember.user.name)
    expect(
      menu.getByRole('menuitem', { name: 'Remove member: Team member' }).matches(':disabled'),
    ).toBe(false)
    // A narrow row offers the role change only here, so the refusal must hold here too.
    const deniedItem = menu.getByRole('menuitem', { name: 'Make admin: Team member' })
    expect(deniedItem.matches(':disabled')).toBe(true)
    expect(
      document.getElementById(deniedItem.getAttribute('aria-describedby') ?? '')?.textContent,
    ).toBe(guidance)
    await user.keyboard('{Escape}')
    expect(unblocked.getByText(managed)).toBeDefined()
    expect(unblocked.queryByText(guidance)).toBeNull()
    expect(
      unblocked
        .getByRole('button', { name: 'Make admin: Active managed member' })
        .matches(':disabled'),
    ).toBe(false)
    expect(memberRow(owner.user.name).queryByText(managed)).toBeNull()

    await selectAdminLanguage(user, 'zh-CN')
    expect(blocked.getByText('由身份提供方管理')).toBeDefined()
    expect(blocked.getByText('身份提供方已暂停此成员资格。')).toBeDefined()
    expect(blocked.getByText('团队管理员已暂停此成员资格。')).toBeDefined()
    expect(blocked.getByText('此前的团队移除操作阻止重新加入。')).toBeDefined()
    expect(blocked.queryByText(guidance)).toBeNull()
  })

  it('confirms the named member and waits for a bound server response before updating their row', async () => {
    const user = userEvent.setup()
    const response = later()
    const api = teamServer({
      [ROLE_ROUTE]: ({ headers }) =>
        headers.get('X-Expected-Organization-Id') === TEAM_ID
          ? response.response
          : json(409, { code: 'ORGANIZATION_CONTEXT_CHANGED' }),
    })
    render(contents())
    await openRole(user)
    expect(
      within(screen.getByRole('dialog', { name: 'Change team role' })).getByText('Team member', {
        selector: 'bdi',
      }).parentElement?.textContent,
    ).toBe('Change Team member from Member to Admin?')
    expect(screen.getByText('They will gain admin permissions.')).toBeDefined()
    expect(screen.getByText(/Admins can.*invit|Admins can.*team events/i)).toBeDefined()
    expect(screen.getByText(/Members can.*own|Members can.*personal/i)).toBeDefined()
    expect(api.to(ROLE_ROUTE)).toHaveLength(0)
    await user.click(screen.getByRole('button', { name: 'Confirm role change' }))
    expect(api.to(ROLE_ROUTE)).toHaveLength(1)
    expect(api.to(ROLE_ROUTE)[0]?.body).toEqual({
      organizationId: TEAM_ID,
      memberId: ordinaryMember.id,
      role: 'admin',
    })
    expect(api.to(ROLE_ROUTE)[0]?.headers.get('X-Expected-Organization-Id')).toBe(TEAM_ID)
    expect(memberRow('Team member').getByText('Member')).toBeDefined()
    expect(memberRow('Team member').queryByText('Admin')).toBeNull()
    noSuccess()
    expect(screen.getByRole('button', { name: 'Cancel' }).hasAttribute('disabled')).toBe(true)
    await user.keyboard('{Escape}')
    expect(screen.getByRole('heading', { name: 'Change team role' })).toBeDefined()
    await user.click(screen.getByRole('button', { name: 'Changing role…' }))
    expect(api.to(ROLE_ROUTE)).toHaveLength(1)
    await response.answer(json(200, { ...ordinaryMember, role: 'admin' }))
    await waitFor(() =>
      expect(screen.getAllByRole('status').map((status) => status.textContent)).toContain(
        'Team member is now Admin.',
      ),
    )
    expect(memberRow('Team member').getByText('Admin')).toBeDefined()
    expect(memberRow('Team member').queryByText('Member')).toBeNull()
    expect(await screen.findByRole('button', { name: 'Make member: Team member' })).toBeDefined()
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole('button', { name: 'Make member: Team member' }),
      ),
    )
    expect(api.to('GET /api/auth/organization/list-members')).toHaveLength(1)
  })

  it('lets an owner demote an admin after explaining the permissions that change', async () => {
    const user = userEvent.setup()
    const api = teamServer({ [ROLE_ROUTE]: () => json(200, { ...admin, role: 'member' }) })
    render(contents())
    await user.click(await screen.findByRole('button', { name: 'Make member: Team admin' }))
    expect(
      within(await screen.findByRole('dialog', { name: 'Change team role' })).getByText(
        'Team admin',
        {
          selector: 'bdi',
        },
      ).parentElement?.textContent,
    ).toBe('Change Team admin from Admin to Member?')
    expect(
      screen.getByText('They will lose admin permissions and keep member access.'),
    ).toBeDefined()
    expect(screen.getByText(/Admins can.*invit|Admins can.*team events/i)).toBeDefined()
    expect(screen.getByText(/Members can.*own|Members can.*personal/i)).toBeDefined()
    expect(memberRow('Team admin').getByText('Admin')).toBeDefined()
    await user.click(screen.getByRole('button', { name: 'Confirm role change' }))
    await waitFor(() =>
      expect(screen.getAllByRole('status').map((status) => status.textContent)).toContain(
        'Team admin is now Member.',
      ),
    )
    expect(memberRow('Team admin').getByText('Member')).toBeDefined()
    expect(memberRow('Team admin').queryByText('Admin')).toBeNull()
    expect(api.to(ROLE_ROUTE)[0]?.body).toEqual({
      organizationId: TEAM_ID,
      memberId: admin.id,
      role: 'member',
    })
  })

  it.each([
    'admin',
    'member',
    null,
    '',
    'owner-assistant',
    'superowner',
    'owner,custom-role',
    'owner,',
    '__proto__',
  ])('offers no role changes to a caller with role %j', async (role) => {
    const api = teamServer()
    render(contents({ role }))
    await screen.findByText('Team member', { selector: 'li .user-content' })
    expect(screen.queryAllByRole('button', { name: /^Make (admin|member):/ })).toHaveLength(0)
    expect(api.to(ROLE_ROUTE)).toHaveLength(0)
  })

  it.each(['owner', 'member, owner', 'admin,owner', 'owner,admin,member'])(
    'protects another owner and the signed-in owner represented as %j',
    async (role) => {
      teamServer({}, [{ ...self, role }, { ...owner, role }, admin, ordinaryMember])
      render(contents())
      await screen.findByRole('button', { name: 'Make admin: Team member' })
      expect(memberRow('Current owner').queryByRole('button', { name: /^Make / })).toBeNull()
      expect(memberRow('Other owner').queryByRole('button', { name: /^Make / })).toBeNull()
      expect(screen.queryByRole('button', { name: /Make owner|Transfer ownership/i })).toBeNull()
    },
  )

  it.each(['custom-role', 'admin,custom-role', 'member,', 'owner-assistant', ''])(
    'fails closed for an unknown or incomplete target role %j',
    async (role) => {
      teamServer({}, [{ ...ordinaryMember, role }])
      render(contents())
      await screen.findByText('Team member', { selector: 'li .user-content' })
      expect(memberRow('Team member').queryByRole('button', { name: /^Make / })).toBeNull()
    },
  )

  it('supports exact known legacy owner tokens and demotes a combined admin role safely', async () => {
    teamServer({}, [self, { ...admin, role: 'member, admin' }, ordinaryMember])
    render(contents({ role: 'member, owner' }))
    expect(await screen.findByRole('button', { name: 'Make member: Team admin' })).toBeDefined()
    expect(screen.getByRole('button', { name: 'Make admin: Team member' })).toBeDefined()
  })

  it('states once who manages admins, and puts the transfer note on the owner row', async () => {
    teamServer()
    render(contents())
    await screen.findByRole('button', { name: 'Make admin: Team member' })
    expect(screen.getByText(/Only owners.*admins/i)).toBeDefined()
    const note = screen.getByText('Ownership transfer is not available yet.')
    expect(note.closest('li')?.textContent).toContain('Owner')
    expect(screen.queryByText(/at least one owner/i)).toBeNull()
  })

  it.each(['Escape', 'Cancel'])(
    'moves keyboard focus into confirmation and restores the opener after %s',
    async (method) => {
      const user = userEvent.setup()
      const api = teamServer()
      render(contents())
      const trigger = await screen.findByRole('button', { name: 'Make admin: Team member' })
      trigger.focus()
      await user.keyboard('{Enter}')
      const dialog = await screen.findByRole('dialog', { name: 'Change team role' })
      expect(dialog.hasAttribute('open')).toBe(true)
      const heading = within(dialog).getByRole('heading', { name: 'Change team role', level: 2 })
      await waitFor(() => expect(document.activeElement).toBe(heading))
      if (method === 'Escape') await user.keyboard('{Escape}')
      else await user.click(screen.getByRole('button', { name: 'Cancel' }))
      expect(screen.queryByRole('heading', { name: 'Change team role' })).toBeNull()
      await waitFor(() => expect(document.activeElement).toBe(trigger))
      expect(memberRow('Team member').getByText('Member')).toBeDefined()
      expect(api.to(ROLE_ROUTE)).toHaveLength(0)
    },
  )

  it.each([
    {
      status: 403,
      code: 'TEAM_MANAGEMENT_ACCESS_DENIED',
      message: /permission|role|membership/i,
    },
    {
      status: 404,
      code: 'MEMBER_NOT_FOUND',
      message: /no longer.*member|no longer.*team|not found/i,
    },
    {
      status: 409,
      code: 'member_departure_owner_required',
      message: /at least one owner/i,
    },
    {
      status: 409,
      code: 'scim_managed_resource',
      message:
        /Restore this membership in your identity provider before making this member an admin\./,
    },
    { status: 503, code: 'INTERNAL_SERVER_ERROR', message: /wrong.*our side|try again/i },
  ])(
    'shows a $status $code denial and keeps the original role',
    async ({ status, code, message }) => {
      const user = userEvent.setup()
      const api = teamServer({
        [ROLE_ROUTE]: () => json(status, { code, message: 'Untranslated server text' }),
      })
      render(contents())
      await openRole(user)
      await user.click(screen.getByRole('button', { name: 'Confirm role change' }))
      expect((await screen.findByRole('alert')).textContent).toMatch(message)
      expect(screen.queryByText('Untranslated server text')).toBeNull()
      expect(memberRow('Team member').getByText('Member')).toBeDefined()
      expect(memberRow('Team member').queryByText('Admin')).toBeNull()
      noSuccess()
      expect(api.to(ROLE_ROUTE)).toHaveLength(1)
    },
  )

  it('requires explicit reload for organization drift and never retries the stale write', async () => {
    const user = userEvent.setup()
    const reload = vi.fn()
    const api = teamServer({
      [ROLE_ROUTE]: () => json(409, { code: 'ORGANIZATION_CONTEXT_CHANGED' }),
    })
    render(contents({ onReload: reload }))
    await openRole(user)
    await user.click(screen.getByRole('button', { name: 'Confirm role change' }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/team context changed.*reload/i)
    expect(memberRow('Team member').getByText('Member')).toBeDefined()
    noSuccess()
    expect(reload).not.toHaveBeenCalled()
    expect(
      screen.getByRole('button', { name: 'Confirm role change' }).hasAttribute('disabled'),
    ).toBe(true)
    await user.click(screen.getByRole('button', { name: 'Confirm role change' }))
    expect(api.to(ROLE_ROUTE)).toHaveLength(1)
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await openRole(user)
    expect((await screen.findByRole('alert')).textContent).toMatch(/team context changed.*reload/i)
    expect(
      screen.getByRole('button', { name: 'Confirm role change' }).hasAttribute('disabled'),
    ).toBe(true)
    await user.click(screen.getByRole('button', { name: 'Confirm role change' }))
    expect(api.to(ROLE_ROUTE)).toHaveLength(1)
    await user.click(screen.getByRole('button', { name: 'Reload team' }))
    expect(reload).toHaveBeenCalledTimes(1)
    expect(api.to(ROLE_ROUTE)).toHaveLength(1)
  })

  it('explains a membership limit without implying that the owner lost access', async () => {
    const user = userEvent.setup()
    teamServer({
      [ROLE_ROUTE]: () => json(403, { error: 'entitlement_denied', key: 'team.members' }),
    })
    render(contents())
    await openRole(user)
    await user.click(screen.getByRole('button', { name: 'Confirm role change' }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/member limit/)
    expect(memberRow('Team member').getByText('Member')).toBeDefined()
    noSuccess()
  })

  it('shows revoked owner authority with reload guidance after a server denial', async () => {
    const user = userEvent.setup()
    const reload = vi.fn()
    const api = teamServer({
      [ROLE_ROUTE]: () => json(403, { code: 'TEAM_MANAGEMENT_ACCESS_DENIED' }),
    })
    render(contents({ onReload: reload }))
    await openRole(user)
    await user.click(screen.getByRole('button', { name: 'Confirm role change' }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/permission|role|membership/i)
    expect(screen.getByRole('alert').textContent).toMatch(/reload/i)
    expect(
      screen.getByRole('button', { name: 'Confirm role change' }).hasAttribute('disabled'),
    ).toBe(true)
    await user.click(screen.getByRole('button', { name: 'Reload team' }))
    expect(reload).toHaveBeenCalledTimes(1)
    expect(api.to(ROLE_ROUTE)).toHaveLength(1)
    expect(memberRow('Team member').getByText('Member')).toBeDefined()
    noSuccess()
  })

  it.each([
    { label: 'malformed JSON', response: () => new Response('not JSON', { status: 200 }) },
    {
      label: 'another member',
      response: () => json(200, { ...admin, role: 'admin' }),
    },
    {
      label: 'the old role',
      response: () => json(200, ordinaryMember),
    },
  ])('requires reload when a successful status contains $label', async ({ response }) => {
    const user = userEvent.setup()
    const reload = vi.fn()
    const api = teamServer({ [ROLE_ROUTE]: response })
    render(contents({ onReload: reload }))
    await openRole(user)
    await user.click(screen.getByRole('button', { name: 'Confirm role change' }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/could not confirm.*reload/i)
    expect(memberRow('Team member').getByText('Member')).toBeDefined()
    expect(memberRow('Team member').queryByText('Admin')).toBeNull()
    noSuccess()
    expect(
      screen.getByRole('button', { name: 'Confirm role change' }).hasAttribute('disabled'),
    ).toBe(true)
    expect(reload).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Reload team' }))
    expect(reload).toHaveBeenCalledTimes(1)
    expect(api.to(ROLE_ROUTE)).toHaveLength(1)
  })

  it('keeps the old role and offers an accurate connection failure without claiming success', async () => {
    const user = userEvent.setup()
    const api = teamServer({
      [ROLE_ROUTE]: () => {
        throw new TypeError('Failed to fetch')
      },
    })
    render(contents())
    await openRole(user)
    await user.click(screen.getByRole('button', { name: 'Confirm role change' }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/can't reach Hourmere/i)
    expect(memberRow('Team member').getByText('Member')).toBeDefined()
    noSuccess()
    expect(api.to(ROLE_ROUTE)).toHaveLength(1)
  })

  it.each(['role', 'organization'] as const)(
    'discards an open confirmation when the current %s changes',
    async (changed) => {
      const user = userEvent.setup()
      const api = teamServer()
      const view = render(contents())
      await openRole(user)
      view.rerender(
        contents(changed === 'role' ? { role: 'admin' } : { organizationId: OTHER_TEAM_ID }),
      )
      await waitFor(() =>
        expect(screen.queryByRole('heading', { name: 'Change team role' })).toBeNull(),
      )
      expect(api.to(ROLE_ROUTE)).toHaveLength(0)
      noSuccess()
    },
  )

  it.each(['role', 'organization'] as const)(
    'aborts and ignores a late confirmed response after the current %s changes',
    async (changed) => {
      const user = userEvent.setup()
      const response = later()
      const api = teamServer({
        [ROLE_ROUTE]: () => response.response,
        'GET /api/auth/organization/list-members': ({ path }) => {
          const organizationId = new URL(path, location.origin).searchParams.get('organizationId')
          return json(200, {
            members: [{ ...ordinaryMember, organizationId }],
            total: 1,
          })
        },
      })
      const fetch = globalThis.fetch
      let writeSignal: AbortSignal | null | undefined
      vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).includes('/organization/update-member-role')) writeSignal = init?.signal
        return fetch(input, init)
      })
      const view = render(contents())
      await openRole(user)
      await user.click(screen.getByRole('button', { name: 'Confirm role change' }))
      expect(writeSignal?.aborted).toBe(false)
      view.rerender(
        contents(changed === 'role' ? { role: 'admin' } : { organizationId: OTHER_TEAM_ID }),
      )
      await waitFor(() => expect(writeSignal?.aborted).toBe(true))
      await response.answer(json(200, { ...ordinaryMember, role: 'admin' }))
      expect(screen.queryByRole('heading', { name: 'Change team role' })).toBeNull()
      expect(memberRow('Team member').getByText('Member')).toBeDefined()
      expect(memberRow('Team member').queryByText('Admin')).toBeNull()
      noSuccess()
      expect(api.to(ROLE_ROUTE)).toHaveLength(1)
    },
  )

  it.each([
    { status: 403, code: 'TEAM_MANAGEMENT_ACCESS_DENIED', message: /权限.*成员关系/ },
    {
      status: 409,
      code: 'ORGANIZATION_CONTEXT_CHANGED',
      message: /团队上下文.*改变/,
    },
    { status: 404, code: 'MEMBER_NOT_FOUND', message: /不再是.*成员/ },
    { status: 409, code: 'member_departure_owner_required', message: /保留至少.*所有者/ },
    { status: 409, code: 'scim_managed_resource', message: /身份提供方.*管理员/ },
  ])(
    'translates confirmation and the $code response into Simplified Chinese',
    async ({ status, code, message }) => {
      const user = userEvent.setup()
      teamServer({
        ...signedInAs({
          ...ME,
          organization: {
            id: TEAM_ID,
            name: 'Example team',
            slug: 'example-team',
            personal: false,
          },
        }),
        ...profile(PROFILE),
        'GET /api/auth/organization/get-active-member': () => json(200, self),
        [ROLE_ROUTE]: () => json(status, { code }),
      })
      renderApp(PATHS.teamMembers)
      await screen.findByRole('button', { name: 'Make admin: Team member' })
      await selectAdminLanguage(user, 'zh-CN')
      await user.click(await screen.findByRole('button', { name: /设为管理员.*Team member/ }))
      const review = within(screen.getByRole('dialog', { name: '更改团队角色' }))
      expect(review.getByText('Team member', { selector: 'bdi' }).parentElement?.textContent).toBe(
        '将 Team member 从成员改为管理员？',
      )
      expect(screen.getByText(/管理员.*邀请|管理员.*团队活动/)).toBeDefined()
      expect(screen.getByText(/成员.*自己|成员.*个人/)).toBeDefined()
      await user.click(screen.getByRole('button', { name: /确认.*角色/ }))
      const alert = await screen.findByRole('alert')
      expect(alert.textContent).toMatch(message)
      expect(alert.textContent).not.toMatch(/permission|membership|role/i)
      expect(memberRow('Team member').getByText('成员')).toBeDefined()
      expect(screen.getByRole('button', { name: /重新加载团队/ })).toBeDefined()
    },
  )
})
