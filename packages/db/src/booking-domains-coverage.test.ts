import { randomUUID } from 'node:crypto'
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
const migration = '0220_booking_domains.sql'
const studio = '37b8862e-fca4-4da2-88c8-69ddfe17872c'
const academy = 'a15f0893-bbc1-4df9-9ec8-8695568d7abf'
const hostname = 'meet.river.example'

async function seed(pool: Pool) {
  await expect(
    pool.query(`
      INSERT INTO auth.organization (id, name, slug, "createdAt", metadata) VALUES
        ('${studio}', 'River Studio', 'river-studio', now(), '{"region":"west"}'),
        ('${academy}', 'Valley Academy', 'valley-academy', now(), NULL);
      INSERT INTO organization_entitlements (organization_id, plan, overrides)
        VALUES ('${studio}', 'team', '{"embed.maxOrigins":2}');
      INSERT INTO organization_embed_origins (organization_id, origins)
        VALUES ('${studio}', ARRAY['https://portal.river.example']);
      INSERT INTO sso_domains (organization_id, name, generation, challenge_digest,
        challenge_expires_at, claimed_at, verified_at, verification_expires_at)
        VALUES ('${academy}', '${hostname}', 2, repeat('f',64), now() + interval '1 hour',
          now(), now(), now() + interval '1 day');
    `),
  ).resolves.toBeDefined()
}

function pending(pool: Pool, owner: string, name = hostname) {
  return pool.query(
    `INSERT INTO booking_domains
      (organization_id, name, generation, challenge_digest, challenge_expires_at, next_check_at)
    VALUES ($1, $2, gen_random_uuid(), repeat('a',64), now() + interval '48 hours', now())
    RETURNING id, state, revision`,
    [owner, name],
  )
}

