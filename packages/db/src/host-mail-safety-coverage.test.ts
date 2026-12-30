import { randomBytes, randomUUID } from 'node:crypto'
import { copyFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Pool } from 'pg'
import { describe, expect, it } from 'vitest'
import { purgeHostMailEvidence } from './host-mail-retention.ts'
import { createDb } from './index.ts'
import { migrationsDir, runMigrations } from './migrate.ts'
import { checkConstraintCoverage } from './testing/constraint-coverage.ts'
import {
  MIGRATION_COVERAGE_TIMEOUT,
  MIGRATION_REPLAY_TIMEOUT,
  useMigrationReplay,
} from './testing/migration-replay.ts'
import { createTestDatabase, type TestDatabase } from './testing.ts'
import { snapshotSchema } from './upgrade-schema-snapshot.ts'
import { executionFixture } from './workflow-storage-execution-protections.ts'
import {
  accepted,
  committed,
  revisionContent,
  untilBlocked,
} from './workflow-storage-protections.ts'

const serverUrl = process.env.DATABASE_URL
const migration = '0222_host_mail_safety.sql'
const digest = () => randomBytes(32)
type Row = Record<string, unknown>

// Exercise each column with an otherwise valid write, before inserting the
// control row. In particular, NULL components must never bypass composite FKs.
function writes(pool: Pool, table: string, row: Row) {
  const insert = (changes: Row = {}) => {
    const values = { ...row, ...changes }
    const columns = Object.keys(values)
    return pool.query(
      `INSERT INTO host_mail_${table} (${columns.join(',')}) VALUES (${columns.map((_, i) => `$${i + 1}`).join(',')}) RETURNING *`,
      Object.values(values),
    )
  }
  return {
    valid: (changes?: Row) => accepted(insert(changes), table),
    invalid: async (changes: Row, code = '23514', constraint?: string) =>
      expect(insert(changes), `${table}: ${Object.keys(changes)}`).rejects.toMatchObject({
        code,
        ...(constraint ? { constraint } : {}),
      }),
    required: async (...columns: string[]) => {
      for (const column of columns)
        await expect(insert({ [column]: null }), `${table}.${column}`).rejects.toMatchObject({
          code: '23502',
          column,
        })
    },
  }
}

