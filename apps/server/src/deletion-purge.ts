import { createHash, randomUUID } from 'node:crypto'
import {
  countDeletionData,
  type Database,
  type Db,
  type DeletionRequests,
  eraseBatch,
  eraseRoots,
  hasChildResidue,
  hasErasureResidue,
  hasRetentionResidue,
  type PurgeTarget,
  retainDeletionBatch,
} from '@hourmere/db'
import { type Selectable, sql, type Transaction } from 'kysely'
import { lockAccountForPurge } from './account-deletion.ts'
import { type ExclusionStore, persistExclusion } from './deletion-exclusions.ts'
import { deletionAudit } from './deletion-lifecycle.ts'
import { purgeOutboxBatch } from './deletion-outbox.ts'

type Tx = Transaction<Database>
type Request = Selectable<DeletionRequests>
type Incident = 'residue' | 'failed' | 'stalled' | 'overdue' | 'settlement'
export interface PurgeDeps extends ExclusionStore {
  db: Db
  enabled: boolean
  publicUrl: string
  alert?: (incident: Incident, tag: string) => void
}
type Lease = Pick<Request, 'scope' | 'receipt' | 'generation'> & { token: string }
const batchSize = 100
const leaseUntil = sql<Date>`clock_timestamp() + interval '2 minutes'`
const expired = sql<boolean>`(lease_until IS NULL OR lease_until <= clock_timestamp())`
const due = sql<boolean>`cancel_before <= clock_timestamp()`

// A receipt can authorize a status lookup. Only an opaque correlation tag goes
// through the same one-line ERROR channel as the other repair workers.
function warn(deps: PurgeDeps, request: { receipt: string }, incident: Incident) {
  const tag = createHash('sha256').update(request.receipt).digest('hex').slice(0, 16)
  if (deps.alert) deps.alert(incident, tag)
  else console.error(`${new Date().toISOString()} ERROR deletion-purge: ${incident} ${tag}`)
}

async function target(trx: Tx, r: Request): Promise<PurgeTarget> {
  const barriers = await trx
    .selectFrom('deletion_barriers')
    .selectAll()
    .where('generation', '=', r.generation)
    .execute()
  const organizationId = barriers.find((b) => b.scope === 'organization')?.subject_id ?? null
  const userId = barriers.find((b) => b.scope === 'account')?.subject_id ?? null
  if (r.scope === 'organization' && organizationId === r.subject_id && !userId) {
    if (
      await trx
        .selectFrom('personal_organizations')
        .select('organization_id')
        .where('organization_id', '=', organizationId)
        .executeTakeFirst()
    )
      throw new Error('Expected a team')
    return {
      scope: 'organization',
      generation: r.generation,
      userId: null,
      organizationId,
      email: null,
    }
  }
  if (r.scope !== 'account' || userId !== r.subject_id) throw new Error('Invalid deletion barrier')
  const user = await trx
    .selectFrom('auth.user')
    .select('email')
    .where('id', '=', userId)
    .executeTakeFirstOrThrow()
  const personal = await trx
    .selectFrom('personal_organizations')
    .select('organization_id')
    .where('user_id', '=', userId)
    .executeTakeFirst()
  if ((personal?.organization_id ?? null) !== organizationId)
    throw new Error('Personal space mismatch')
  return { scope: 'account', generation: r.generation, userId, organizationId, email: user.email }
}

export async function countPurge(db: Db, receipt: string) {
  const read = async (trx: Tx) => {
    const request = await trx
      .selectFrom('deletion_requests')
      .selectAll()
      .where('receipt', '=', receipt)
      .forShare()
      .executeTakeFirstOrThrow()
    if (!['pending', 'purging'].includes(request.state)) return 0
    return countDeletionData(trx, await target(trx, request))
  }
  return db.isTransaction ? read(db as Tx) : db.transaction().execute(read)
}

export async function resumePurge(db: Db, receipt: string) {
  const updated = await db
    .updateTable('deletion_requests')
    .set({ retry_at: null })
    .where('receipt', '=', receipt)
    .where('state', 'in', ['pending', 'purging'])
    .where(due)
    .where(expired)
    .returning('generation')
    .executeTakeFirst()
  return !!updated
}

