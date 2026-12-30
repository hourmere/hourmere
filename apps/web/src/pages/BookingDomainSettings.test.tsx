import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { Schemas } from '../api/client.ts'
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

const path = `/api/v1/organizations/${ME.organization.id}/booking-domain`
const read = `GET ${path}`
const issue = `POST ${path}/challenges`
const remove = `DELETE ${path}`
const claim: Schemas['BookingDomain'] = {
  name: 'meet.customer.org',
  id: '00000000-0000-7000-8000-000000000030',
  revision: 3,
  state: 'pending',
  txtName: '_hourmere-booking.meet.customer.org',
  cnameTarget: 'domains.operator.org',
  nextCheckAt: '2030-01-10T11:00:00Z',
  challengeExpiresAt: '2030-01-12T10:00:00Z',
  generationExpiresAt: null,
  lastCheckedAt: null,
  lastCheckOutcome: null,
  proofExpiresAt: null,
  tlsNotAfter: null,
}
const team = {
  ...ME,
  organization: {
    ...ME.organization,
    personal: false,
    name: 'Design',
    id: '00000000-0000-7000-8000-00000000000a',
  },
}
const teamRead = `GET /api/v1/organizations/${team.organization.id}/booking-domain`
const title = 'Custom booking domain'
const panel = () => within(screen.getByRole('region', { name: title }))
const click = (name: string) => fireEvent.click(panel().getByRole('button', { name }))
const session = (granted: boolean, account = ME) =>
  json(200, {
    ...account,
    organization: {
      ...account.organization,
      entitlements: { plan: null, features: { 'domain.custom': granted }, limits: {}, revision: 1 },
    },
  })

function setup(routes: Routes = {}, destination = '/app/settings') {
  const api = fakeApi({
    ...signedInAs(ME),
    ...profile(),
    'GET /api/v1/instance': () => json(200, { customDomainsEnabled: true }),
    'GET /api/v1/me': () => session(true),
    [read]: () => json(200, { allowed: true, domain: null }),
    ...routes,
  })
  renderApp(destination)
  return api
}

async function connect() {
  const field = await screen.findByLabelText('Booking hostname')
  fireEvent.change(field, { target: { value: 'Meet.Customer.org' } })
  click('Review hostname')
  expect(screen.getByRole('dialog').textContent).toContain(claim.name)
  click('Connect domain')
}

