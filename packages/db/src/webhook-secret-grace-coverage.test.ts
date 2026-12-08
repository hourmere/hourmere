import { randomUUID } from 'node:crypto'
import { copyFile } from 'node:fs/promises'
import { join } from 'node:path'
import type pg from 'pg'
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
const migration = '0206_webhook_secret_grace.sql'
const createdAt = '2026-11-03T12:00:00.123456Z'
const expiresAt = '2026-11-04T12:00:00.123456Z'
const previousCiphertext = Buffer.from('synthetic previous ciphertext')

async function seedEndpoint(pool: pg.Pool) {
  const organizationId = randomUUID()
  const webhookId = randomUUID()
  await expect(
    pool.query(
      `INSERT INTO auth.organization (id, name, slug, "createdAt")
       VALUES ($1, 'Webhook upgrade team', $2, $3)`,
      [organizationId, `webhook-rotation-${organizationId}`, createdAt],
    ),
  ).resolves.toMatchObject({ rowCount: 1 })
  await expect(
    pool.query(
      `INSERT INTO webhooks (id, organization_id, url, events, secret_ciphertext, created_at, updated_at)
       VALUES ($1, $2, 'https://hooks.example.test/bookings',
               ARRAY['booking.created', 'booking.cancelled'], $3, $4, $4)`,
      [webhookId, organizationId, Buffer.from('synthetic current ciphertext'), createdAt],
    ),
  ).resolves.toMatchObject({ rowCount: 1 })
  return { organizationId, webhookId }
}

async function seedPredecessor(pool: pg.Pool) {
  const { organizationId, webhookId } = await seedEndpoint(pool)
  const bookingId = randomUUID()
  const eventId = randomUUID()
  await pool.query(
    `INSERT INTO webhooks (organization_id, destination_kind, url, url_ciphertext, events,
                           secret_ciphertext, is_active, pause_reason, created_at, updated_at)
     VALUES ($1, 'slack', 'https://hooks.slack.com/services/••••', $2, ARRAY['booking.created'],
             $3, false, 'url_rejected', $4, $4)`,
    [organizationId, Buffer.from('synthetic Slack URL ciphertext'), Buffer.alloc(0), createdAt],
  )
  await pool.query(
    `INSERT INTO bookings (id, organization_id, title, start_at, end_at, source, created_at)
     VALUES ($1, $2, 'Synthetic booking', '2026-11-05T09:00Z', '2026-11-05T09:30Z', 'web', $3)`,
    [bookingId, organizationId, createdAt],
  )
  await pool.query(
    `INSERT INTO webhook_deliveries (webhook_id, organization_id, booking_id, event_id, event_type,
                                    payload, attempts, http_status, last_error, created_at, last_attempt_at)
     VALUES ($1, $2, $3, $4, 'booking.created', $5, 2, 503, 'http_error', $6, $6)`,
    [
      webhookId,
      organizationId,
      bookingId,
      eventId,
      JSON.stringify({ id: eventId, type: 'booking.created', data: { bookingId } }),
      createdAt,
    ],
  )
  return webhookId
}

async function endpointAndDeliveryRows(pool: pg.Pool) {
  // PostgreSQL JSON preserves microsecond timestamps; tuple identities also detect rewrites.
  return (
    await pool.query(`SELECT 'endpoint' AS kind, to_jsonb(w)::text AS row, xmin::text, ctid::text
      FROM webhooks w UNION ALL
      SELECT 'delivery', to_jsonb(d)::text, xmin::text, ctid::text
      FROM webhook_deliveries d ORDER BY kind, row`)
  ).rows
}

const insertGrace = 'INSERT INTO webhook_secret_graces VALUES ($1, $2, $3)'

