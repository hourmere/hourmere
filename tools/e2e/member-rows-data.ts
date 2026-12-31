import type { Page } from '@playwright/test'
import type { components } from '../../apps/web/src/api/schema.d.ts'
import type { FixtureApp } from './fixtures.ts'

type Schemas = components['schemas']
type Health = Schemas['MemberReadinessPage']['members'][number]['health']

export const LONG_NAME = 'Alexandria Montgomery-Featherstonehaugh of the Northern Research Office'
export const LONG_EMAIL =
  'alexandria.montgomery-featherstonehaugh+scheduling@northern-research-office.example.com'

const ready: Health = {
  defaultSchedule: 'satisfied',
  selectedCalendars: 'satisfied',
  conferenceAccounts: 'connected',
}

const people: {
  name: string
  email: string
  role: string
  health?: Health
  blockers?: NonNullable<
    Schemas['MemberReadinessPage']['members'][number]['managedMembership']
  >['blockers']
}[] = [
  { name: LONG_NAME, email: LONG_EMAIL, role: 'admin', health: ready },
  { name: 'Mina Park', email: 'mina@example.com', role: 'member', health: ready },
  {
    name: 'Jonas Weber',
    email: 'jonas@example.com',
    role: 'member',
    health: {
      defaultSchedule: 'configuration_blocker',
      selectedCalendars: 'dependency_unavailable',
      conferenceAccounts: 'attention_required',
    },
  },
  {
    name: '李伟',
    email: 'li.wei@example.com',
    role: 'member',
    health: { ...ready, selectedCalendars: 'not_checked' },
  },
  {
    name: 'Managed Person',
    email: 'managed@example.com',
    role: 'member',
    health: ready,
    blockers: ['scim_suspension'],
  },
  { name: 'Unchecked Person', email: 'unchecked@example.com', role: 'member' },
]

const uuid = (number: number) => `00000000-0000-7000-8000-${String(number).padStart(12, '0')}`

function invitation(
  number: number,
  email: string,
  change: Partial<Schemas['TeamInvitationSummary']> = {},
): Schemas['TeamInvitationSummary'] {
  return {
    id: uuid(500 + number),
    email,
    status: 'pending',
    createdAt: '2026-10-27T10:00:00.000Z',
    expiresAt: '2026-11-10T10:00:00.000Z',
    generation: 1,
    resendAllowed: true,
    resendDeniedReason: null,
    resendRetryAfterSeconds: null,
    invalidReason: null,
    delivery: { state: 'smtp_accepted', attempts: 1, lastAttemptAt: null, lastErrorCode: null },
    ...change,
  }
}

/** Every state a member or invitation row can show, beside the signed-in owner's real row. */
export async function mockMemberRows(page: Page, app: FixtureApp) {
  await page.route(`${app.url}/api/auth/organization/list-members?*`, async (route) => {
    const response = await route.fetch()
    const data = (await response.json()) as {
      members: { id: string; organizationId: string; userId: string; role: string }[]
    }
    const own = data.members.find(({ role }) => role === 'owner')
    if (!own) throw new Error('The fixture team has no owner')
    const members = [
      own,
      ...people.map(({ name, email, role }, index) => ({
        ...own,
        id: uuid(100 + index),
        userId: uuid(200 + index),
        role,
        user: { id: uuid(200 + index), name, email },
      })),
    ]
    await route.fulfill({ response, json: { members, total: members.length } })
  })
  await page.route(`${app.url}/api/v1/teams/*/member-readiness?*`, (route) => {
    const url = new URL(route.request().url())
    const ids = url.searchParams.get('memberIds')?.split(',') ?? []
    return route.fulfill({
      json: {
        organizationId: url.pathname.split('/')[4],
        members: ids.flatMap((memberId) => {
          const index = people.findIndex((_, number) => uuid(100 + number) === memberId)
          const person = people[index]
          const health = index === -1 ? ready : person?.health
          return health
            ? [
                {
                  memberId,
                  health,
                  ...(person?.blockers && { managedMembership: { blockers: person.blockers } }),
                },
              ]
            : []
        }),
      },
    })
  })
  await page.route(`${app.url}/api/v1/team/invitations?*`, (route) =>
    route.fulfill({
      json: {
        data: [
          invitation(1, 'new.colleague@example.com'),
          invitation(2, LONG_EMAIL, {
            resendAllowed: false,
            resendDeniedReason: 'INVITATION_RESEND_COOLDOWN',
            resendRetryAfterSeconds: 43,
            delivery: { state: 'queued', attempts: 0, lastAttemptAt: null, lastErrorCode: null },
          }),
          invitation(3, 'orphaned@example.com', {
            invalidReason: 'inviter_left',
            resendAllowed: false,
          }),
        ],
        nextCursor: null,
      },
    }),
  )
}
