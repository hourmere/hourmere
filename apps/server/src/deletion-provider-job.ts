import { createHash } from 'node:crypto'
import { type CalendarDeps, calendarEncryptionKey, readTokens } from '@hourmere/calendars'
import { type CalDavWritebackDeps, readCalDavCredentials } from '@hourmere/calendars/caldav'
import type { ConferenceDeps } from '@hourmere/conferences'
import { removeDisconnectedZoomMeeting } from '@hourmere/conferences/worker'
import type { ZoomMeetingsClient } from '@hourmere/conferences/zoom-meetings'
import type { Db } from '@hourmere/db'
import { defineJob } from '@hourmere/jobs'
import { sql } from 'kysely'
import { z } from 'zod'

interface CleanupDeps {
  db: Db
  calendar: CalendarDeps
  caldav: CalDavWritebackDeps | undefined
  zoom: ConferenceDeps['zoom']
  meetings: ZoomMeetingsClient
  enabled: boolean
}

interface Grant {
  connection: string
  generation: string
  provider: string
  owner: string
  external: string
  encrypted: string
}
interface Target {
  id: string
  event: string | null
  calendar: string
  root: string
  group: boolean
  sequence: number
  etag: string | null
}

// Destroy each grant before any network call. A crash loses that attempt and
// records the copies as unresolved. Neither retries nor signup may reuse it.
async function claim(db: Db) {
  return db.transaction().execute(async (trx) => {
    const {
      rows: [grant],
    } = await sql<Grant>`
      DELETE FROM deletion_work w USING (
        SELECT generation,target_id FROM deletion_work WHERE kind='provider_credential'
        ORDER BY generation,target_id LIMIT 1 FOR UPDATE SKIP LOCKED
      ) g WHERE w.kind='provider_credential' AND w.generation=g.generation AND w.target_id=g.target_id
      RETURNING w.generation,w.target_id AS connection,w.payload->>'provider' AS provider,
        w.payload->>'owner' AS owner,w.payload->>'external' AS external,w.payload->>'encrypted' AS encrypted
    `.execute(trx)
    if (!grant) return
    const { rows: targets } = await sql<Target>`
      WITH pinned AS MATERIALIZED (
        SELECT target_id,payload FROM deletion_work WHERE generation=${grant.generation}
          AND kind='provider_cleanup' AND payload->>'connection'=${grant.connection}
          AND payload->>'provider'=${grant.provider} AND completed_at IS NULL FOR UPDATE
      )
      UPDATE deletion_work w SET completed_at=clock_timestamp(),
        payload=jsonb_build_object('provider',${grant.provider}::text,'outcome','unresolved')
      FROM pinned p WHERE w.generation=${grant.generation}
        AND w.kind='provider_cleanup' AND w.target_id=p.target_id
      RETURNING w.target_id AS id,p.payload->>'event' AS event,p.payload->>'calendar' AS calendar,
        p.payload->>'root' AS root,(p.payload->>'group')::boolean AS "group",
        (p.payload->>'sequence')::integer AS sequence,p.payload->>'etag' AS etag
    `.execute(trx)
    return { grant, targets }
  })
}