async function lockTeam(trx: Tx, id: string, generation: string) {
  const root = await trx
    .selectFrom('auth.organization')
    .select('id')
    .where('id', '=', id)
    .forUpdate()
    .skipLocked()
    .executeTakeFirst()
  if (!root) return false
  const members = await trx
    .selectFrom('auth.member')
    .select('userId')
    .where('organizationId', '=', id)
    .orderBy('id')
    .forUpdate()
    .execute()
  await trx
    .selectFrom('sso_policies')
    .select('organization_id')
    .where('organization_id', '=', id)
    .forUpdate()
    .execute()
  const requests = await sql<{
    generation: string
  }>`SELECT generation FROM deletion_requests WHERE state IN ('pending','purging')
    AND ((scope='organization' AND subject_id=${id}) OR
      (scope='account' AND subject_id=ANY(${members.map((m) => m.userId)}::text[])))
    ORDER BY scope,subject_id FOR UPDATE SKIP LOCKED`.execute(trx)
  return requests.rows.some((r) => r.generation === generation)
}

// Discover without holding the request lock. Claim only after the actor,
// organizations, membership and policy locks, then reread time and generation.
export async function claimPurge(deps: PurgeDeps, generation: string): Promise<Lease | undefined> {
  if (!deps.enabled) return
  return deps.db.transaction().execute(async (trx) => {
    await sql`SET LOCAL lock_timeout='2s'`.execute(trx)
    const candidate = await trx
      .selectFrom('deletion_requests')
      .selectAll()
      .where('generation', '=', generation)
      .where('state', 'in', ['pending', 'purging'])
      .executeTakeFirst()
    if (!candidate) return
    const { scope, subject_id: id, receipt } = candidate
    if (candidate.state === 'pending') {
      if (
        !(await (scope === 'account'
          ? lockAccountForPurge(trx, id, generation)
          : lockTeam(trx, id, generation)))
      )
        return
    }
    const request = await trx
      .selectFrom('deletion_requests')
      .selectAll()
      .where('generation', '=', generation)
      .where('state', '=', candidate.state)
      .where('subject_id', '=', id)
      .where(due)
      .where(expired)
      .where(sql<boolean>`(retry_at IS NULL OR retry_at<=clock_timestamp())`)
      .forUpdate()
      .skipLocked()
      .executeTakeFirst()
    if (!request) return
    const subject = await target(trx, request)
    const token = randomUUID()
    await persistExclusion(deps, {
      scope: subject.scope,
      generation,
      receipt,
      subject: id,
      organization: subject.organizationId,
      requestedAt: request.requested_at.toISOString(),
    })
    await trx
      .updateTable('deletion_requests')
      .set({
        state: 'purging',
        purge_lease: token,
        lease_until: leaseUntil,
        retry_at: null,
        purge_phase: request.purge_phase ?? 'outbox',
        progressed_at: request.progressed_at ?? sql`clock_timestamp()`,
      })
      .where('generation', '=', generation)
      .execute()
    return { scope, receipt, generation, token }
  })
}

const stale = new Error('Stale purge lease')
const residue = new Error('Incomplete erasure')
const fenced = (l: Lease) => sql<boolean>`generation=${l.generation} AND state='purging'
  AND purge_lease=${l.token} AND lease_until > clock_timestamp()`