describe('booking domain management', () => {
  it.each([false, undefined])(
    'does not discover claims when the switch is %s',
    async (customDomainsEnabled) => {
      const api = setup({ 'GET /api/v1/instance': () => json(200, { customDomainsEnabled }) })
      await screen.findByDisplayValue('ada')
      expect(screen.queryByText(title)).toBeNull()
      expect(api.to(read)).toHaveLength(0)
    },
  )

  it.each(['member', 'admin', 'owner'])(
    'checks the active team role before reading for a %s',
    async (role) => {
      const api = setup(
        {
          ...signedInAs(team),
          ...emptyTeamLists,
          ...profile(),
          'GET /api/v1/instance': () => json(200, { customDomainsEnabled: true }),
          'GET /api/v1/me': () => session(true, team),
          'GET /api/auth/organization/get-active-member': () =>
            json(200, { organizationId: team.organization.id, userId: team.user.id, role }),
          [teamRead]: () => json(200, { allowed: true, domain: null }),
        },
        '/app/team/settings',
      )
      if (role === 'member') {
        await screen.findByText('Member', { selector: 'dd' })
        expect(screen.queryByText(title)).toBeNull()
        expect(api.to(teamRead)).toHaveLength(0)
      } else {
        await screen.findByLabelText('Booking hostname')
        expect(api.to(teamRead)[0]?.headers.get('X-Expected-Organization-Id')).toBe(
          team.organization.id,
        )
      }
    },
  )

  it('keeps missing discovery, loading, denied membership and failed reads neutral until a successful retry', async () => {
    let unknown = true
    const pending = later()
    let answer = pending.response
    const api = setup({
      'GET /api/v1/me': () => (unknown ? json(200, ME) : session(true)),
      [read]: () => answer,
    })
    await screen.findByText(/Domain access is unknown/)
    expect(api.to(read)).toHaveLength(0)
    unknown = false
    click('Retry')
    await screen.findByText('Checking domain status…')
    expect(panel().queryByRole('textbox')).toBeNull()
    await pending.answer(json(403, { error: 'sso_required' }))
    for (const response of [
      json(503, { error: 'service_unavailable' }),
      json(200, { allowed: true, domain: null }),
    ]) {
      await screen.findByText('Domain status is temporarily unavailable.')
      expect(panel().queryByRole('textbox')).toBeNull()
      expect(panel().queryByText(/upgrade/i)).toBeNull()
      answer = Promise.resolve(response)
      const count = api.to(read).length
      click('Retry')
      await waitFor(() => expect(api.to(read)).toHaveLength(count + 1))
    }
    await screen.findByLabelText('Booking hostname')
    expect(panel().queryByText(/upgrade/i)).toBeNull()
  })

  it('explains the daily proof limit without promising a one-minute retry', async () => {
    const api = setup({ [issue]: () => json(429, { error: 'rate_limited' }) })
    await connect()
    await screen.findByText(/five TXT proofs per 24 hours/)
    expect(api.to(issue)).toHaveLength(1)
    expect(panel().queryByText(/Wait a minute/)).toBeNull()
  })

  it('reviews only ASCII hostnames, binds writes to the claim, and discards a proof replaced elsewhere', async () => {
    let domain: Schemas['BookingDomain'] | null = null
    const api = setup({
      [read]: () => json(200, { allowed: true, domain }),
      [issue]: () => {
        domain = { ...claim, revision: domain ? domain.revision + 1 : 3 }
        return json(200, { domain, txtValue: `synthetic-${domain.revision}` })
      },
    })
    const field = await screen.findByLabelText('Booking hostname')
    for (const value of [
      'https://meet.customer.org',
      'meet.customer.org.',
      'K.customer.org',
      'xn--name.customer.org',
    ]) {
      fireEvent.change(field, { target: { value } })
      click('Review hostname')
      expect(field.getAttribute('aria-invalid')).toBe('true')
      expect(screen.queryByRole('dialog')).toBeNull()
    }
    expect(api.to(issue)).toHaveLength(0)
    await connect()
    expect((await screen.findByText('synthetic-3')).hasAttribute('data-private')).toBe(true)
    expect(api.to(issue)[0]?.body).toEqual({ name: claim.name, expectedRevision: 0 })
    for (const value of [claim.txtName, claim.cnameTarget])
      expect(panel().getByText(value)).toBeTruthy()
    fireEvent.focus(window)
    await waitFor(() => expect(api.to(read)).toHaveLength(2))
    expect(screen.getByText('synthetic-3')).toBeTruthy()
    click('Rotate proof')
    expect(screen.getByRole('dialog').textContent).toContain('immediately')
    click('Confirm rotation')
    await screen.findByText('synthetic-4')
    expect(api.to(issue)[1]?.body).toEqual({ id: claim.id, expectedRevision: 3 })
    expect(screen.queryByText('synthetic-3')).toBeNull()
    for (const call of api.to(issue))
      expect(call.headers.get('X-Expected-Organization-Id')).toBe(ME.organization.id)
    click('Disconnect domain')
    domain = { ...claim, revision: 5 }
    fireEvent.focus(window)
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.queryByText('synthetic-4')).toBeNull()
    expect(api.to(remove)).toHaveLength(0)
  })

  it.each([
    ['pending', 'Domain pending verification'],
    ['verified', 'Domain verified'],
    ['active', 'Domain active'],
    ['suspended', 'Domain suspended'],
    ['retiring', 'Domain retiring'],
    ['released', 'Domain released'],
    ['unrecognized', 'Domain status unknown'],
  ])('distinguishes stored %s from serving readiness', async (state, label) => {
    setup({
      [read]: () =>
        json(200, {
          allowed: true,
          domain: {
            ...claim,
            state,
            lastCheckOutcome: state === 'suspended' ? 'failed' : 'unknown',
          },
        }),
    })
    await screen.findByText(label)
    expect(panel().getByText(/Serving status is unknown/)).toBeTruthy()
    if (state === 'suspended') expect(panel().getByText(/DNS check failed/)).toBeTruthy()
    else expect(panel().getByText('Verification unknown')).toBeTruthy()
    if (['retiring', 'released', 'unrecognized'].includes(state)) {
      expect(panel().queryByText('Rotate proof')).toBeNull()
      expect(panel().queryByText('Disconnect domain')).toBeNull()
    }
  })

  it('explains main links and fresh proof for an empty slot after confirmed grant loss', async () => {
    setup({ [read]: () => json(200, { allowed: false, domain: null }) })
    await screen.findByText(
      /If a plan change disconnected your domain, share the main booking links/,
    )
    expect(panel().queryByText('Disconnect domain')).toBeNull()
    expect(panel().queryByRole('textbox')).toBeNull()
  })

  it('keeps disconnect after a denied rotation and requires confirmation against the refreshed revision', async () => {
    let allowed = true
    const api = setup({
      'GET /api/v1/me': () => session(allowed),
      [read]: () =>
        json(200, { allowed, domain: { ...claim, state: 'active', revision: allowed ? 3 : 4 } }),
      [issue]: () => {
        allowed = false
        return json(403, { error: 'entitlement_denied', key: 'domain.custom' })
      },
      [remove]: () => new Response(null, { status: 204 }),
    })
    await screen.findByText('Domain active')
    click('Rotate proof')
    expect(screen.getByRole('dialog').textContent).toContain('in place')
    click('Confirm rotation')
    await screen.findByText(/After a downgrade/)
    expect(panel().getByText(/Self-hosted installations need no paid plan/)).toBeTruthy()
    expect(panel().queryByText('Rotate proof')).toBeNull()
    click('Disconnect domain')
    expect(screen.getByRole('dialog').textContent).toContain('seven days')
    click('Cancel')
    expect(api.to(remove)).toHaveLength(0)
    click('Disconnect domain')
    click('Confirm disconnect')
    await screen.findByText(/Domain disconnected/)
    const call = api.to(remove)[0]
    expect(call?.headers.get('X-Expected-Organization-Id')).toBe(ME.organization.id)
    expect(Object.fromEntries(new URL(call?.path ?? '', location.origin).searchParams)).toEqual({
      id: claim.id,
      expectedRevision: '4',
    })
    expect(panel().queryByRole('textbox')).toBeNull()
  })

  it('drops obsolete DNS removal instructions when another tab connects a replacement', async () => {
    let domain = claim
    setup({
      [read]: () => json(200, { allowed: true, domain }),
      [remove]: () => new Response(null, { status: 204 }),
    })
    await screen.findByText('Domain pending verification')
    click('Disconnect domain')
    click('Confirm disconnect')
    await screen.findByText(/Domain disconnected/)
    domain = { ...claim, name: 'new.customer.org', id: '00000000-0000-7000-8000-000000000031' }
    fireEvent.focus(window)
    await screen.findByRole('heading', { name: domain.name })
    expect(panel().queryByText(/Remove the TXT and CNAME/)).toBeNull()
  })

  it('stops asking for rotation once a suspended claim has a staged proof', async () => {
    const domain = { ...claim, state: 'suspended', challengeExpiresAt: null }
    setup({
      [read]: () => json(200, { allowed: true, domain }),
      [issue]: () =>
        json(200, {
          domain: { ...domain, revision: 4, challengeExpiresAt: claim.challengeExpiresAt },
          txtValue: 'synthetic-replacement',
        }),
    })
    await screen.findByText(/If DNS records were removed/)
    click('Rotate proof')
    expect(screen.getByRole('dialog').textContent).not.toContain('stays valid')
    click('Confirm rotation')
    await screen.findByText('synthetic-replacement')
    expect(panel().queryByText(/If DNS records were removed/)).toBeNull()
    expect(panel().getByText('TXT proof deadline')).toBeTruthy()
  })

  it('refreshes a conflict before allowing any further write and never replays it', async () => {
    const retry = later()
    let conflict = false
    const api = setup({
      [read]: () => (conflict ? retry.response : json(200, { allowed: true, domain: null })),
      [issue]: () => {
        conflict = true
        return json(409, { error: 'booking_domain_conflict' })
      },
    })
    await connect()
    await waitFor(() => expect(api.to(read)).toHaveLength(2))
    expect(panel().queryByRole('textbox')).toBeNull()
    await retry.answer(json(200, { allowed: true, domain: claim }))
    expect(panel().getByText(/hostname may be held/)).toBeTruthy()
    expect(panel().getByText('Domain pending verification')).toBeTruthy()
    expect(api.to(issue)).toHaveLength(1)
  })

  it.each([403, 409])(
    'clears proof and claim on a %s access loss during a write',
    async (status) => {
      let first = true
      setup({
        [issue]: () => {
          if (!first)
            return json(status, {
              error:
                status === 409 ? 'organization_context_changed' : 'team_management_access_denied',
            })
          first = false
          return json(200, { domain: claim, txtValue: 'synthetic-proof' })
        },
      })
      await connect()
      await screen.findByText('synthetic-proof')
      click('Rotate proof')
      click('Confirm rotation')
      await screen.findByText(
        status === 409 ? /Your team context changed/ : /Domain status is temporarily unavailable/,
      )
      expect(panel().queryByText('synthetic-proof')).toBeNull()
      expect(panel().queryByText(claim.txtName)).toBeNull()
      expect(panel().queryByText('Disconnect domain')).toBeNull()
      expect(panel().queryByText(/upgrade/i)).toBeNull()
    },
  )

  it('ignores a late challenge response after switching spaces', async () => {
    const delayed = later()
    let switched = false
    const api = setup({
      ...emptyTeamLists,
      [issue]: () => delayed.response,
      'GET /api/v1/me': () => session(true, switched ? team : ME),
      'GET /api/auth/organization/get-active-member': () =>
        json(200, { organizationId: team.organization.id, userId: team.user.id, role: 'admin' }),
      [`GET /api/v1/organizations/${team.organization.id}/provisioning-tokens`]: () =>
        json(200, { tokens: [], nextCursor: null }),
      [teamRead]: () => json(200, { allowed: true, domain: null }),
    })
    await connect()
    await waitFor(() => expect(api.to(issue)).toHaveLength(1))
    switched = true
    fireEvent.focus(window)
    fireEvent.click(await screen.findByRole('link', { name: 'Team settings' }))
    await waitFor(() => expect(api.to(teamRead)).toHaveLength(1))
    await delayed.answer(json(200, { domain: claim, txtValue: 'old-proof' }))
    expect(panel().queryByText('old-proof')).toBeNull()
    expect(panel().queryByText(claim.txtName)).toBeNull()
    expect(panel().getByRole<HTMLInputElement>('textbox').value).toBe('')
  })
})
