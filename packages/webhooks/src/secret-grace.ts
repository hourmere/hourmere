import type { Db } from '@hourmere/db'
import { type AuditEvent, writeAuditEvent } from '@hourmere/db/audit'
import { defineJob } from '@hourmere/jobs'
import { sql } from 'kysely'
import { z } from 'zod'

type Attribution = Pick<AuditEvent, 'actor' | 'credential' | 'requestId'>

const expiryActor: Attribution = {
  actor: { type: 'system', id: 'webhook-secret-grace-cleanup' },
  credential: { type: 'none' },
}

export async function auditWebhookSecretGrace(
  trx: Db,
  action: 'webhook.secret_grace_started' | 'webhook.secret_grace_ended',
  endpoint: { id: string; organization_id: string },
  attribution: Attribution,
) {
  await writeAuditEvent(trx, {
    ...attribution,
    action,
    organizationId: endpoint.organization_id,
    targetType: 'webhook',
    targetId: endpoint.id,
  })
}

/** The caller holds the endpoint lock. Conditional deletion also serializes concurrent sends. */
export async function clearWebhookSecretGrace(
  trx: Db,
  endpoint: { id: string; organization_id: string },
  attribution: Attribution,
  expiredBefore?: Date,
) {
  let deletion = trx.deleteFrom('webhook_secret_graces').where('webhook_id', '=', endpoint.id)
  if (expiredBefore) deletion = deletion.where('expires_at', '<=', expiredBefore)
  const deleted = await deletion.returning('webhook_id').executeTakeFirst()
  if (deleted)
    await auditWebhookSecretGrace(trx, 'webhook.secret_grace_ended', endpoint, attribution)
}

/** A sender holds SHARE on the endpoint through transport, fencing rotation and revocation. */
export async function previousWebhookCiphertext(
  trx: Db,
  endpoint: { id: string; organization_id: string },
  attemptAt: Temporal.Instant,
): Promise<Buffer | null> {
  const now = new Date(attemptAt.epochMilliseconds)
  const grace = await trx
    .selectFrom('webhook_secret_graces')
    .select('expires_at')
    .where('webhook_id', '=', endpoint.id)
    .executeTakeFirst()
  if (!grace) return null
  if (grace.expires_at.getTime() > now.getTime()) {
    // Another sender may have reached expiry since our read. Lock the row
    // before opening the ciphertext so deletion cannot overtake transport.
    const current = await trx
      .selectFrom('webhook_secret_graces')
      .select('previous_secret_ciphertext')
      .where('webhook_id', '=', endpoint.id)
      .forShare()
      .executeTakeFirst()
    return current?.previous_secret_ciphertext ?? null
  }
  await clearWebhookSecretGrace(trx, endpoint, expiryActor, now)
  return null
}

export function webhookSecretGraceCleanupJob(db: Db, now = () => Temporal.Now.instant()) {
  return defineJob({
    name: 'webhook-secret-grace-cleanup',
    payload: z.strictObject({}),
    policy: 'exclusive',
    schedule: { cron: '* * * * *', payload: {} },
    expireInSeconds: 30,
    handler: async (_, { signal }) => {
      if (signal.aborted) return
      const cutoff = new Date(now().epochMilliseconds)
      await db.transaction().execute(async (trx) => {
        // Follow the same endpoint -> grace lock order as rotation. Skip sends in flight.
        const expired = await sql<{ id: string; organization_id: string }>`
          WITH candidates AS (
            SELECT w.id, w.organization_id
            FROM webhook_secret_graces g JOIN webhooks w ON w.id = g.webhook_id
            WHERE g.expires_at <= ${cutoff}
            ORDER BY g.expires_at, g.webhook_id
            LIMIT 500 FOR NO KEY UPDATE OF w SKIP LOCKED
          )
          DELETE FROM webhook_secret_graces g USING candidates c
          WHERE g.webhook_id = c.id AND g.expires_at <= ${cutoff}
          RETURNING c.id, c.organization_id
        `.execute(trx)
        for (const endpoint of expired.rows)
          await auditWebhookSecretGrace(trx, 'webhook.secret_grace_ended', endpoint, expiryActor)
      })
    },
  })
}
