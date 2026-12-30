import { randomUUID } from 'node:crypto'
import { copyFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Pool } from 'pg'
import { describe, expect, it } from 'vitest'
import { assertAccountAccess } from './account-access-assertions.ts'
import { migrationsDir, runMigrations } from './migrate.ts'
import { checkConstraintCoverage } from './testing/constraint-coverage.ts'
import {
  MIGRATION_COVERAGE_TIMEOUT,
  MIGRATION_REPLAY_TIMEOUT,
  useMigrationReplay,
} from './testing/migration-replay.ts'
import { createTestDatabase, type TestDatabase } from './testing.ts'
import { snapshotSchema } from './upgrade-schema-snapshot.ts'

const serverUrl = process.env.DATABASE_URL
const migration = '0215_deletion_lifecycle.sql'

async function assertLifecycle(pool: Pool) {
  const generation = randomUUID()
  const request = `INSERT INTO deletion_requests(generation,scope,subject_id,requested_by,requested_at,cancel_before,purge_before)
 VALUES ($1,'account','owner','owner',now(),now()+interval '672 hours',now()+interval '720 hours')`
  await pool.query(request, [generation])
  await expect(pool.query(request, [randomUUID()])).rejects.toMatchObject({
    code: '23505',
    constraint: 'deletion_open_subject',
  })
  await expect(
    pool.query(`INSERT INTO deletion_requests(receipt,scope,subject_id,requested_by,requested_at,cancel_before,purge_before)
 SELECT receipt,scope,'other',requested_by,requested_at,cancel_before,purge_before FROM deletion_requests`),
  ).rejects.toMatchObject({ code: '23505', constraint: 'deletion_requests_receipt_key' })
  const insertBarrier = `INSERT INTO deletion_barriers VALUES ('account','owner',$1)`
  const insertWork = `INSERT INTO deletion_work(generation,kind,target_id) VALUES ($1,'purge','owner')`
  const insertProof = `INSERT INTO deletion_proofs(id,user_id,action,revision,mailbox_digest,generation)
 VALUES ($1,gen_random_uuid(),'cancel','revision','mailbox',$2)`
  const proof = randomUUID()
  for (const [statement, args] of [
    [insertBarrier, [generation]],
    [insertWork, [generation]],
    [insertProof, [proof, generation]],
  ] as const) {
    await pool.query(statement, [...args])
    await expect(pool.query(statement, [...args])).rejects.toMatchObject({ code: '23505' })
  }
  for (const [table, columns] of Object.entries({
    deletion_requests: [
      'scope',
      'subject_id',
      'requested_by',
      'state',
      'requested_at',
      'cancel_before',
      'purge_before',
      'receipt',
    ],
    deletion_barriers: ['generation'],
    deletion_work: ['payload'],
    deletion_proofs: ['action', 'issued_at', 'mailbox_digest', 'revision', 'user_id'],
  })) {
    for (const column of columns)
      await expect(pool.query(`UPDATE ${table} SET ${column}=NULL`)).rejects.toMatchObject({
        code: '23502',
        column,
      })
  }
  for (const table of ['deletion_barriers', 'deletion_work', 'deletion_proofs'])
    await expect(
      pool.query(`UPDATE ${table} SET generation=gen_random_uuid()`),
    ).rejects.toMatchObject({ code: '23503', constraint: `${table}_generation_fkey` })
  for (const [table, change] of [
    ['deletion_requests', "scope='invalid'"],
    ['deletion_requests', "state='active'"],
    ['deletion_requests', 'cancel_before=purge_before'],
    ['deletion_requests', 'purge_before=cancel_before'],
    ['deletion_barriers', "scope='invalid'"],
    ['deletion_proofs', "action='request'"],
    ['deletion_proofs', 'session_id=gen_random_uuid()'],
  ])
    await expect(pool.query(`UPDATE ${table} SET ${change}`)).rejects.toMatchObject({
      code: '23514',
    })
  for (const index of ['deletion_proof_rate', 'deletion_work_target'])
    expect(
      (
        await pool.query("SELECT FROM pg_indexes WHERE schemaname='public' AND indexname=$1", [
          index,
        ])
      ).rowCount,
    ).toBe(1)
  await pool.query("UPDATE deletion_requests SET state='cancelled'")
  await expect(pool.query(request, [randomUUID()])).resolves.toMatchObject({ rowCount: 1 })
  await assertAccountAccess(pool)
}

describe.skipIf(!serverUrl)('deletion lifecycle migration', () => {
  const replay = useMigrationReplay(serverUrl as string, migration)
  it(
    'preserves a verified owner, membership and live session on upgrade and rerun',
    async () => {
      const upgraded = await replay.predecessor.clone(undefined, { migrate: false })
      let fresh: TestDatabase | undefined
      try {
        const { pool } = upgraded
        await pool.query(`
   INSERT INTO auth."user"(name,email,"emailVerified") VALUES ('Owner','owner@example.test',true);
   INSERT INTO auth.organization(name,slug,"createdAt") VALUES ('Owner','owner',now());
   INSERT INTO auth.member("userId","organizationId",role,"createdAt") SELECT u.id,o.id,'owner',now() FROM auth."user" u CROSS JOIN auth.organization o;
   INSERT INTO auth.session("userId",token,"updatedAt","expiresAt") SELECT id,'synthetic',now(),now()+interval '1 hour' FROM auth."user";`)
        const snapshot = async () =>
          (
            await pool.query(`SELECT u.id,u.email,m.role,m."organizationId",s.id AS session_id,s."expiresAt"
    FROM auth."user" u JOIN auth.member m ON m."userId"=u.id JOIN auth.session s ON s."userId"=u.id`)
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
    'detects removal of each lifecycle and access protection',
    async () => {
      const report = await checkConstraintCoverage({
        serverUrl: serverUrl as string,
        migration,
        assertions: assertLifecycle,
        predecessorTemplate: replay.predecessor,
        allowList: {
          'constraint public.deletion_requests.deletion_requests_pkey':
            'The barrier, proof and work foreign keys require this target. PostgreSQL cannot drop it in isolation.',
        },
      })
      expect(report.problems).toEqual([])
    },
    MIGRATION_COVERAGE_TIMEOUT,
  )
})
