import { copyFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Pool } from 'pg'
import { describe, expect, it } from 'vitest'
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
const migration = '0221_booking_domain_operations.sql'

async function seed(pool: Pool) {
  await expect(
    pool.query(`
    INSERT INTO auth.organization(name,slug,"createdAt")
      SELECT 'Studio ' || s, s, now() FROM unnest(ARRAY['active','pending','purged']) s;
    INSERT INTO booking_domains (organization_id,name,generation,challenge_digest,challenge_expires_at,next_check_at)
      SELECT id, CASE WHEN slug='purged' THEN 'old.example.org' ELSE 'meet.example.org' END,
        gen_random_uuid(),repeat('a',64),now()+interval '48 hours',now()
      FROM auth.organization;
    UPDATE booking_domains SET state='verified', revision=2, challenge_expires_at=NULL,
      last_checked_at=now(), last_check_outcome='positive',
      proof_expires_at=now()+interval '24 hours',generation_expires_at=now()+interval '8760 hours'
      WHERE organization_id IN (SELECT id FROM auth.organization WHERE slug<>'pending');
    UPDATE booking_domains SET state='active', revision=3, tls_checked_at=now(),
      tls_not_after=now()+interval '90 days', staged_generation=gen_random_uuid(),
      staged_digest=repeat('b',64), staged_expires_at=now()+interval '1 day'
      WHERE organization_id IN (SELECT id FROM auth.organization WHERE slug='active');
    DELETE FROM auth.organization WHERE slug='purged';
  `),
  ).resolves.toBeDefined()
}

async function assertProtections(pool: Pool) {
  await seed(pool)
  const quota = `INSERT INTO booking_domain_quotas(scope,subject_hash,starts_at,expires_at,used)
    VALUES ('name',decode(repeat('01',32),'hex'),now(),now()+interval '1 hour',1)`
  await expect(pool.query(quota)).resolves.toMatchObject({ rowCount: 1 })
  await expect(pool.query(quota)).rejects.toMatchObject({
    code: '23505',
    constraint: 'booking_domain_quotas_pkey',
  })
  for (const column of ['starts_at', 'expires_at', 'used']) {
    await expect(
      pool.query(`UPDATE booking_domain_quotas SET ${column}=NULL`),
    ).rejects.toMatchObject({ code: '23502', column })
  }
  await expect(
    pool.query("UPDATE booking_domain_quotas SET subject_hash='raw'"),
  ).rejects.toMatchObject({ code: '23514', constraint: 'booking_domain_quotas_digest' })
  for (const change of [
    "scope='other'",
    'used=0',
    'used=3',
    "expires_at=starts_at+interval '2 hours'",
  ]) {
    await expect(pool.query(`UPDATE booking_domain_quotas SET ${change}`)).rejects.toMatchObject({
      code: '23514',
      constraint: 'booking_domain_quotas_window',
    })
  }
  await expect(
    pool.query(`SELECT indexdef FROM pg_indexes WHERE schemaname='public'
    AND indexname='booking_domain_quotas_expiry'`),
  ).resolves.toMatchObject({ rows: [{ indexdef: expect.stringContaining('(expires_at)') }] })

  const lease = (values: Record<string, string> = {}) => {
    const fields = {
      claim_id: 'id',
      generation: 'generation',
      revision: 'revision',
      started_at: 'now()',
      expires_at: "now()+interval '5 minutes'",
      token: 'gen_random_uuid()',
      ...values,
    }
    return pool.query(`INSERT INTO booking_domain_issuance (${Object.keys(fields).join(',')})
      SELECT ${Object.values(fields).join(',')} FROM booking_domains WHERE state='active'`)
  }
  for (const column of ['generation', 'revision', 'started_at', 'expires_at', 'token']) {
    await expect(lease({ [column]: 'NULL' })).rejects.toMatchObject({ code: '23502', column })
  }
  for (const expires_at of ['now()', "now()+interval '6 minutes'", "'infinity'::timestamptz"]) {
    await expect(lease({ expires_at })).rejects.toMatchObject({
      code: '23514',
      constraint: 'booking_domain_issuance_window',
    })
  }
  for (const [column, value] of [
    ['claim_id', 'gen_random_uuid()'],
    ['generation', 'gen_random_uuid()'],
    ['revision', 'revision-1'],
  ] as const) {
    await expect(lease({ [column]: value })).rejects.toMatchObject({ code: '23514' })
  }
  await expect(lease()).resolves.toMatchObject({ rowCount: 1 })
  await expect(lease()).rejects.toMatchObject({
    code: '23505',
    constraint: 'booking_domain_issuance_pkey',
  })
  await expect(
    pool.query('UPDATE booking_domain_issuance SET token=gen_random_uuid()'),
  ).rejects.toMatchObject({ code: '23514' })
  await expect(
    pool.query(`UPDATE booking_domains SET revision=revision+1,
    cleanup_completed_at=now() WHERE state='active'`),
  ).rejects.toMatchObject({ code: '23514', constraint: 'booking_domains_cleanup' })
  await expect(
    pool.query("UPDATE booking_domains SET revision=revision+1 WHERE state='active'"),
  ).resolves.toMatchObject({ rowCount: 1 })
  await expect(pool.query('SELECT FROM booking_domain_issuance')).resolves.toMatchObject({
    rowCount: 0,
  })

  // Model the passage of a week without changing the actual release guards.
  await expect(
    pool.query(`
    ALTER TABLE booking_domains DISABLE TRIGGER booking_domains_guard;
    UPDATE booking_domains SET retired_at=now()-interval '168 hours', quarantine_until=now()
      WHERE state='retiring';
    ALTER TABLE booking_domains ENABLE TRIGGER booking_domains_guard;
  `),
  ).resolves.toBeDefined()
  await expect(
    pool.query(`UPDATE booking_domains SET revision=revision+1,
    cleanup_completed_at=now()+interval '1 hour' WHERE state='retiring'`),
  ).rejects.toMatchObject({ code: '23514', constraint: 'booking_domains_cleanup' })
  const release = "DELETE FROM booking_domains WHERE state='retiring'"
  await expect(pool.query(release)).rejects.toMatchObject({ code: '23514' })
  await expect(
    pool.query(`UPDATE booking_domains SET revision=revision+1,
    cleanup_completed_at=now() WHERE state='retiring'`),
  ).resolves.toMatchObject({ rowCount: 1 })
  await expect(pool.query(release)).resolves.toMatchObject({ rowCount: 1 })
}