async function protections(pool: Pool) {
  const f = await executionFixture(pool)
  const c = await f.capture()
  const organization_id = f.team
  const scope_id = randomUUID()
  const mailbox_hash = digest()
  const other = randomUUID()
  const scope = writes(pool, 'scopes', { id: scope_id, organization_id })
  await scope.required('suspended', 'pilot_approved', 'generation', 'changed_at')
  await scope.invalid({ generation: 0 })
  await scope.invalid({ changed_at: 'infinity' })
  await scope.invalid({ organization_id: null, pilot_approved: true })
  await scope.invalid({ organization_id: randomUUID() }, '23503')
  await scope.invalid({ organization_id: null }, '23505')
  expect((await scope.valid()).rows).toMatchObject([
    { suspended: false, pilot_approved: false, generation: 1 },
  ])
  for (const id of [null, organization_id]) {
    await expect(
      pool.query('DELETE FROM host_mail_scopes WHERE organization_id IS NOT DISTINCT FROM $1', [
        id,
      ]),
    ).rejects.toMatchObject({ code: '23514' })
  }
  await scope.invalid({ organization_id: f.otherTeam }, '23505', 'host_mail_scopes_pkey')
  await scope.valid({ organization_id: f.otherTeam, id: other })
  await expect(pool.query('UPDATE host_mail_scopes SET suspended=true')).rejects.toMatchObject({
    code: '23514',
  })
  await expect(
    pool.query(
      'UPDATE host_mail_scopes SET pilot_approved=true, generation=generation+1 WHERE id=$1',
      [scope_id],
    ),
  ).resolves.toMatchObject({ rowCount: 1 })

  const revision = { organization_id, workflow_id: c.workflow, revision: 1 }
  const approval = {
    activation_id: randomUUID(),
    instance_generation: 1,
    organization_generation: 2,
  }
  const provenance = writes(pool, 'provenance', {
    ...revision,
    ...approval,
    author_user_id: f.owner,
    activator_user_id: f.owner,
    activated_at: new Date(),
  })
  await provenance.required('author_user_id')
  await provenance.invalid({ activator_user_id: null })
  await provenance.invalid({ instance_generation: 0 })
  await provenance.invalid({ author_user_id: randomUUID() }, '23503')
  await provenance.invalid({ activator_user_id: randomUUID() }, '23503')
  await provenance.invalid({ organization_id: f.otherTeam }, '23503')
  await provenance.valid()
  await provenance.invalid({ activation_id: randomUUID() }, '23505', 'host_mail_provenance_pkey')
  await provenance.invalid({ workflow_id: await f.workflow() }, '23505')
  await expect(
    pool.query('UPDATE host_mail_provenance SET author_user_id=gen_random_uuid()'),
  ).rejects.toMatchObject({ code: '23514' })

  const capture = writes(pool, 'captures', {
    ...revision,
    ...approval,
    enrollment_id: c.enrollment,
    booking_id: c.booking,
  })
  await capture.required(
    'organization_id',
    'booking_id',
    'workflow_id',
    'revision',
    'activation_id',
    'instance_generation',
    'organization_generation',
  )
  await capture.invalid({ booking_id: await f.booking() }, '23503', 'host_mail_enrollment')
  await capture.invalid({ workflow_id: await f.workflow() }, '23503', 'host_mail_revision')
  await capture.invalid({ organization_generation: 1 })
  await capture.valid()
  await capture.invalid({}, '23505')
  await accepted(pool.query('UPDATE host_mail_provenance SET activation_id=gen_random_uuid()'))
  expect((await accepted(pool.query('SELECT activation_id FROM host_mail_captures'))).rows).toEqual(
    [{ activation_id: approval.activation_id }],
  )
  await expect(
    pool.query('UPDATE host_mail_captures SET activation_id=gen_random_uuid()'),
  ).rejects.toMatchObject({ code: '23514' })

  const block = writes(pool, 'blocks', { organization_id, mailbox_hash })
  await block.required('blocked_at')
  await block.invalid({ blocked_at: 'infinity' })
  await block.invalid({ mailbox_hash: digest().subarray(1) })
  await block.invalid({ organization_id: randomUUID() }, '23503')
  await block.valid()
  await block.valid({ organization_id: f.otherTeam })
  await block.invalid({}, '23505')
  const chain = writes(pool, 'chain_counts', {
    organization_id,
    root_booking_id: c.booking,
    mailbox_hash,
  })
  await chain.required('organization_id', 'mailbox_hash', 'deliveries')
  await chain.invalid({ organization_id: f.otherTeam }, '23503')
  await chain.invalid({ mailbox_hash: Buffer.alloc(31) })
  await chain.invalid({ deliveries: 3 })
  expect((await chain.valid()).rows).toMatchObject([{ deliveries: 1 }])
  await chain.invalid({}, '23505')
  await accepted(pool.query('UPDATE host_mail_chain_counts SET deliveries=2'))
  await expect(pool.query('UPDATE host_mail_chain_counts SET deliveries=1')).rejects.toMatchObject({
    code: '23514',
  })

  const delivery = { scope_id, claim_id: c.claim }
  const charge = writes(pool, 'charges', {
    ...delivery,
    organization_id,
    mailbox_hash,
    author_hash: digest(),
    activator_hash: digest(),
  })
  await charge.required('scope_id', 'mailbox_hash', 'author_hash', 'activator_hash', 'charged_at')
  for (const column of ['author_hash', 'activator_hash', 'mailbox_hash'])
    await charge.invalid({ [column]: Buffer.alloc(31) })
  await charge.invalid({ charged_at: 'infinity' })
  await charge.invalid({ scope_id: other }, '23503')
  await charge.invalid({ organization_id: f.otherTeam, scope_id: other })
  await charge.valid()
  await charge.invalid({}, '23505', 'host_mail_charges_pkey')
  await expect(
    pool.query('UPDATE host_mail_charges SET organization_id=NULL'),
  ).rejects.toMatchObject({ code: '23514' })

  const token = writes(pool, 'tokens', {
    ...delivery,
    purpose: 'unsubscribe',
    token_hash: digest(),
  })
  await token.required('scope_id', 'claim_id', 'issued_at', 'purpose')
  await token.invalid({ purpose: 'other' })
  await token.invalid({ token_hash: Buffer.alloc(33) })
  await token.invalid({ scope_id: other }, '23503')
  await token.invalid({ issued_at: 'infinity' })
  await token.invalid({ used_at: 'infinity' })
  await token.valid()
  await token.invalid({ purpose: 'report' }, '23505')
  await token.invalid({ token_hash: digest() }, '23505')
  await token.valid({ purpose: 'report', token_hash: digest() })
  const report = writes(pool, 'reports', delivery)
  await report.required('reported_at')
  await report.invalid({ reported_at: 'infinity' })
  await report.invalid({ scope_id: other }, '23503')
  await report.valid()
  await report.invalid({}, '23505')

  const attempt_id = randomUUID()
  const correlation_hash = digest()
  const attempt = writes(pool, 'attempts', { ...delivery, id: attempt_id, correlation_hash })
  await attempt.required('scope_id', 'claim_id', 'outcome', 'attempted_at')
  await attempt.invalid({ outcome: 'unreviewed' })
  await attempt.invalid({ correlation_hash: Buffer.alloc(30) })
  await attempt.invalid({ scope_id: other }, '23503')
  await attempt.invalid({ attempted_at: '-infinity' })
  await attempt.valid()
  await attempt.invalid({ id: randomUUID() }, '23505')
  await attempt.invalid({ correlation_hash: digest() }, '23505')
  const provider_event_id = randomUUID()
  await accepted(
    pool.query(
      `INSERT INTO mail_feedback_events(provider_event_id,event_type,recipient_hash,occurred_at)
    VALUES ($1,'complaint',$2,now())`,
      [provider_event_id, digest()],
    ),
  )
  const feedback = writes(pool, 'feedback', { provider_event_id, correlation_hash })
  await feedback.required('received_at')
  await feedback.invalid({ received_at: 'infinity' })
  await feedback.invalid({ correlation_hash: Buffer.alloc(31) })
  await feedback.invalid({ attempt_id })
  await feedback.invalid({ provider_event_id: randomUUID() }, '23503')
  await feedback.invalid({ attempt_id, scope_id: other }, '23503')
  await feedback.invalid({ attempt_id, scope_id, correlation_hash: digest() }, '23503')
  await feedback.valid()
  await accepted(
    pool.query('UPDATE host_mail_feedback SET attempt_id=$1,scope_id=$2', [attempt_id, scope_id]),
  )
  await feedback.invalid({}, '23505')

  const journal = writes(pool, 'journal', { scope_id, id: randomUUID(), event: 'suspend' })
  await journal.required('scope_id', 'actor', 'event', 'occurred_at')
  for (const change of [
    { actor: 'user@example.test' },
    { event: 'unsupported' },
    { reason: 'mail@example.test' },
    { generation: 0 },
    { affected: -1 },
    { occurred_at: 'infinity' },
  ])
    await journal.invalid(change)
  await journal.valid()
  await journal.invalid({}, '23505')
  await expect(pool.query("UPDATE host_mail_journal SET event='resume'")).rejects.toMatchObject({
    code: '23514',
  })
  await expect(pool.query('DELETE FROM host_mail_journal')).rejects.toMatchObject({ code: '23514' })

  await accepted(pool.query('DELETE FROM auth.organization WHERE id=$1', [organization_id]))
  await expect(pool.query('SELECT FROM host_mail_tokens')).resolves.toMatchObject({ rowCount: 0 })
  await expect(
    pool.query('SELECT organization_id,mailbox_hash FROM host_mail_charges'),
  ).resolves.toMatchObject({ rows: [{ organization_id: null, mailbox_hash }] })
  await expect(pool.query('SELECT organization_id FROM host_mail_blocks')).resolves.toMatchObject({
    rows: [{ organization_id: f.otherTeam }],
  })
  const indexes = [
    'activator_window',
    'activators',
    'attempt_claim',
    'attempt_cohort',
    'attempt_expiry',
    'author_window',
    'authors',
    'captured_revision',
    'chains_by_org',
    'charge_expiry',
    'feedback_attempt',
    'feedback_expiry',
    'feedback_pending',
    'journal_expiry',
    'journal_history',
    'mailbox_window',
    'org_window',
    'report_expiry',
    'report_window',
    'token_expiry',
  ]
  await expect(
    pool.query("SELECT FROM pg_indexes WHERE schemaname='public' AND indexname=ANY($1)", [
      indexes.map((name) => `host_mail_${name}`),
    ]),
  ).resolves.toMatchObject({ rowCount: indexes.length })
}