async function assertProtections(pool: Pool) {
  await seed(pool)
  for (const name of [
    'Meet.river.example',
    'river.example',
    'meet.river.example.',
    '*.river.example',
    'meet..example',
    '127.0.0.1',
    '-meet.river.example',
    'meet.river-.example',
    'meet.xn--river.example',
    '会面.river.example',
    `${'a'.repeat(64)}.river.example`,
    [63, 63, 63, 44].map((length) => 'a'.repeat(length)).join('.'),
  ]) {
    await expect(pending(pool, studio, name), name).rejects.toMatchObject({
      code: '23514',
      constraint: 'booking_domains_name',
    })
  }

  for (const column of ['name', 'state', 'generation', 'revision', 'next_check_at']) {
    const value = (key: string, expression: string) => (column === key ? 'NULL' : expression)
    await expect(
      pool.query(
        `INSERT INTO booking_domains (organization_id, name, state, generation, revision,
          next_check_at, challenge_digest, challenge_expires_at)
        VALUES ($1, ${value('name', "'meet.river.example'")}, ${value('state', 'DEFAULT')},
          ${value('generation', 'gen_random_uuid()')}, ${value('revision', 'DEFAULT')},
          ${value('next_check_at', 'now()')}, repeat('a',64), now()+interval '48 hours')`,
        [studio],
      ),
    ).rejects.toMatchObject({ code: '23502', column })
  }
  await expect(pending(pool, randomUUID())).rejects.toMatchObject({
    code: '23503',
    constraint: 'booking_domains_organization_id_fkey',
  })
  await expect(pending(pool, studio)).resolves.toMatchObject({
    rows: [{ id: expect.any(String), state: 'pending', revision: 1 }],
  })
  await expect(
    pool.query(
      `INSERT INTO booking_domains
      (id, organization_id, name, generation, challenge_digest, challenge_expires_at, next_check_at)
      SELECT id, $1, name, gen_random_uuid(), repeat('b',64), challenge_expires_at, next_check_at
      FROM booking_domains`,
      [academy],
    ),
  ).rejects.toMatchObject({ code: '23505', constraint: 'booking_domains_pkey' })
  await expect(pending(pool, studio, 'different.river.example')).rejects.toMatchObject({
    code: '23505',
    constraint: 'booking_domains_live_organization',
  })
  const update = (set: string) =>
    pool.query(`UPDATE booking_domains SET revision=revision+1, ${set} WHERE organization_id=$1`, [
      studio,
    ])
  for (const change of [
    'id=gen_random_uuid()',
    "name='other.river.example'",
    `organization_id='${academy}'`,
  ]) {
    await expect(update(change)).rejects.toMatchObject({ code: '23514' })
  }
  await expect(pool.query('UPDATE booking_domains SET revision=revision+2')).rejects.toMatchObject({
    code: '23514',
  })
  for (const [set, check] of [
    ['challenge_expires_at=NULL', 'state'],
    ['challenge_digest=NULL', 'proof'],
    ["challenge_digest='invalid', generation=gen_random_uuid()", 'proof'],
    ["next_check_at='infinity'", 'finite'],
    ["staged_digest=repeat('b',64)", 'staged'],
    ["last_check_outcome='failed'", 'observations'],
    ["last_check_outcome='invalid',last_checked_at=now()", 'observations'],
    ['tls_not_after=now()', 'observations'],
  ] as const) {
    await expect(update(set), set).rejects.toMatchObject({
      code: '23514',
      constraint: `booking_domains_${check}`,
    })
  }
  await expect(pending(pool, academy)).resolves.toMatchObject({ rowCount: 1 })
  const verify = (owner: string) =>
    pool.query(
      `UPDATE booking_domains SET state='verified', revision=revision+1,
          challenge_expires_at=NULL, generation_expires_at=now()+interval '365 days',
          proof_expires_at=now()+interval '24 hours',
          last_check_outcome='positive', last_checked_at=now()
        WHERE organization_id=$1`,
      [owner],
    )
  await expect(
    update(`state='verified',challenge_expires_at=NULL,
    generation_expires_at=now()+interval '365 days',proof_expires_at=now()+interval '24 hours',
    last_checked_at=now(),last_check_outcome='unknown'`),
  ).rejects.toMatchObject({ code: '23514' })
  await expect(verify(studio)).resolves.toMatchObject({ rowCount: 1 })
  for (const set of [
    "state='active'",
    "state='active',tls_checked_at=now(),tls_not_after=now()",
    "last_check_outcome='failed'",
  ]) {
    await expect(update(set)).rejects.toMatchObject({
      code: '23514',
      constraint: 'booking_domains_observations',
    })
  }
  for (const set of [
    "staged_generation=generation,staged_digest=repeat('b',64)",
    'staged_generation=gen_random_uuid(),staged_digest=challenge_digest',
    "staged_generation=gen_random_uuid(),staged_digest='bad'",
  ]) {
    await expect(
      update(`${set},staged_expires_at=now()+interval '48 hours'`),
    ).rejects.toMatchObject({
      code: '23514',
      constraint: 'booking_domains_staged',
    })
  }
  await expect(
    update(`state='retiring',retired_at=now()-interval '8 days',
    quarantine_until=now()-interval '1 day'`),
  ).rejects.toMatchObject({ code: '23514' })
  await expect(
    update(`last_checked_at=now(),last_check_outcome='unknown',
    proof_expires_at=now()+interval '24 hours'`),
  ).rejects.toMatchObject({ code: '23514' })
  await expect(
    update(`staged_generation=gen_random_uuid(),staged_digest=repeat('c',64),
    staged_expires_at=now()+interval '1 hour'`),
  ).resolves.toMatchObject({ rowCount: 1 })
  await expect(update("staged_expires_at=now()+interval '24 hours'")).rejects.toMatchObject({
    code: '23514',
  })
  await expect(update("staged_digest=repeat('d',64)")).rejects.toMatchObject({ code: '23514' })
  const conflict = { code: '23505', constraint: 'booking_domains_held_name' }
  await expect(verify(academy)).rejects.toMatchObject(conflict)
  await expect(
    pool.query(
      `WITH request AS (
      INSERT INTO deletion_requests(scope,subject_id,requested_by,requested_at,cancel_before,purge_before)
        VALUES ('organization',$1,'owner',now(),now()+interval '672 hours',now()+interval '720 hours')
        RETURNING scope,subject_id,generation
    ) INSERT INTO deletion_barriers SELECT * FROM request`,
      [studio],
    ),
  ).resolves.toMatchObject({ rowCount: 1 })
  await expect(
    pool.query('SELECT state FROM booking_domains WHERE organization_id=$1', [studio]),
  ).resolves.toMatchObject({ rows: [{ state: 'suspended' }] })
  await expect(verify(academy)).rejects.toMatchObject(conflict)
  await expect(
    pool.query("UPDATE deletion_requests SET state='purging' WHERE subject_id=$1", [studio]),
  ).resolves.toMatchObject({ rowCount: 1 })
  const remove = (owner: string) => pool.query('DELETE FROM auth.organization WHERE id=$1', [owner])
  await expect(remove(studio)).resolves.toMatchObject({ rowCount: 1 })
  await expect(verify(academy)).rejects.toMatchObject(conflict)
  await expect(remove(academy)).resolves.toMatchObject({ rowCount: 1 })
  await expect(
    pool.query('SELECT organization_id, state, name, challenge_digest FROM booking_domains'),
  ).resolves.toMatchObject({
    rows: [{ organization_id: null, state: 'retiring', name: hostname, challenge_digest: null }],
  })
  await expect(
    pool.query(`SELECT indexdef FROM pg_indexes WHERE schemaname = 'public'
      AND indexname = 'booking_domains_organization'`),
  ).resolves.toMatchObject({
    rows: [{ indexdef: expect.stringContaining('(organization_id)') }],
  })
  await expect(
    pool.query(`SELECT indexdef FROM pg_indexes WHERE schemaname = 'public'
      AND indexname = 'booking_domains_due'`),
  ).resolves.toMatchObject({ rows: [{ indexdef: expect.stringContaining('(next_check_at, id)') }] })
}

