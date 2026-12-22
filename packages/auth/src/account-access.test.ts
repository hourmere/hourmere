import { randomUUID } from 'node:crypto'
import { createDb, type Db } from '@hourmere/db'
import { createTestDatabase, type TestDatabase } from '@hourmere/db/testing'
import { createTestTeam, createTestUser } from '@hourmere/scheduling/testing'
import { sql } from 'kysely'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { assertAccountAccess } from '../../db/src/account-access-assertions.ts'
import { revokeAccountAccess } from './account-access.ts'
import { ensurePersonalOrganization, isMember } from './organizations.ts'
import { hasAccount, maySignUp } from './signup.ts'
import { hasOtherSsoRecoveryOwner } from './sso-recovery-membership.ts'
import { assertTeamOwnerRemains } from './team-owner-continuity.ts'

const serverUrl = process.env.DATABASE_URL

async function barrier(db: Db, userId: string) {
  await sql`WITH request AS (
    INSERT INTO deletion_requests(scope, subject_id, requested_by, requested_at, cancel_before, purge_before)
    VALUES ('account', ${userId}, ${userId}, now(), now()+interval '672 hours', now()+interval '720 hours')
    RETURNING generation, scope, subject_id
  ) INSERT INTO deletion_barriers(scope, subject_id, generation)
    SELECT scope, subject_id, generation FROM request`.execute(db)
}