describe.skipIf(!serverUrl)('Cloud host mail storage', () => {
  const replay = useMigrationReplay(serverUrl as string, migration)
  it(
    'upgrades populated workflows without inheriting approvals and matches a fresh install',
    async () => {
      const upgraded = await replay.predecessor.clone(undefined, { migrate: false })
      let fresh: TestDatabase | undefined
      try {
        const { pool } = upgraded
        const f = await executionFixture(pool)
        const c = await f.capture()
        await committed(pool, async (client) => {
          await client.query(
            "INSERT INTO organization_entitlements(organization_id,plan) VALUES ($1,'team')",
            [c.organization],
          )
          await client.query(
            'INSERT INTO workflow_revisions(organization_id,workflow_id,revision,definition) VALUES ($1,$2,2,$3)',
            [
              c.organization,
              c.workflow,
              revisionContent({
                actions: [
                  {
                    type: 'email',
                    recipients: ['booker'],
                    content: { en: { subject: 'Hello', body: 'Saved before upgrade' } },
                  },
                ],
              }),
            ],
          )
        })
        const snapshot = () =>
          pool.query(`SELECT to_jsonb(w) AS workflow, to_jsonb(r) AS revision,
      to_jsonb(e) AS enrollment, to_jsonb(c) AS claim, to_jsonb(p) AS plan
      FROM workflow_definitions w JOIN workflow_revisions r ON w.id=r.workflow_id
      JOIN workflow_enrollments e ON e.workflow_id=w.id JOIN workflow_recipient_claims c ON c.booking_id=e.booking_id
      JOIN organization_entitlements p ON p.organization_id=w.organization_id ORDER BY r.revision`)
        const before = (await snapshot()).rows
        expect(before).toHaveLength(2)
        await copyFile(join(migrationsDir, migration), join(replay.directory, migration))
        expect(await runMigrations(pool, replay.directory)).toEqual([migration])
        fresh = await createTestDatabase(serverUrl as string, undefined, { migrate: false })
        expect((await runMigrations(fresh.pool, replay.directory)).at(-1)).toBe(migration)
        expect(await snapshotSchema(pool)).toEqual(await snapshotSchema(fresh.pool))
        for (const db of [fresh.pool, pool]) {
          expect(await runMigrations(db, replay.directory)).toEqual([])
          expect(
            (
              await db.query(
                'SELECT organization_id,pilot_approved,generation FROM host_mail_scopes',
              )
            ).rows,
          ).toEqual([{ organization_id: null, pilot_approved: false, generation: 1 }])
          expect(
            (
              await db.query(
                'SELECT FROM host_mail_provenance UNION ALL SELECT FROM host_mail_captures',
              )
            ).rows,
          ).toEqual([])
        }
        expect((await snapshot()).rows).toEqual(before)
      } finally {
        await Promise.all([upgraded.drop(), fresh?.drop()])
      }
    },
    MIGRATION_REPLAY_TIMEOUT,
  )

  it('cannot recreate a pilot approval racing the team cascade', async () => {
    const owned = await createTestDatabase(serverUrl as string)
    try {
      const { pool } = owned
      const { team } = await executionFixture(pool)
      await pool.query(
        'INSERT INTO host_mail_scopes(organization_id, suspended) VALUES ($1,true)',
        [team],
      )
      const eraser = await pool.connect()
      const writer = await pool.connect()
      let approval: Promise<unknown> = Promise.resolve()
      try {
        const pid = (await writer.query('SELECT pg_backend_pid() AS pid')).rows[0].pid
        await eraser.query('BEGIN')
        await eraser.query('DELETE FROM auth.organization WHERE id=$1', [team])
        let settled = false
        approval = writer
          .query('INSERT INTO host_mail_scopes(organization_id,pilot_approved) VALUES ($1,true)', [
            team,
          ])
          .catch((error: unknown) => error)
          .finally(() => {
            settled = true
          })
        await untilBlocked(pool, pid, () => settled)
        await eraser.query('COMMIT')
        expect(await approval).toMatchObject({ code: '23503' })
        expect((await pool.query('SELECT organization_id FROM host_mail_scopes')).rows).toEqual([
          { organization_id: null },
        ])
      } finally {
        await eraser.query('ROLLBACK')
        await approval
        eraser.release()
        writer.release()
      }
    } finally {
      await owned.drop()
    }
  })

  it('retains live windows and permanent blocks, deleting expired evidence in bounded batches', async () => {
    const owned = await createTestDatabase(serverUrl as string)
    try {
      const { pool } = owned
      const db = createDb(pool)
      const f = await executionFixture(pool)
      const { claim, organization, booking } = await f.capture()
      const id = randomUUID()
      await pool.query('INSERT INTO host_mail_scopes(id,organization_id) VALUES ($1,$2)', [
        id,
        organization,
      ])
      await pool.query(
        'INSERT INTO host_mail_blocks(organization_id,mailbox_hash) VALUES ($1,$2)',
        [organization, digest()],
      )
      await pool.query(
        'INSERT INTO host_mail_chain_counts(organization_id,root_booking_id,mailbox_hash) VALUES ($1,$2,$3)',
        [organization, booking, digest()],
      )
      await pool.query(
        `INSERT INTO host_mail_charges(scope_id,organization_id,claim_id,mailbox_hash,author_hash,activator_hash,charged_at)
        VALUES ($1,$2,$3,$4,$5,$6,now()-interval '38 days')`,
        [id, organization, claim, digest(), digest(), digest()],
      )
      await pool.query(
        `INSERT INTO host_mail_tokens(token_hash,scope_id,claim_id,purpose,issued_at) VALUES
        ($1,$2,$3,'report',now()-interval '31 days'),($4,$2,$3,'unsubscribe',now()-interval '29 days')`,
        [digest(), id, claim, digest()],
      )
      await pool.query(
        `INSERT INTO host_mail_reports(scope_id,claim_id,reported_at) VALUES ($1,$2,now()-interval '38 days')`,
        [id, claim],
      )
      await pool.query(
        `INSERT INTO host_mail_attempts(scope_id,claim_id,attempted_at) VALUES ($1,$2,now()-interval '38 days')`,
        [id, claim],
      )
      await pool.query(
        `INSERT INTO host_mail_journal(scope_id,event,occurred_at)
        SELECT $1::uuid,'attempt',now()-interval '38 days' FROM generate_series(1,101)
        UNION ALL SELECT $1,'suspend',now()-interval '38 days'
        UNION ALL SELECT $1,'suspend',now()-interval '181 days'`,
        [id],
      )
      await purgeHostMailEvidence(db)
      expect(await db.selectFrom('host_mail_journal').select('event').execute()).toHaveLength(3)
      expect(await db.selectFrom('host_mail_tokens').select('purpose').execute()).toEqual([
        { purpose: 'unsubscribe' },
      ])
      expect(await db.selectFrom('host_mail_charges').select('claim_id').execute()).toEqual([
        { claim_id: claim },
      ])
      await pool.query("UPDATE host_mail_tokens SET issued_at=now()-interval '31 days'")
      await purgeHostMailEvidence(db)
      expect(await db.selectFrom('host_mail_journal').select('event').execute()).toEqual([
        { event: 'suspend' },
      ])
      expect(await db.selectFrom('host_mail_charges').select('claim_id').execute()).toEqual([])
      expect(
        await db.selectFrom('host_mail_blocks').select('organization_id').execute(),
      ).toHaveLength(1)
      expect(await db.selectFrom('host_mail_chain_counts').select('deliveries').execute()).toEqual([
        { deliveries: 1 },
      ])
    } finally {
      await owned.drop()
    }
  })

  it(
    'detects dropping any safety protection',
    async () => {
      const report = await checkConstraintCoverage({
        serverUrl: serverUrl as string,
        migration,
        predecessorTemplate: replay.predecessor,
        assertions: protections,
        allowList: {
          'constraint public.host_mail_attempts.host_mail_attempts_scope_id_id_correlation_hash_key':
            'Feedback FK target restates the unique attempt ID.',
          'constraint public.host_mail_charges.host_mail_charges_scope_id_claim_id_key':
            'Child FK target restates the unique claim ID.',
          'constraint public.host_mail_provenance.host_mail_provenance_pkey':
            'Capture FK target is necessary for the reference to the authored revision.',
          'constraint public.host_mail_scopes.host_mail_scopes_organization_id_id_key':
            'Charge FK target restates the unique scope ID.',
          'constraint public.host_mail_scopes.host_mail_scopes_pkey':
            'Token FK target names the opaque scope ID.',
        },
      })
      expect(report.problems).toEqual([])
    },
    MIGRATION_COVERAGE_TIMEOUT,
  )
})