async function workBatch(trx: Tx, r: Request, t: PurgeTarget) {
  // Include the subject's old cancelled requests. A team that outlives its
  // requester keeps its own clock, but loses the departed owner's identity.
  const { rows } = await sql<{ key: string; unresolved: boolean; failed: boolean }>`
    WITH batch AS (
      SELECT w.generation,w.kind,w.target_id FROM deletion_work w JOIN deletion_requests d USING(generation)
      WHERE (d.scope=${r.scope} AND d.subject_id=${r.subject_id})
        OR w.linked_team_generation=${r.generation}
      ORDER BY w.generation,w.kind,w.target_id LIMIT ${batchSize} FOR UPDATE OF w
    )
    DELETE FROM deletion_work w USING batch b
    WHERE (w.generation,w.kind,w.target_id)=(b.generation,b.kind,b.target_id)
    RETURNING json_build_array(w.generation,w.kind,w.target_id)::text AS key,
      w.generation=${r.generation} AND w.kind='provider_cleanup' AND (completed_at IS NULL OR payload->>'outcome'='unresolved') AS unresolved,
      w.generation=${r.generation} AND w.kind='booking_cancelled' AND (completed_at IS NULL OR payload->>'outcome'='delivery_failed'
        OR (payload->>'rejected')::int>0) AS failed`.execute(trx)
  if (rows.length) {
    await trx
      .updateTable('deletion_requests')
      .set({
        unresolved_copies: sql`unresolved_copies+${rows.filter((w) => w.unresolved).length}`,
        failed_notices: sql`failed_notices+${rows.filter((w) => w.failed).length}`,
      })
      .where('generation', '=', r.generation)
      .execute()
    return { phase: 'work', cursor: rows.at(-1)?.key ?? null }
  }
  const owners = await sql<{
    id: string
  }>`DELETE FROM team_deletion_owners WHERE (generation,user_id) IN (
    SELECT o.generation,o.user_id FROM team_deletion_owners o JOIN deletion_requests d USING(generation)
    WHERE (d.scope=${r.scope} AND d.subject_id=${r.subject_id}) OR o.user_id=${t.userId}
    ORDER BY o.generation,o.user_id LIMIT ${batchSize}
  ) RETURNING json_build_array(generation,user_id)::text AS id`.execute(trx)
  if (owners.rows.length) return { phase: 'work', cursor: owners.rows.at(-1)?.id ?? null }
  const proofs = await sql<{ id: string }>`DELETE FROM deletion_proofs WHERE id IN (
    SELECT id FROM deletion_proofs WHERE user_id=${t.userId} OR generation=${t.generation}
    ORDER BY id LIMIT ${batchSize}) RETURNING id`.execute(trx)
  if (proofs.rows.length) return { phase: 'work', cursor: proofs.rows.at(-1)?.id ?? null }
  const historical = await sql`SELECT FROM deletion_requests d
    WHERE d.scope=${r.scope} AND d.subject_id=${r.subject_id}
      AND (EXISTS (SELECT FROM deletion_work w WHERE w.generation=d.generation)
        OR EXISTS (SELECT FROM team_deletion_owners o WHERE o.generation=d.generation))
    LIMIT 1`.execute(trx)
  if (historical.rows.length) throw residue
  return { phase: 'roots', cursor: null }
}

async function finish(trx: Tx, lease: Lease, r: Request, t: PurgeTarget) {
  await eraseRoots(trx, t)
  await sql`UPDATE deletion_requests SET requested_by=''
    WHERE requested_by=${t.userId} AND generation<>${r.generation}`.execute(trx)
  await sql`UPDATE deletion_requests SET subject_id='',requested_by=''
    WHERE scope=${r.scope} AND subject_id=${r.subject_id} AND state='cancelled'`.execute(trx)
  await trx.deleteFrom('deletion_barriers').where('generation', '=', r.generation).execute()
  const leftover = await sql`SELECT FROM deletion_work WHERE generation=${r.generation}
    OR linked_team_generation=${r.generation}
    UNION ALL SELECT FROM deletion_proofs WHERE user_id=${t.userId} OR generation=${r.generation}
    UNION ALL SELECT FROM team_deletion_owners WHERE user_id=${t.userId} OR generation=${r.generation}
    UNION ALL SELECT FROM deletion_barriers WHERE generation=${r.generation}
    UNION ALL SELECT FROM deletion_requests WHERE generation<>${r.generation} AND
      (requested_by=${t.userId} OR (scope=${r.scope} AND subject_id=${r.subject_id}))
    UNION ALL SELECT FROM auth.organization WHERE id=${t.organizationId}
    UNION ALL SELECT FROM auth."user" WHERE id=${t.userId}
    LIMIT 1`.execute(trx)
  if (
    leftover.rows.length ||
    (await hasErasureResidue(trx, t)) ||
    (await hasRetentionResidue(trx, t))
  )
    throw residue
  const result = await trx
    .updateTable('deletion_requests')
    .set({
      state: 'purged',
      subject_id: '',
      requested_by: '',
      purge_phase: null,
      purge_cursor: null,
      purge_lease: null,
      lease_until: null,
      progressed_at: sql`clock_timestamp()`,
      retry_at: null,
    })
    .where(fenced(lease))
    .returning(sql<boolean>`purge_before<=clock_timestamp()`.as('late'))
    .executeTakeFirst()
  if (!result) throw stale
  return result.late
}