describe.skipIf(!serverUrl)('account access during deletion', () => {
  let owned: TestDatabase
  let db: Db
  beforeAll(async () => {
    owned = await createTestDatabase(serverUrl as string)
    db = createDb(owned.pool)
  })
  afterAll(async () => {
    await owned?.drop()
  })

  it('guards each native credential issuance and the normalized signup address', async () => {
    await assertAccountAccess(owned.pool)
  })

  it('checks the barrier again when credential issuance waits for the actor lock', async () => {
    const user = await createTestUser(db)
    const issuer = await owned.pool.connect()
    let attempt: Promise<unknown> | undefined
    try {
      const {
        rows: [connection],
      } = await issuer.query<{ id: number }>('SELECT pg_backend_pid() AS id')
      await db.transaction().execute(async (trx) => {
        await trx
          .selectFrom('auth.user')
          .select('id')
          .where('id', '=', user.id)
          .forUpdate()
          .executeTakeFirstOrThrow()
        attempt = issuer
          .query(
            `INSERT INTO auth.apikey ("configId","referenceId",key,"createdAt","updatedAt")
          VALUES ('default',$1,'concurrent',now(),now())`,
            [user.id],
          )
          .catch((error: unknown) => error)
        await expect
          .poll(
            async () =>
              (
                await sql<{ waiting: boolean }>`SELECT pg_backend_pid() = ANY(
          pg_blocking_pids(${connection?.id}::integer)
        ) AS waiting`.execute(trx)
              ).rows[0]?.waiting,
          )
          .toBe(true)
        await barrier(trx, user.id)
      })
      expect(await attempt).toMatchObject({ code: '23514', constraint: 'account_access_suspended' })
      expect(
        await db
          .selectFrom('auth.apikey')
          .select('id')
          .where('referenceId', '=', user.id)
          .execute(),
      ).toEqual([])
    } finally {
      await attempt
      issuer.release()
    }
  })

  it('does not repair a suspended personal space or count a suspended owner for recovery', async () => {
    const { id } = await db
      .insertInto('auth.user')
      .values({ name: 'Legacy', email: 'legacy@example.test', emailVerified: true })
      .returning('id')
      .executeTakeFirstOrThrow()
    await barrier(db, id)
    await expect(ensurePersonalOrganization(db, id)).rejects.toMatchObject({ status: 'FORBIDDEN' })
    await expect(ensurePersonalOrganization(db, id, 'pro')).rejects.toMatchObject({
      status: 'FORBIDDEN',
    })
    expect(
      await db
        .selectFrom('personal_organizations')
        .select('user_id')
        .where('user_id', '=', id)
        .execute(),
    ).toEqual([])
    expect(await maySignUp(db, { mode: 'open', allowedDomains: [] }, 'LEGACY@example.test')).toBe(
      false,
    )
    expect(await hasAccount(db, 'legacy@example.test')).toBe(false)
    const first = await createTestUser(db)
    const second = await createTestUser(db)
    const team = await createTestTeam(db, [
      { user: first, role: 'owner' },
      { user: second, role: 'owner' },
    ])
    await sql`INSERT INTO sso_recovery_owners (organization_id,user_id,member_id,nominated_by_user_id)
      SELECT "organizationId","userId",id,${first.id} FROM auth.member
      WHERE "organizationId"=${team.id} AND "userId"=${second.id}`.execute(db)
    expect(await hasOtherSsoRecoveryOwner(db, team.id, first.id)).toBe(true)
    await barrier(db, second.id)
    await expect(ensurePersonalOrganization(db, second.id, 'pro')).rejects.toMatchObject({
      status: 'FORBIDDEN',
    })
    expect(await isMember(db, second.id, team.id)).toBe(false)
    expect(await isMember(db, first.id, team.id)).toBe(true)
    await expect(assertTeamOwnerRemains(db, team.id, first.id)).rejects.toMatchObject({
      code: 'member_departure_owner_required',
    })
    expect(await hasOtherSsoRecoveryOwner(db, team.id, first.id)).toBe(false)
  })

  it('retires only the departing account’s invitations and sign-in credentials', async () => {
    const user = await createTestUser(db)
    const other = await createTestUser(db)
    const team = await createTestTeam(db, [
      { user, role: 'admin' },
      { user: other, role: 'owner' },
    ])
    const expiresAt = new Date(Date.now() + 300_000)
    for (const actor of [user, other]) {
      await db
        .insertInto('auth.invitation')
        .values({
          role: 'member',
          status: 'pending',
          organizationId: team.id,
          inviterId: actor.id,
          email: `${actor.id}@example.test`,
          expiresAt,
        })
        .execute()
      await db
        .insertInto('auth.verification')
        .values({
          identifier: `magic-link:${actor.id}`,
          value: JSON.stringify({ type: 'magic-link', email: actor.email.toUpperCase() }),
          expiresAt,
        })
        .execute()
      await db
        .insertInto('auth.apikey')
        .values({
          referenceId: actor.id.toUpperCase(),
          key: randomUUID(),
          configId: 'default',
          createdAt: new Date(),
          updatedAt: new Date(),
        })
        .execute()
      await db
        .insertInto('auth.session')
        .values({
          userId: actor.id,
          token: randomUUID(),
          updatedAt: new Date(),
          expiresAt,
        })
        .execute()
    }
    await db.transaction().execute(async (trx) => {
      await trx.selectFrom('auth.user').select('id').where('id', '=', user.id).forUpdate().execute()
      await trx
        .selectFrom('auth.organization')
        .select('id')
        .where('id', '=', team.id)
        .forUpdate()
        .execute()
      await barrier(trx, user.id)
      await revokeAccountAccess(trx, user.id)
    })
    for (const actor of [user, other]) {
      const count = actor.id === user.id ? 0 : 1
      expect(
        await db.selectFrom('auth.session').select('id').where('userId', '=', actor.id).execute(),
      ).toHaveLength(count)
      expect(
        await db
          .selectFrom('auth.apikey')
          .select('id')
          .where('referenceId', '=', actor.id.toUpperCase())
          .execute(),
      ).toHaveLength(count)
      expect(
        await db
          .selectFrom('auth.verification')
          .select('id')
          .where('identifier', '=', `magic-link:${actor.id}`)
          .execute(),
      ).toHaveLength(count)
      expect(
        await db
          .selectFrom('auth.invitation')
          .select('status')
          .where('inviterId', '=', actor.id)
          .execute(),
      ).toEqual([{ status: count ? 'pending' : 'canceled' }])
    }
  })
})