async function assertGraceStorage(pool: pg.Pool) {
  const { webhookId } = await seedEndpoint(pool)
  const insert = (id: string, ciphertext: Buffer | null, expiry: string | null) =>
    pool.query(insertGrace, [id, ciphertext, expiry])
  await expect(insert(webhookId, null, expiresAt)).rejects.toMatchObject({
    code: '23502',
    column: 'previous_secret_ciphertext',
  })
  await expect(insert(webhookId, previousCiphertext, null)).rejects.toMatchObject({
    code: '23502',
    column: 'expires_at',
  })
  await expect(insert(randomUUID(), previousCiphertext, expiresAt)).rejects.toMatchObject({
    code: '23503',
    constraint: 'webhook_secret_graces_webhook_id_fkey',
  })
  await expect(insert(webhookId, previousCiphertext, expiresAt)).resolves.toMatchObject({
    rowCount: 1,
  })
  await expect(insert(webhookId, previousCiphertext, expiresAt)).rejects.toMatchObject({
    code: '23505',
    constraint: 'webhook_secret_graces_pkey',
  })
  await expect(
    pool.query('DELETE FROM webhooks WHERE id = $1', [webhookId]),
  ).resolves.toMatchObject({ rowCount: 1 })
  await expect(
    pool.query('SELECT webhook_id FROM webhook_secret_graces WHERE webhook_id = $1', [webhookId]),
  ).resolves.toMatchObject({ rows: [] })

  await expect(
    pool.query(`SELECT pg_get_indexdef(indexrelid, 1, true) AS leading,
        pg_get_indexdef(indexrelid, 2, true) AS tie_breaker, indisvalid
      FROM pg_index WHERE indexrelid = to_regclass('public.webhook_secret_graces_expiry_idx')`),
  ).resolves.toMatchObject({
    rows: [{ leading: 'expires_at', tie_breaker: 'webhook_id', indisvalid: true }],
  })
}

describe.skipIf(!serverUrl)('webhook secret grace migration', () => {
  const replay = useMigrationReplay(serverUrl as string, migration)

  it(
    'keeps existing signed and Slack destinations and deliveries through upgrade and no-op rerun',
    async () => {
      const { directory, predecessor } = replay
      const upgraded = await predecessor.clone(undefined, { migrate: false })
      let fresh: TestDatabase | undefined
      try {
        const webhookId = await seedPredecessor(upgraded.pool)
        const before = await endpointAndDeliveryRows(upgraded.pool)
        expect(before).toHaveLength(3)
        await copyFile(join(migrationsDir, migration), join(directory, migration))
        expect(await runMigrations(upgraded.pool, directory)).toEqual([migration])
        expect(await endpointAndDeliveryRows(upgraded.pool)).toEqual(before)
        await expect(
          upgraded.pool.query('SELECT webhook_id FROM webhook_secret_graces'),
        ).resolves.toMatchObject({ rows: [] })

        fresh = await createTestDatabase(serverUrl as string, undefined, { migrate: false })
        expect((await runMigrations(fresh.pool, directory)).at(-1)).toBe(migration)
        expect(await snapshotSchema(fresh.pool)).toEqual(await snapshotSchema(upgraded.pool))

        await upgraded.pool.query(insertGrace, [webhookId, previousCiphertext, expiresAt])
        expect(await runMigrations(upgraded.pool, directory)).toEqual([])
        expect(await runMigrations(fresh.pool, directory)).toEqual([])
        expect(await endpointAndDeliveryRows(upgraded.pool)).toEqual(before)
        await expect(
          upgraded.pool.query('SELECT webhook_id FROM webhook_secret_graces'),
        ).resolves.toMatchObject({ rows: [{ webhook_id: webhookId }] })
      } finally {
        await Promise.all([fresh?.drop(), upgraded.drop()])
      }
    },
    MIGRATION_REPLAY_TIMEOUT,
  )

  it(
    'fails a storage assertion when any migration object is dropped',
    async () => {
      const report = await checkConstraintCoverage({
        serverUrl: serverUrl as string,
        migration,
        predecessorTemplate: replay.predecessor,
        assertions: assertGraceStorage,
      })
      expect(report.problems).toEqual([])
      expect(report.results.map(({ status }) => status)).toEqual(Array(5).fill('covered'))
    },
    MIGRATION_COVERAGE_TIMEOUT,
  )
})