async function removeCopy(
  deps: CleanupDeps,
  grant: Grant,
  target: Target,
  signal: AbortSignal,
  live: () => Promise<boolean>,
) {
  if (!target.event) return false
  const credentials = Buffer.from(grant.encrypted, 'base64')
  const { provider, owner, external, connection } = grant
  if (provider === 'zoom')
    return removeDisconnectedZoomMeeting(
      deps.zoom,
      deps.meetings,
      { owner, external, connection, credentials, event: target.event },
      signal,
      live,
    )
  const { calendar, event, root, etag } = target
  const resource = target.group ? `group-${root}` : root
  if (provider === 'caldav' && deps.caldav) {
    const c = readCalDavCredentials(calendarEncryptionKey(deps.caldav.encryptionKey), {
      user_id: owner,
      external_account_id: external,
      id: connection,
      credentials,
      provider,
    })
    if (!etag || event !== `${calendar.replace(/\/$/, '')}/${resource}.ics` || !(await live()))
      return false
    return (
      (await deps.caldav.client.delete(
        c,
        { calendarUrl: calendar, resourceUrl: event, etag },
        signal,
      )) !== 'conflict'
    )
  }
  if (provider !== 'google' && provider !== 'microsoft') return false
  const config = deps.calendar[provider]
  if (!config) return false
  const tokens = readTokens(
    calendarEncryptionKey(config.encryptionKey),
    owner,
    external,
    credentials,
    provider,
  )
  if (tokens.expiresAt <= Date.now() || !(await live())) return false
  const token = tokens.accessToken
  if (provider === 'microsoft' && deps.calendar.microsoft) {
    const client = deps.calendar.microsoft.client
    const transactionId = createHash('sha256')
      .update(JSON.stringify(['hourmere', target.group ? 'group' : 'booking', root, calendar]))
      .digest('hex')
    const found = await client.getEvent(token, calendar, event, transactionId, signal)
    if (!found?.etag || found.hasAttendees || !(await live())) return false
    return (await client.deleteEvent(token, calendar, event, found.etag, signal)) === 'deleted'
  }
  if (provider !== 'google' || !deps.calendar.google) return false
  const client = deps.calendar.google.client
  const uid = `${resource}@hourmere`
  const found = await client.findConferenceEvent(token, calendar, uid, signal)
  if (found?.id !== event || found.iCalUID !== uid) return false
  if (found.status === 'cancelled') return true
  if (!found.start?.dateTime || !found.end?.dateTime || !found.etag || !(await live())) return false
  const result = await client.updateEvent(
    token,
    calendar,
    event,
    found.etag,
    {
      iCalUID: uid,
      summary: '',
      start: { dateTime: found.start.dateTime },
      end: { dateTime: found.end.dateTime },
      sequence: target.sequence,
      status: 'cancelled',
      transparency: 'opaque',
    },
    signal,
  )
  return result.id === event && result.iCalUID === uid && result.status === 'cancelled'
}

/** No provider payload or exception is ever returned to pg-boss. */
export async function runDeletionProviderCleanup(deps: CleanupDeps, shutdown: AbortSignal) {
  const deadline = AbortSignal.any([shutdown, AbortSignal.timeout(45_000)])
  // Expired grants are wiped even when another generation owns the current worker.
  await deps.db.transaction().execute(async (trx) => {
    const expired = await sql<{ generation: string }>`
      DELETE FROM deletion_work w USING deletion_requests r WHERE w.generation=r.generation
      AND w.kind='provider_credential'
      AND (NOT ${deps.enabled} OR r.state<>'pending' OR r.requested_at + interval '15 minutes' <= clock_timestamp())
      RETURNING w.generation`.execute(trx)
    const ids = expired.rows.map((row) => row.generation)
    if (ids.length)
      await sql`UPDATE deletion_work SET completed_at=clock_timestamp(),
      payload=jsonb_build_object('provider',payload->>'provider','outcome','unresolved')
      WHERE generation=ANY(${ids}::uuid[]) AND kind='provider_cleanup' AND completed_at IS NULL`.execute(
        trx,
      )
  })
  if (!deps.enabled) return
  for (let i = 0; i < 50 && !deadline.aborted; i++) {
    const next = await claim(deps.db)
    if (!next) break
    const { grant, targets } = next
    for (const target of targets) {
      if (deadline.aborted) return
      const signal = AbortSignal.any([deadline, AbortSignal.timeout(10_000)])
      const live = async () =>
        !signal.aborted &&
        (
          await sql`
        SELECT FROM deletion_requests r JOIN deletion_barriers b USING(generation)
        WHERE r.generation=${grant.generation} AND b.scope='account' AND b.subject_id=${grant.owner}
        AND r.state='pending' AND r.requested_at + interval '15 minutes'>clock_timestamp()
      `.execute(deps.db)
        ).rows.length > 0
      const removed = await removeCopy(deps, grant, target, signal, live).catch(() => false)
      if (removed)
        await sql`UPDATE deletion_work SET payload=payload || '{"outcome":"complete"}'::jsonb
        WHERE generation=${grant.generation} AND target_id=${target.id} AND kind='provider_cleanup'`.execute(
          deps.db,
        )
    }
  }
}

export function deletionProviderCleanupJob(deps: CleanupDeps) {
  return defineJob({
    name: 'deletion-provider-cleanup',
    payload: z.strictObject({}),
    policy: 'exclusive',
    schedule: { cron: '* * * * *', payload: {} },
    expireInSeconds: 60,
    handler: (_payload, { signal }) => runDeletionProviderCleanup(deps, signal),
  })
}