describe.skipIf(!serverUrl)('booking domain operations migration', () => {
  const replay = useMigrationReplay(serverUrl as string, migration)

  it(
    'keeps pending, staged active and purged claims without granting issuance',
    async () => {
      const upgraded = await replay.predecessor.clone(undefined, { migrate: false })
      let fresh: TestDatabase | undefined
      try {
        const { pool } = upgraded
        await seed(pool)
        const snapshot = () =>
          pool.query(`SELECT to_jsonb(d)-'cleanup_completed_at' AS claim,
        to_jsonb(o) AS owner FROM booking_domains d LEFT JOIN auth.organization o ON o.id=d.organization_id ORDER BY d.id`)
        const before = await snapshot()
        expect(before.rows).toHaveLength(3)
        await copyFile(join(migrationsDir, migration), join(replay.directory, migration))
        await expect(runMigrations(pool, replay.directory)).resolves.toEqual([migration])
        fresh = await createTestDatabase(serverUrl as string, undefined, { migrate: false })
        expect((await runMigrations(fresh.pool, replay.directory)).at(-1)).toBe(migration)
        expect(await snapshotSchema(pool)).toEqual(await snapshotSchema(fresh.pool))
        for (const database of [pool, fresh.pool]) {
          await expect(
            database.query(`SELECT FROM booking_domain_issuance UNION ALL
          SELECT FROM booking_domain_quotas UNION ALL SELECT FROM booking_domains WHERE cleanup_completed_at IS NOT NULL`),
          ).resolves.toMatchObject({ rowCount: 0 })
          await expect(runMigrations(database, replay.directory)).resolves.toEqual([])
        }
        expect((await snapshot()).rows).toEqual(before.rows)
      } finally {
        await Promise.all([upgraded.drop(), fresh?.drop()])
      }
    },
    MIGRATION_REPLAY_TIMEOUT,
  )

  it(
    'fails an assertion when any operational protection is dropped',
    async () => {
      const report = await checkConstraintCoverage({
        serverUrl: serverUrl as string,
        migration,
        predecessorTemplate: replay.predecessor,
        assertions: assertProtections,
        concurrency: 2,
      })
      expect(report.problems).toEqual([])
    },
    MIGRATION_COVERAGE_TIMEOUT,
  )
})
