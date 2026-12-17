import { sql } from 'kysely'
import type { Db } from './index.ts'

/** Storage only. The database chooses the UTC minute at the start of the statement. */
export async function countOrganizationApiRequest(db: Db, organizationId: string) {
  const { rows } = await sql<{ request_count: number; expires_at: Date; retry_seconds: number }>`
    INSERT INTO organization_api_minute_counters (organization_id)
    VALUES (${organizationId})
    ON CONFLICT (organization_id, minute_start) DO UPDATE
    SET request_count = organization_api_minute_counters.request_count + 1
    RETURNING request_count, expires_at,
      ceil(extract(epoch FROM expires_at - statement_timestamp()))::integer AS retry_seconds
  `.execute(db)
  if (!rows[0]) throw new Error('API minute increment returned no row')
  return rows[0]
}

/** Bound each cleanup pass and leave a concurrent increment or sweep alone. */
export async function purgeExpiredApiMinutes(db: Db) {
  const result = await sql`
    WITH expired AS (
      SELECT organization_id, minute_start FROM organization_api_minute_counters
      WHERE expires_at <= statement_timestamp()
      ORDER BY expires_at
      LIMIT 1000 FOR UPDATE SKIP LOCKED
    )
    DELETE FROM organization_api_minute_counters c USING expired e
    WHERE (c.organization_id, c.minute_start) = (e.organization_id, e.minute_start)
  `.execute(db)
  return Number(result.numAffectedRows ?? 0)
}
