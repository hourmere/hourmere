import { randomUUID } from 'node:crypto'
import { copyFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Pool } from 'pg'
import { describe, expect, it } from 'vitest'
import { migrationsDir, runMigrations } from './migrate.ts'
import { assertTeamFreeze } from './team-freeze-assertions.ts'
import { checkConstraintCoverage } from './testing/constraint-coverage.ts'
import {
  MIGRATION_COVERAGE_TIMEOUT,
  MIGRATION_REPLAY_TIMEOUT,
  useMigrationReplay,
} from './testing/migration-replay.ts'
import { createTestDatabase, type TestDatabase } from './testing.ts'
import { snapshotSchema } from './upgrade-schema-snapshot.ts'

const serverUrl = process.env.DATABASE_URL
const migration = '0216_team_deletion.sql'

async function assertBindings(pool: Pool) {
  const team = randomUUID(),
    account = randomUUID(),
    user = randomUUID(),
    member = randomUUID()
  await pool.query(
    `INSERT INTO deletion_requests(generation,scope,subject_id,requested_by,requested_at,cancel_before,purge_before)
    VALUES ($1,'organization','team',$3,now(),now()+interval '672 hours',now()+interval '720 hours'),
           ($2,'account',$3,$3,now(),now()+interval '672 hours',now()+interval '720 hours')`,
    [team, account, user],
  )
  const owner = 'INSERT INTO team_deletion_owners(generation,user_id,member_id) VALUES ($1,$2,$3)'
  await expect(pool.query(owner, [team, user, member])).resolves.toHaveProperty('rowCount', 1)
  await expect(pool.query(owner, [team, user, randomUUID()])).rejects.toMatchObject({
    code: '23505',
    constraint: 'team_deletion_owners_pkey',
  })
  await expect(pool.query(owner, [randomUUID(), user, member])).rejects.toMatchObject({
    code: '23503',
    constraint: 'team_deletion_owners_generation_fkey',
  })
  await expect(pool.query(owner, [team, randomUUID(), null])).rejects.toMatchObject({
    code: '23502',
    column: 'member_id',
  })
  const link = `INSERT INTO deletion_work(generation,kind,target_id,payload) VALUES ($1,'linked_team','team',$2) RETURNING linked_team_generation`
  for (const payload of [{}, { generation: account }])
    await expect(pool.query(link, [account, payload])).rejects.toMatchObject({
      code: '23514',
      constraint: 'deletion_work_team_binding',
    })
  await expect(pool.query(link, [account, { generation: randomUUID() }])).rejects.toMatchObject({
    code: '23503',
    constraint: 'deletion_work_linked_team_generation_fkey',
  })
  await expect(pool.query(link, [account, { generation: team }])).resolves.toMatchObject({
    rows: [{ linked_team_generation: team }],
  })
  expect(
    (
      await pool.query(
        "SELECT FROM pg_indexes WHERE schemaname='public' AND indexname='deletion_work_team_dependency'",
      )
    ).rowCount,
  ).toBe(1)
  await assertTeamFreeze(pool)
}

describe.skipIf(!serverUrl)('team deletion migration', () => {
  const replay = useMigrationReplay(serverUrl as string, migration)
  it(
    'preserves memberships, sessions and prior deletion intents on upgrade and rerun',
    async () => {
      const upgraded = await replay.predecessor.clone(undefined, { migrate: false })
      let fresh: TestDatabase | undefined
      try {
        const { pool } = upgraded
        await pool.query(`
   INSERT INTO auth."user"(name,email,"emailVerified") VALUES ('Owner','owner@example.test',true);
   INSERT INTO auth.organization(name,slug,"createdAt") VALUES ('Owner','owner',now());
   INSERT INTO auth.member("userId","organizationId",role,"createdAt") SELECT u.id,o.id,'owner',now() FROM auth."user" u CROSS JOIN auth.organization o;
   INSERT INTO auth.session("userId",token,"updatedAt","expiresAt") SELECT id,'synthetic',now(),now()+interval '1 hour' FROM auth."user";
   INSERT INTO deletion_requests(scope,subject_id,requested_by,requested_at,cancel_before,purge_before,state)
     SELECT 'account',id::text,id::text,now(),now()+interval '672 hours',now()+interval '720 hours','cancelled' FROM auth."user";
   INSERT INTO deletion_work(generation,kind,target_id,completed_at)
     SELECT generation,'purge',subject_id,now() FROM deletion_requests;`)
        const snapshot = async () =>
          (
            await pool.query(`SELECT u.id,u.email,m.role,m."organizationId",s.id AS session_id,s."expiresAt",w.generation,w.kind,w.completed_at,r.receipt,r.cancel_before,r.purge_before
    FROM auth."user" u JOIN auth.member m ON m."userId"=u.id JOIN auth.session s ON s."userId"=u.id
    JOIN deletion_requests r ON r.subject_id=u.id::text JOIN deletion_work w ON w.generation=r.generation`)
          ).rows
        const before = await snapshot()
        expect(before).toHaveLength(1)
        await copyFile(join(migrationsDir, migration), join(replay.directory, migration))
        expect(await runMigrations(pool, replay.directory)).toEqual([migration])
        expect(await snapshot()).toEqual(before)
        fresh = await createTestDatabase(serverUrl as string, undefined, { migrate: false })
        expect((await runMigrations(fresh.pool, replay.directory)).at(-1)).toBe(migration)
        expect(await snapshotSchema(pool)).toEqual(await snapshotSchema(fresh.pool))
        for (const db of [pool, fresh.pool]) {
          expect(await runMigrations(db, replay.directory)).toEqual([])
          expect((await db.query('SELECT FROM deletion_barriers')).rowCount).toBe(0)
        }
        expect(await snapshot()).toEqual(before)
      } finally {
        await Promise.all([upgraded.drop(), fresh?.drop()])
      }
    },
    MIGRATION_REPLAY_TIMEOUT,
  )
  it(
    'detects removal of each dependency, recovery and access protection',
    async () => {
      const report = await checkConstraintCoverage({
        serverUrl: serverUrl as string,
        migration,
        assertions: assertBindings,
        predecessorTemplate: replay.predecessor,
      })
      expect(report.problems).toEqual([])
    },
    MIGRATION_COVERAGE_TIMEOUT,
  )
})
