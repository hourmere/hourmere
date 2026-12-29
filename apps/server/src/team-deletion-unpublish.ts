import { type Database, setRoutingTargetHealth } from '@hourmere/db'
import { sql, type Transaction } from 'kysely'
import { discardDeletionDispatch } from './deletion-dispatch.ts'

type Trx = Transaction<Database>

export async function unpublishTeam(
  trx: Trx,
  organizationId: string,
  generation: string,
  at: Date,
) {
  await unpublishConfiguration(trx, organizationId, generation, at)
  await trx
    .insertInto('deletion_work')
    .values({
      generation,
      kind: 'team_unpublished',
      target_id: organizationId,
      completed_at: at,
    })
    .execute()
  await discardDeletionDispatch(trx, { generation, organizationId, userId: null })
}

/** Only an account request follows host assignments into other spaces. */
export async function unpublishConfiguration(
  trx: Trx,
  organizationId: string | null,
  generation: string,
  at: Date,
  userId: string | null = null,
) {
  const { rows: events } = await sql<{ id: string; organization_id: string }>`
   SELECT e.id,e.organization_id FROM event_types e
   WHERE e.deleted_at IS NULL AND (e.organization_id=${organizationId}::uuid OR e.owner_user_id=${userId}
    OR EXISTS (SELECT FROM event_type_hosts h WHERE h.event_type_id=e.id AND h.user_id=${userId}))
   ORDER BY e.id FOR UPDATE`.execute(trx)
  const ids = events.map((e) => e.id)
  await sql`UPDATE event_types SET is_active=false,updated_at=${at} WHERE id=ANY(${ids}::uuid[]) AND is_active`.execute(
    trx,
  )
  for (const org of new Set(events.map((e) => e.organization_id))) {
    await setRoutingTargetHealth(
      trx,
      org,
      events
        .filter((e) => e.organization_id === org)
        .map((e) => ({ eventTypeId: e.id, health: 'unavailable' })),
      at,
    )
  }
  await sql`UPDATE one_time_booking_links SET state='revoked',revoked_at=${at}
   WHERE state='active' AND (organization_id=${organizationId}::uuid OR event_type_id=ANY(${ids}::uuid[]))`.execute(
    trx,
  )
  await sql`INSERT INTO deletion_work(generation,kind,target_id,completed_at)
   SELECT ${generation},'poll_disabled',id::text,${at} FROM meeting_polls WHERE organization_id=${organizationId}::uuid OR event_type_id=ANY(${ids}::uuid[])`.execute(
    trx,
  )
  if (!organizationId) return
  await trx
    .updateTable('routing_forms')
    .set({ enabled: false })
    .where('organization_id', '=', organizationId)
    .where('enabled', '=', true)
    .execute()
  await trx
    .updateTable('workflow_definitions')
    .set({ enabled: false })
    .where('organization_id', '=', organizationId)
    .where('enabled', '=', true)
    .execute()
  await trx
    .updateTable('webhooks')
    .set({ is_active: false })
    .where('organization_id', '=', organizationId)
    .where('is_active', '=', true)
    .execute()
}
