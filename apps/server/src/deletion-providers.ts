import type { Db } from '@hourmere/db'
import { sql } from 'kysely'
import { discardDeletionDispatch } from './deletion-dispatch.ts'

/**
 * Freeze only the disconnected owner's copies of the cancelled meetings.
 * Other hosts' normal cancellation jobs retain their own targets and credentials.
 * For a reschedule the calendar identity is the root, even if the last successful
 * write was an earlier occurrence in the chain. A shared slot survives partial exit.
 */
export async function disconnectDeletionProviders(
  trx: Db,
  input: {
    userId: string
    personalOrganizationId: string | null
    generation: string
    requestedAt: Date
  },
) {
  const { userId, generation } = input
  await discardDeletionDispatch(trx, {
    generation,
    userId,
    organizationId: input.personalOrganizationId,
  })

  // Drain connection-bound sync/writeback before reading event mappings. OAuth
  // completion is fenced by the caller's user lock and session revocation.
  await trx
    .selectFrom('calendar_connections')
    .select('id')
    .where('user_id', '=', userId)
    .orderBy('id')
    .forUpdate()
    .execute()
  await trx
    .selectFrom('conference_connections')
    .select('id')
    .where('user_id', '=', userId)
    .orderBy('id')
    .forUpdate()
    .execute()
  // The connection rows disappear at disconnection. Pin only internal IDs
  // for later queue and journal erasure, never provider IDs or credentials.
  await sql`
    INSERT INTO deletion_work(generation,kind,target_id,completed_at)
      SELECT ${generation},'audit_identifier',resource.id::text,clock_timestamp() FROM (
        SELECT id FROM calendar_connections WHERE user_id=${userId}
        UNION SELECT c.id FROM calendars c JOIN calendar_connections cc ON cc.id=c.connection_id WHERE cc.user_id=${userId}
        UNION SELECT id FROM conference_connections WHERE user_id=${userId}
      ) resource ON CONFLICT DO NOTHING`.execute(trx)
  await sql`
    WITH RECURSIVE chain AS (
      SELECT b.id,b.rescheduled_from_id,b.group_slot_id, b.id AS latest, 0 AS depth
      FROM deletion_work w JOIN bookings b ON b.id::text=w.target_id
      WHERE w.generation=${generation}::uuid AND w.kind='booking_cancelled' AND b.status='cancelled'
      UNION ALL
      SELECT b.id,b.rescheduled_from_id,c.group_slot_id,c.latest,c.depth+1
      FROM chain c JOIN bookings b ON b.id=c.rescheduled_from_id
    ) CYCLE id SET cyclic USING path,
    roots AS (
      SELECT c.id AS root,c.latest,c.depth+1 AS sequence FROM chain c
      WHERE NOT cyclic AND c.rescheduled_from_id IS NULL AND c.group_slot_id IS NULL
    ),
    slots AS (
      SELECT DISTINCT s.id AS root,s.count_revision AS sequence FROM group_slots s
      JOIN chain c ON c.group_slot_id=s.id WHERE s.active_seats=0 AND s.state<>'open'
    ),
    calendars_to_check AS (
      SELECT r.root,false AS grouped,r.sequence,t.calendar_id,NULL::text AS event,NULL::text AS etag
      FROM roots r JOIN booking_calendar_targets t ON t.root_booking_id=r.root AND t.user_id=${userId}
      UNION ALL
      SELECT r.root,false,r.sequence,e.calendar_id,e.external_event_id,e.etag
      FROM roots r JOIN chain c ON r.latest=c.latest JOIN booking_calendar_events e ON e.booking_id=c.id
      UNION ALL
      SELECT r.root,false,r.sequence,c.calendar_id,c.external_event_id,NULL FROM roots r
      JOIN booking_conferences c ON c.root_booking_id=r.root AND c.organizer_user_id=${userId}
      UNION ALL
      SELECT r.root,false,r.sequence,m.calendar_id,m.external_event_id,NULL FROM roots r
      JOIN booking_conference_mirrors m ON m.root_booking_id=r.root AND m.user_id=${userId}
      UNION ALL
      SELECT s.root,true,s.sequence,g.destination_calendar_id,e.external_event_id,e.etag
      FROM slots s JOIN group_slots g ON g.id=s.root LEFT JOIN group_slot_calendar_events e
        ON e.group_slot_id=g.id AND e.calendar_id=g.destination_calendar_id
      UNION ALL
      SELECT s.root,true,s.sequence,c.calendar_id,c.external_event_id,NULL
      FROM slots s JOIN group_slot_conferences c ON c.group_slot_id=s.root AND c.organizer_user_id=${userId}
    ),
    zoom AS (
      SELECT r.root,c.zoom_connection_id,c.zoom_meeting_id FROM roots r
      JOIN booking_conferences c ON c.root_booking_id=r.root
      WHERE c.organizer_user_id=${userId} AND c.provider='zoom' AND (c.create_started OR c.zoom_meeting_id IS NOT NULL)
      UNION ALL
      SELECT s.root,c.zoom_connection_id,c.zoom_meeting_id FROM slots s
      JOIN group_slot_conferences c ON c.group_slot_id=s.root
      WHERE c.organizer_user_id=${userId} AND c.provider='zoom' AND (c.create_started OR c.zoom_meeting_id IS NOT NULL)
    )
    INSERT INTO deletion_work(generation,kind,target_id,payload)
    (SELECT DISTINCT ON (t.root,c.id) ${generation}::uuid,'provider_cleanup',t.root::text||':'||c.id::text,
      jsonb_build_object('connection',cc.id,'provider',cc.provider,'root',t.root,
        'group',t.grouped,'sequence',t.sequence,'calendar',c.external_id,'event',t.event,'etag',t.etag)
    FROM calendars_to_check t JOIN calendars c ON c.id=t.calendar_id
      JOIN calendar_connections cc ON cc.id=c.connection_id AND cc.user_id=${userId}
    ORDER BY t.root,c.id,t.event NULLS LAST,t.etag NULLS LAST)
    UNION ALL
    SELECT ${generation}::uuid,'provider_cleanup',z.root::text||':zoom',
      jsonb_build_object('connection',z.zoom_connection_id,'provider','zoom','event',z.zoom_meeting_id)
    FROM zoom z
  `.execute(trx)

  // Only ciphertext, once per connection and only where a fixed target needs it.
  // These rows are inaccessible to normal calendar, sync and conference workers.
  await sql`
    INSERT INTO deletion_work(generation,kind,target_id,payload)
    SELECT ${generation},'provider_credential',c.id::text,
      jsonb_build_object('provider',c.provider,'owner',${userId}::text,
        'external',c.external,'encrypted',encode(c.credentials,'base64'))
    FROM (
      SELECT id,provider,external_account_id AS external,credentials FROM calendar_connections
        WHERE user_id=${userId} AND status='active'
      UNION ALL
      SELECT id,provider,external_user_id,credentials FROM conference_connections
        WHERE user_id=${userId} AND status='active' AND mode='meetings'
    ) c WHERE EXISTS (SELECT FROM deletion_work w WHERE w.generation=${generation}
      AND w.kind='provider_cleanup' AND w.payload->>'connection'=c.id::text)
  `.execute(trx)
  await sql`
    UPDATE deletion_work w SET completed_at=clock_timestamp(),
      payload=jsonb_build_object('provider',w.payload->>'provider','outcome','unresolved')
    WHERE w.generation=${generation} AND w.kind='provider_cleanup' AND NOT EXISTS (
      SELECT FROM deletion_work grant_row WHERE grant_row.generation=w.generation AND
        grant_row.kind='provider_credential' AND grant_row.target_id=w.payload->>'connection')
  `.execute(trx)

  await trx.deleteFrom('calendar_oauth_states').where('user_id', '=', userId).execute()
  await trx.deleteFrom('calendar_connections').where('user_id', '=', userId).execute()
  await trx.deleteFrom('conference_oauth_states').where('user_id', '=', userId).execute()
  await trx.deleteFrom('conference_token_operations').where('user_id', '=', userId).execute()
  await trx
    .updateTable('conference_connections')
    .set({
      credentials: null,
      operation_id: null,
      scopes: [],
      status: 'disconnected',
      last_error: null,
      external_user_id: null,
      account_email: null,
      display_name: null,
    })
    .where('user_id', '=', userId)
    .execute()
  // A pre-existing conference lease must not resume against a reconnected account.
  await sql`UPDATE booking_conferences SET state='failed',error_code='needs_reauth',lease_id=NULL,lease_until=NULL
    WHERE organizer_user_id=${userId} AND state='pending'`.execute(trx)
  await sql`UPDATE group_slot_conferences SET state='failed',error_code='needs_reauth',lease_id=NULL,lease_until=NULL
    WHERE organizer_user_id=${userId} AND state='pending'`.execute(trx)
  await sql`UPDATE booking_conference_mirrors SET state='failed',error_code='needs_reauth',lease_id=NULL,lease_until=NULL
    WHERE user_id=${userId} AND state='pending'`.execute(trx)
}

/** Recovery never reuses a grant or restarts stale provider work. */
export async function cancelDeletionProviderCleanup(trx: Db, generation: string) {
  await sql`DELETE FROM deletion_work WHERE generation=${generation} AND kind='provider_credential'`.execute(
    trx,
  )
  await sql`UPDATE deletion_work SET completed_at=clock_timestamp(),
    payload=jsonb_build_object('provider',payload->>'provider','outcome','unresolved')
    WHERE generation=${generation} AND kind='provider_cleanup' AND completed_at IS NULL`.execute(
    trx,
  )
}