describe.skipIf(!serverUrl)('booking domain migration', () => {
  const replay = useMigrationReplay(serverUrl as string, migration)

  it(
    'preserves organization settings and SSO claims without granting a booking name',
    async () => {
      const upgraded = await replay.predecessor.clone(undefined, { migrate: false })
      let fresh: TestDatabase | undefined
      try {
        const { pool } = upgraded
        await seed(pool)
        const snapshot = () =>
          pool.query(`SELECT to_jsonb(o) AS organization, to_jsonb(e) AS entitlement,
              to_jsonb(b) AS embed, to_jsonb(s) AS sso
            FROM auth.organization o
            LEFT JOIN organization_entitlements e ON e.organization_id = o.id
            LEFT JOIN organization_embed_origins b ON b.organization_id = o.id
            LEFT JOIN sso_domains s ON s.organization_id = o.id ORDER BY o.id`)
        const before = await snapshot()
        expect(before.rows).toHaveLength(2)
        await copyFile(join(migrationsDir, migration), join(replay.directory, migration))
        await expect(runMigrations(pool, replay.directory)).resolves.toEqual([migration])
        fresh = await createTestDatabase(serverUrl as string, undefined, { migrate: false })
        expect((await runMigrations(fresh.pool, replay.directory)).at(-1)).toBe(migration)
        expect(await snapshotSchema(pool)).toEqual(await snapshotSchema(fresh.pool))
        for (const database of [pool, fresh.pool]) {
          await expect(database.query('SELECT FROM booking_domains')).resolves.toMatchObject({
            rowCount: 0,
          })
        }
        // The other team's verified SSO name neither reserves nor verifies a booking name.
        await expect(pending(pool, studio)).resolves.toMatchObject({ rows: [{ state: 'pending' }] })
        const claims = () => pool.query('SELECT to_jsonb(d) AS claim FROM booking_domains d')
        const { rows } = await claims()
        for (const database of [pool, fresh.pool]) {
          await expect(runMigrations(database, replay.directory)).resolves.toEqual([])
        }
        await expect(snapshot()).resolves.toMatchObject({ rows: before.rows })
        await expect(claims()).resolves.toMatchObject({ rows })
      } finally {
        await Promise.all([upgraded.drop(), fresh?.drop()])
      }
    },
    MIGRATION_REPLAY_TIMEOUT,
  )

  it(
    'fails an assertion when any booking domain protection is dropped',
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
