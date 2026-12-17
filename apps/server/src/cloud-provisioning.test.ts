import { randomBytes, randomUUID } from 'node:crypto'
import { createAuth, createAuthPool, ensurePersonalOrganization } from '@hourmere/auth'
import { createDb, type Db } from '@hourmere/db'
import { createTestDatabase, type TestDatabase } from '@hourmere/db/testing'
import { sql } from 'kysely'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loadConfig } from './config.ts'
import { productionAuthOptions, startServer } from './server.ts'

const databaseUrl = process.env.DATABASE_URL
const origin = 'http://localhost:4486'
const secret = randomBytes(32).toString('base64')

describe.skipIf(!databaseUrl)('Cloud organization provisioning', () => {
  let owned: TestDatabase
  let db: Db
  let authPool: ReturnType<typeof createAuthPool>
  const environment = (mode = 'cloud') => ({
    DATABASE_URL: owned.url,
    BETTER_AUTH_SECRET: secret,
    PUBLIC_URL: origin,
    PORT: '0',
    AUTO_MIGRATE: 'false',
    SIGNUP: 'open',
    HOURMERE_DEPLOYMENT: mode,
    CLOUD_DEFAULT_PLAN: 'pro',
    FOLLOW_UP_HOST_NOTES_ENABLED: 'false',
  })

  beforeAll(async () => {
    owned = await createTestDatabase(databaseUrl as string, undefined, { tag: 'cloud_plan' })
    db = createDb(owned.pool)
    authPool = createAuthPool(owned.url, loadConfig(environment()).signup)
  })

  afterAll(async () => {
    try {
      await authPool?.end()
    } finally {
      await owned?.drop()
    }
  })

  async function signIn(mode: string, email = `${randomUUID()}@example.test`) {
    const config = loadConfig(environment(mode))
    const unexpected = async (): Promise<never> => {
      throw new Error('Unexpected mail or queue call')
    }
    let query = ''
    const auth = createAuth({
      ...productionAuthOptions({
        db,
        config,
        pool: authPool,
        mailer: { send: unexpected },
        jobs: { enqueue: unexpected },
        invitationMailLimits: { secret },
        invitationDelivery: {
          db,
          queue: {
            enqueue: unexpected,
            retireExpiredInvitationEmailJobs: unexpected,
            hasLiveInvitationEmailJob: unexpected,
          },
        },
      }),
      queueSignInEmail: async ({ url }) => {
        query = new URL(url).hash.slice(1)
      },
    })
    await auth.api.signInMagicLink({
      body: { email, callbackURL: '/' },
      headers: new Headers({ origin }),
    })
    const login = await auth.handler(new Request(`${origin}/api/auth/magic-link/verify?${query}`))
    expect(login.status).toBe(302)
    const cookie = login.headers
      .getSetCookie()
      .map((value) => value.split(';')[0])
      .join('; ')
    const personal = await db
      .selectFrom('personal_organizations as p')
      .innerJoin('auth.user as u', 'u.id', 'p.user_id')
      .select(['p.organization_id', 'p.user_id'])
      .where('u.email', '=', email)
      .executeTakeFirstOrThrow()
    const createTeam = (slug: string) =>
      auth.handler(
        new Request(`${origin}/api/auth/organization/create`, {
          method: 'POST',
          headers: { origin, cookie, 'content-type': 'application/json' },
          body: JSON.stringify({ slug, name: slug, metadata: { plan: 'team' } }),
        }),
      )
    return { auth, personal, createTeam }
  }

  it.each(['cloud', 'self-hosted'])(
    'uses only the operator selection for new %s spaces',
    async (mode) => {
      const { auth, personal, createTeam } = await signIn(mode)
      const team = await createTeam(randomUUID())
      expect(team.status).toBe(200)
      const body = (await team.json()) as { id: string }
      expect(body).not.toHaveProperty('entitlements')
      const trusted = await auth.api.createOrganization({
        body: { slug: randomUUID(), name: 'Trusted team', userId: personal.user_id },
      })
      if (!trusted) expect.unreachable('Missing team')
      // A subsequent login or a changed default must never backfill or replace a policy.
      expect(await ensurePersonalOrganization(db, personal.user_id, 'team')).toBe(
        personal.organization_id,
      )
      for (const id of [personal.organization_id, body.id, trusted.id]) {
        const policy = { plan: 'pro', revision: 1, overrides: {} }
        const policies = await db
          .selectFrom('organization_entitlements')
          .select(['plan', 'revision', 'overrides'])
          .where('organization_id', '=', id)
          .execute()
        expect(policies).toEqual(mode === 'cloud' ? [policy] : [])
        const history = await db
          .selectFrom('organization_entitlement_history')
          .select(['revision', 'before_policy', 'after_policy', 'actor', 'reason'])
          .where('organization_id', '=', id)
          .execute()
        expect(history).toEqual(
          mode === 'cloud'
            ? [
                {
                  revision: 1,
                  before_policy: { plan: null, revision: 0, overrides: {} },
                  after_policy: policy,
                  actor: 'system',
                  reason: 'CLOUD_DEFAULT_PLAN',
                },
              ]
            : [],
        )
      }
    },
  )

  it('provisions the Cloud default when sign-in repairs a missing personal space', async () => {
    const user = await db
      .insertInto('auth.user')
      .values({ name: 'Legacy', email: `${randomUUID()}@example.test`, emailVerified: true })
      .returning(['id', 'email'])
      .executeTakeFirstOrThrow()
    const { personal } = await signIn('cloud', user.email)
    expect(personal.user_id).toBe(user.id)
    expect(
      await db
        .selectFrom('organization_entitlements as e')
        .innerJoin(
          'organization_entitlement_history as h',
          'h.organization_id',
          'e.organization_id',
        )
        .select(['e.plan', 'e.revision', 'h.reason'])
        .where('e.organization_id', '=', personal.organization_id)
        .execute(),
    ).toEqual([{ plan: 'pro', revision: 1, reason: 'CLOUD_DEFAULT_PLAN' }])
  })

  it('rolls back personal and team creation if the history write fails', async () => {
    const { auth, personal } = await signIn('cloud')
    const user = await db
      .insertInto('auth.user')
      .values({ name: 'New account', email: `${randomUUID()}@example.test`, emailVerified: true })
      .returning('id')
      .executeTakeFirstOrThrow()
    const organizations = () =>
      db.selectFrom('auth.organization').select('id').orderBy('id').execute()
    const before = await organizations()
    await sql`ALTER TABLE organization_entitlement_history ADD CONSTRAINT reject_history CHECK (false) NOT VALID`.execute(
      db,
    )
    try {
      await expect(ensurePersonalOrganization(db, user.id, 'free')).rejects.toMatchObject({
        constraint: 'reject_history',
      })
      await expect(
        auth.api.createOrganization({
          body: { slug: randomUUID(), name: 'Blocked team', userId: personal.user_id },
        }),
      ).rejects.toMatchObject({ constraint: 'reject_history' })
      expect(await organizations()).toEqual(before)
      expect(
        await db.selectFrom('auth.member').select('id').where('userId', '=', user.id).execute(),
      ).toEqual([])
    } finally {
      await sql`ALTER TABLE organization_entitlement_history DROP CONSTRAINT reject_history`.execute(
        db,
      )
    }
  })

  it('refuses custom role admission and a stored master opt-in before serving or starting workers', async () => {
    const env = environment()
    await expect(startServer(env, { customRolesEnabled: true })).rejects.toThrow(
      'customRolesEnabled',
    )
    await db
      .updateTable('custom_role_master_policy')
      .set({ enabled: true, policy_epoch: 1 })
      .execute()
    try {
      for (const role of ['web', 'worker']) {
        await expect(startServer({ ...env, HOURMERE_ROLE: role })).rejects.toThrow(
          'custom_role_master_policy.enabled',
        )
      }
    } finally {
      await db
        .updateTable('custom_role_master_policy')
        .set({ enabled: false, policy_epoch: 2 })
        .execute()
    }
  })
})