export async function purgeBatch(deps: PurgeDeps, lease: Lease) {
  if (!deps.enabled) return 'stale'
  return deps.db.transaction().execute(async (trx) => {
    await sql`SET LOCAL lock_timeout='3s'; SET LOCAL statement_timeout='30s'`.execute(trx)
    const r = await trx
      .selectFrom('deletion_requests')
      .selectAll()
      .where(fenced(lease))
      .forUpdate()
      .skipLocked()
      .executeTakeFirst()
    if (!r) return 'stale'
    await sql`SELECT set_config('hourmere.deletion_generation',${r.generation},true)`.execute(trx)
    const t = await target(trx, r)
    let phase = r.purge_phase ?? 'outbox',
      cursor = r.purge_cursor
    if (phase === 'roots') {
      if (await finish(trx, lease, r, t)) warn(deps, r, 'overdue')
      return 'complete'
    }
    if (phase === 'outbox' || phase === 'calendar') {
      ;({ phase, cursor } = await purgeOutboxBatch(trx, t, phase, cursor, deps))
    } else if (phase === 'retention') {
      const next = await retainDeletionBatch(trx, t, cursor, batchSize, deps.secret)
      if (next.unresolved) {
        warn(deps, r, 'settlement')
        await deletionAudit(trx, r, 'failure', 'worker', 'settlement', next.unresolved)
      }
      phase = next.done ? 'erase' : phase
      cursor = next.done ? null : next.cursor
    } else if (phase === 'work') {
      ;({ phase, cursor } = await workBatch(trx, r, t))
    } else {
      const next = await eraseBatch(trx, t, phase, cursor, batchSize)
      // Verify indirect identifiers while the original credential pins and
      // membership links are still present.
      if (next.done && ((await hasChildResidue(trx, t)) || (await hasRetentionResidue(trx, t))))
        throw residue
      phase = next.done ? 'work' : next.phase
      cursor = next.done ? null : next.cursor
    }
    const saved = await trx
      .updateTable('deletion_requests')
      .set({
        purge_phase: phase,
        purge_cursor: cursor,
        progressed_at: sql`clock_timestamp()`,
        lease_until: leaseUntil,
      })
      .where(fenced(lease))
      .executeTakeFirst()
    if (!saved.numUpdatedRows) throw stale
    return 'progress'
  })
}

export async function drainPurge(deps: PurgeDeps, lease: Lease, signal?: AbortSignal) {
  try {
    while (!signal?.aborted) {
      const result = await purgeBatch(deps, lease)
      if (result !== 'progress') return result
    }
    await deps.db
      .updateTable('deletion_requests')
      .set({ lease_until: null, purge_lease: null })
      .where(fenced(lease))
      .execute()
    return 'paused'
  } catch (error) {
    if (error === stale) return 'stale'
    const reason = error === residue ? 'residue' : 'failed'
    warn(deps, lease, reason)
    await deps.db.transaction().execute(async (trx) => {
      const update = await trx
        .updateTable('deletion_requests')
        .set({
          purge_lease: null,
          lease_until: null,
          retry_at: sql`clock_timestamp()+interval '1 minute'`,
          ...(error === residue && { purge_phase: 'outbox', purge_cursor: null }),
        })
        .where(fenced(lease))
        .executeTakeFirst()
      if (update.numUpdatedRows) await deletionAudit(trx, lease, 'failure', 'worker', reason)
    })
    return reason
  }
}

export async function scanPurges(deps: PurgeDeps, signal: AbortSignal) {
  if (!deps.enabled) return
  const rows = await deps.db
    .selectFrom('deletion_requests')
    .select(['generation', 'receipt', 'scope'])
    .where('state', 'in', ['pending', 'purging'])
    .where(due)
    .where(expired)
    .where(sql<boolean>`(retry_at IS NULL OR retry_at<=clock_timestamp())`)
    .orderBy(sql`coalesce(progressed_at,cancel_before)`)
    .orderBy('generation')
    .execute()
  for (const row of rows) {
    if (signal.aborted) return
    try {
      const lease = await claimPurge(deps, row.generation)
      if (lease) await drainPurge(deps, lease, signal)
    } catch {
      warn(deps, row, 'failed')
      await deletionAudit(deps.db, row, 'failure', 'worker', 'failed')
    }
  }
}

// Separate schedule and no row locks: even a wedged claim or an unavailable
// exclusion volume must not hide a deadline, including a never-claimed request.
export async function checkPurgeDeadlines(deps: PurgeDeps) {
  if (!deps.enabled) return
  const { rows } = await sql<{ receipt: string; overdue: boolean }>`
    SELECT receipt,purge_before<=clock_timestamp() AS overdue FROM deletion_requests
    WHERE state IN ('pending','purging') AND
      (purge_before<=clock_timestamp() OR
       coalesce(progressed_at,cancel_before)<=clock_timestamp()-interval '15 minutes')
  `.execute(deps.db)
  for (const row of rows) warn(deps, row, row.overdue ? 'overdue' : 'stalled')
}
