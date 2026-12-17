import { randomUUID } from 'node:crypto'
import {
  countOrganizationApiRequest,
  createDb,
  type Db,
  purgeExpiredApiMinutes,
} from '@hourmere/db'
import { createTestDatabase, type TestDatabase } from '@hourmere/db/testing'
import { createTestTeam, createTestUser } from '@hourmere/scheduling/testing'
import { sql } from 'kysely'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { loadConfig } from './config.ts'
import { parseEntitlementCommand, runEntitlementsCli } from './entitlements-cli.ts'
import { operateEntitlements, readEntitlementPolicy } from './organization-entitlements.ts'

const audit = (revision: number) => [
  '--expected-revision',
  String(revision),
  '--actor',
  'ops-17',
  '--reason',
  'rollout',
]
const set = (id: string, plan: string, overrides = {}) => [
  'set',
  id,
  '--plan',
  plan,
  '--overrides',
  JSON.stringify(overrides),
]
const restrict = (id: string, overrides: unknown) => [
  'restrict',
  id,
  '--overrides',
  JSON.stringify(overrides),
]
const initial = { revision: 0, plan: null, overrides: {} }
const serverUrl = process.env.DATABASE_URL

it('requires one UUID, explicit replacements and unambiguous audit fields on writes only', () => {
  const id = randomUUID()
  for (const args of [
    ['show', 'slug'],
    ['show', id, id],
    ['show', id, '--plan', 'team'],
    ['diff', 'clear', id, ...audit(0)],
    ['clear', id, '--overrides', '{}', ...audit(0)],
    ['set', id, '--plan', 'team', ...audit(0)],
    set(id, 'team'),
    [...set(id, 'unknown'), ...audit(0)],
    ['restrict', id, '--overrides', '{', ...audit(0)],
    ['clear', id, ...audit(0), '--actor', 'second'],
    ['clear', id, ...audit(-1)],
    ['clear', id, ...audit(0).slice(2)],
    ['clear', id, ...audit(0).slice(0, 4)],
    ['clear', id, ...audit(0).slice(0, 2), '--reason', 'why'],
    ['clear', id, ...audit(0).slice(0, 5), '   '],
    ['clear', id, ...audit(0).slice(0, 5), 'two\nlines'],
  ])
    expect(() => parseEntitlementCommand(args)).toThrow()
})

describe.skipIf(!serverUrl)('private organization entitlement commands', () => {
  let owned: TestDatabase
  let db: Db
  let env: NodeJS.ProcessEnv

  beforeAll(async () => {
    owned = await createTestDatabase(serverUrl as string, undefined, { tag: 'entitlements' })
    db = createDb(owned.pool)
    env = {
      DATABASE_URL: owned.url,
      BETTER_AUTH_SECRET: 'x'.repeat(32),
      HOURMERE_DEPLOYMENT: 'cloud',
      CLOUD_DEFAULT_PLAN: 'free',
      SIGNUP: 'open',
      FOLLOW_UP_HOST_NOTES_ENABLED: 'false',
      EMBED_ALLOWED_ORIGINS: 'https://a.test,https://b.test',
      WORKFLOW_OWNER_MAIL_MAX_PER_HOUR: '2',
    }
  })
  afterAll(async () => owned?.drop())
  afterEach(() => {
    vi.restoreAllMocks()
  })

  function command(args: string[], settings = env) {
    const { organizationId, operation } = parseEntitlementCommand(args)
    return operateEntitlements(db, loadConfig(settings), true, organizationId, operation)
  }
  const history = (id: string) =>
    db
      .selectFrom('organization_entitlement_history')
      .selectAll()
      .where('organization_id', '=', id)
      .orderBy('revision')
      .execute()

  it('previews without writing, restricts, replaces and clears only the requested organization', async () => {
    const owner = await createTestUser(db)
    const personal = owner.principal.organization.id
    const { id } = await createTestTeam(db, [{ user: owner, role: 'owner' }])
    const other = (await createTestTeam(db, [{ user: owner, role: 'owner' }])).id
    const config = { ...env, TEAM_PUBLIC_HOME_ORGANIZATION_IDS: id.toUpperCase() }
    const metadata = JSON.stringify({ plan: 'free', unrelated: 'keep' })
    await db.updateTable('auth.organization').set({ metadata }).where('id', '=', id).execute()
    const show = () => command(['show', id], config)
    const start = await show()
    expect(start.policy).toEqual(initial)
    expect(start.effective.features['team.publicHome']).toBe(true)
    expect(start.effective.limits['api.requestsPerMinute']).toBeNull()
    const overrides = { 'team.members': 8, 'embed.origins': ['https://a.test'] }
    const assign = set(id, 'team', overrides)
    const preview = await command(['diff', ...assign], config)
    expect(preview.diff).toMatchObject({
      'api.requestsPerMinute': { before: null, after: 600 },
      'team.members': { before: 100, after: 8 },
      'branding.hideAttribution': { before: false, after: true },
      'embed.origins': { before: ['https://a.test', 'https://b.test'], after: ['https://a.test'] },
    })
    expect(await show()).toEqual(start)
    expect(await history(id)).toEqual([])
    const first = await command([...assign, ...audit(0)], config)
    expect(first.effective).toEqual(preview.effective)
    expect((await show()).diff).toEqual(preview.diff)
    const second = await command([
      ...restrict(id, { 'team.members': 4, 'booking.group': false }),
      ...audit(1),
    ])
    expect(second.policy.overrides).toEqual({
      ...overrides,
      'team.members': 4,
      'booking.group': false,
    })
    expect(second.effective.features['booking.group']).toBe(false)
    expect(await command(['show', other], config)).toMatchObject({
      organizationId: other,
      policy: initial,
      diff: {},
      effective: { features: { 'team.publicHome': false, 'booking.group': true } },
    })
    expect(await history(other)).toEqual([])
    const third = await command([...set(id, 'pro'), ...audit(2)])
    expect(third.policy).toEqual({ plan: 'pro', revision: 3, overrides: {} })
    expect(third.effective.features['booking.group']).toBe(true)
    const cleared = await command(['clear', id, ...audit(3)], config)
    expect(cleared.policy).toEqual({ ...initial, revision: 4 })
    expect(cleared.effective).toEqual({ ...start.effective, revision: 4 })
    expect(await history(id)).toMatchObject(
      [first, second, third, cleared].map(({ policy }, i, rows) => ({
        organization_id: id,
        revision: i + 1,
        actor: 'ops-17',
        reason: 'rollout',
        before_policy: rows[i - 1]?.policy ?? initial,
        after_policy: policy,
      })),
    )
    expect(
      await db
        .selectFrom('auth.organization')
        .select('metadata')
        .where('id', '=', id)
        .executeTakeFirst(),
    ).toEqual({ metadata })
    expect(await command([...set(personal, 'team'), ...audit(0)])).toMatchObject({
      personal: true,
      effective: { limits: { 'team.members': 1 }, features: { 'team.roundRobin': false } },
    })
    await expect(command(['show', randomUUID()])).rejects.toThrow('Unknown organization')
  })

  it('refuses stale revisions even after a clear and never appends a stale audit event', async () => {
    const { id } = await createTestTeam(db, [])
    await command([...set(id, 'free'), ...audit(0)])
    await expect(command(['clear', id, ...audit(0)])).rejects.toThrow('Stale revision')
    await command(['clear', id, ...audit(1)])
    await expect(command([...set(id, 'team'), ...audit(0)])).rejects.toThrow('Stale revision')
    expect((await command(['show', id])).policy).toEqual({ ...initial, revision: 2 })
    expect(await history(id)).toHaveLength(2)
  })

  it('serializes concurrent first assignments on the organization itself, then rejects the loser', async () => {
    const { id } = await createTestTeam(db, [])
    const output = vi.spyOn(console, 'log').mockImplementation(() => {})
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {})
    const blocker = await owned.pool.connect()
    let attempts: Promise<number[]> | undefined
    try {
      await blocker.query('BEGIN')
      const { rows } = await blocker.query(
        'SELECT pg_backend_pid() AS pid FROM auth.organization WHERE id=$1 FOR SHARE',
        [id],
      )
      attempts = Promise.all(
        ['free', 'pro'].map((plan) => runEntitlementsCli([...set(id, plan), ...audit(0)], env)),
      )
      await expect
        .poll(
          async () =>
            (
              await owned.pool.query(
                `
        SELECT 1 FROM pg_stat_activity WHERE datname = current_database()
        AND $1 = ANY(pg_blocking_pids(pid)) AND query ILIKE '%organization%for update%'`,
                [rows[0].pid],
              )
            ).rowCount,
        )
        .toBeGreaterThan(0)
    } finally {
      await blocker.query('ROLLBACK')
      blocker.release()
      await attempts
    }
    expect((await attempts)?.sort()).toEqual([0, 1])
    expect(errors).toHaveBeenCalledExactlyOnceWith(expect.stringMatching(/Stale revision/))
    expect(output).toHaveBeenCalledTimes(1)
    const winner = JSON.parse(output.mock.calls[0]?.[0])
    expect(await history(id)).toMatchObject([
      { before_policy: initial, after_policy: winner.policy },
    ])
    expect((await command(['show', id])).policy).toEqual(winner.policy)
  })

  it('refuses widening, unassigned restrictions and invalid keys without touching the policy', async () => {
    const { id } = await createTestTeam(db, [])
    await expect(command([...restrict(id, { branding: false }), ...audit(0)])).rejects.toThrow()
    const { policy } = await command([
      ...set(id, 'team', { 'team.members': 3, 'embed.origins': ['https://a.test'] }),
      ...audit(0),
    ])
    for (const patch of [
      { 'team.members': 4 },
      { 'embed.origins': ['https://b.test'] },
      { 'embed.origins': ['https://other.test'] },
      { 'workflows.mailPerHour': 3 },
      { 'booking.paid': true },
      { other: false },
      [],
      {},
      null,
    ]) {
      await expect(command([...restrict(id, patch), ...audit(1)])).rejects.toThrow()
    }
    expect((await command(['show', id])).policy).toEqual(policy)
    expect(await history(id)).toHaveLength(1)
  })

  it('requires configured providers for new SSO drafts and waitlist enrollment', async () => {
    const { id } = await createTestTeam(db, [])
    const show = async (settings: NodeJS.ProcessEnv) =>
      (await command(['show', id], settings)).effective.features
    expect(await show(env)).toMatchObject({
      'identity.oidc': false,
      'identity.saml': false,
      'booking.waitlist': false,
    })
    const ready = {
      ...env,
      SSO_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'),
      SMTP_URL: 'smtp://127.0.0.1:1',
      MAIL_FROM: 'test@example.test',
    }
    expect(await show(ready)).toMatchObject({
      'identity.oidc': true,
      'identity.saml': true,
      'booking.waitlist': true,
    })
    expect(await show({ ...ready, SSO_OIDC_ENABLED: 'false' })).toMatchObject({
      'identity.oidc': false,
      'identity.saml': true,
    })
  })

  it('defaults to self-hosted even with a stored plan and attribution URL, and honors database guards', async () => {
    const { id } = await createTestTeam(db, [])
    const user = await createTestUser(db)
    await db
      .insertInto('profiles')
      .values({ user_id: user.id, handle: 'route', time_zone: 'UTC' })
      .execute()
    const settings = {
      ...env,
      HOURMERE_DEPLOYMENT: undefined,
      FOLLOW_UP_HOST_NOTES_ENABLED: undefined,
      HOSTED_SIGNUP_URL: 'https://cloud.example',
      BOOKING_MAX_INVITEE_RESCHEDULES: '9',
    }
    const result = await command([...set(id, 'pro', { branding: false }), ...audit(0)], settings)
    expect(result).toMatchObject({
      mode: 'self-hosted',
      policy: { plan: 'pro' },
      effective: {
        plan: null,
        features: {
          'routing.forms': false,
          branding: true,
          'branding.hideAttribution': false,
          'mail.hostNotes': true,
        },
        limits: {
          'team.members': 100,
          'api.requestsPerMinute': null,
          'booking.inviteeReschedules': 9,
        },
      },
    })
    expect(() => loadConfig({ ...settings, HOURMERE_DEPLOYMENT: 'hosted' })).toThrow(
      /HOURMERE_DEPLOYMENT/,
    )
  })

  it('rolls back a policy update if history cannot be recorded and never treats a failed read as missing', async () => {
    const { id } = await createTestTeam(db, [])
    const { policy } = await command([...set(id, 'team'), ...audit(0)])
    await sql`ALTER TABLE organization_entitlement_history ADD CONSTRAINT fail_history CHECK (revision < 2) NOT VALID`.execute(
      db,
    )
    try {
      await expect(command(['clear', id, ...audit(1)])).rejects.toMatchObject({
        constraint: 'fail_history',
      })
      expect((await command(['show', id])).policy).toEqual(policy)
      expect(await history(id)).toHaveLength(1)
    } finally {
      await sql`ALTER TABLE organization_entitlement_history DROP CONSTRAINT fail_history`.execute(
        db,
      )
    }
    await db.transaction().execute(async (trx) => {
      await sql`CREATE TEMP TABLE organization_entitlements (wrong_column int) ON COMMIT DROP`.execute(
        trx,
      )
      await sql`SAVEPOINT failed_read`.execute(trx)
      expect(await readEntitlementPolicy(trx, id)).toEqual({ status: 'unknown' })
      await sql`ROLLBACK TO SAVEPOINT failed_read`.execute(trx)
    })
  })

  it('shares atomic database minutes across concurrent callers, isolates organizations and expires old windows', async () => {
    const { id } = await createTestTeam(db, [])
    const other = (await createTestTeam(db, [])).id
    const increments = await Promise.all(
      Array.from({ length: 6 }, () => countOrganizationApiRequest(db, id)),
    )
    // A real database minute may turn over during the race.
    for (const window of Object.values(
      Object.groupBy(increments, (row) => row.expires_at.toISOString()),
    )) {
      expect(window?.map((row) => row.request_count).sort()).toEqual(window?.map((_, i) => i + 1))
    }
    expect((await countOrganizationApiRequest(db, other)).request_count).toBe(1)
    await command([...set(id, 'free'), ...audit(0)])
    await command(['clear', id, ...audit(1)])
    const rows = await db
      .selectFrom('organization_api_minute_counters')
      .select('request_count')
      .where('organization_id', '=', id)
      .execute()
    expect(rows.reduce((sum, row) => sum + row.request_count, 0)).toBe(6)
    await sql`INSERT INTO organization_api_minute_counters (organization_id,minute_start,request_count)
      VALUES (${id},date_trunc('minute',statement_timestamp(),'UTC') - interval '2 minutes', 11),
             (${id},date_trunc('minute',statement_timestamp(),'UTC') + interval '2 minutes', 12)`.execute(
      db,
    )
    expect(await purgeExpiredApiMinutes(db)).toBeGreaterThanOrEqual(1)
    expect(
      await db
        .selectFrom('organization_api_minute_counters')
        .select('request_count')
        .where('organization_id', '=', id)
        .where('request_count', '>=', 11)
        .execute(),
    ).toEqual([{ request_count: 12 }])
  })
})
