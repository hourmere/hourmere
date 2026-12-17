import { freezeTeamAccess } from '@hourmere/auth'
import type { Db } from '@hourmere/db'
import { sql } from 'kysely'
import { expect, vi } from 'vitest'
import { createDeletionRequest } from './deletion-lifecycle.ts'
import type { SsoCapabilities } from './sso.ts'
import { cancelTeamDeletion } from './team-deletion.ts'

/** A real pending request and proof gate for each signed protocol fixture. */
export async function recoveryChallenge(
  db: Db,
  publicUrl: string,
  capabilities: SsoCapabilities,
  { team, owner, ownerMember }: { team: string; owner: string; ownerMember: string },
  sessionId: string,
) {
  const { receipt } = await db.transaction().execute(async (trx) => {
    const request = await createDeletionRequest(trx, 'organization', team, owner)
    await freezeTeamAccess(trx, team, request.requested_at)
    await trx
      .insertInto('team_deletion_owners')
      .values({ generation: request.generation, user_id: owner, member_id: ownerMember })
      .execute()
    await trx
      .insertInto('deletion_barriers')
      .values({ scope: 'organization', subject_id: team, generation: request.generation })
      .execute()
    return request
  })
  const submit = (cookie: string, proofAttemptId?: string) =>
    cancelTeamDeletion(
      {
        db,
        publicUrl,
        capabilities,
        transferEnabled: false,
        secret: 'synthetic-test',
        readSession: async () => ({ id: sessionId, userId: owner }),
        queue: { enqueue: async () => 'queued' },
        notify: async () => {},
      },
      new Headers({ origin: publicUrl, cookie }),
      { receipt, ...(proofAttemptId && { proofAttemptId }) },
    )
  const challenge = await submit('')
  if (challenge.status !== 'proof_required' || !challenge.setCookie)
    throw new Error('Missing proof')
  return { ...challenge.body, binding: challenge.setCookie.split(';')[0] as string, submit }
}

/** Start offline maintenance before the new barrier commits but after its team is locked. */
export async function waitBehindTeamDeletion(
  db: Db,
  { team, owner }: { team: string; owner: string },
  maintenance: () => Promise<unknown>,
) {
  let waiting!: Promise<unknown>
  const request = await db.transaction().execute(async (trx) => {
    await sql`SELECT FROM auth.organization WHERE id=${team} FOR UPDATE`.execute(trx)
    const pending = await createDeletionRequest(trx, 'organization', team, owner)
    await trx
      .insertInto('deletion_barriers')
      .values({ generation: pending.generation, scope: 'organization', subject_id: team })
      .execute()
    waiting = maintenance().catch((error) => error)
    await vi.waitFor(async () => {
      const { rows } =
        await sql`SELECT FROM pg_locks holder JOIN pg_locks waiter USING (transactionid)
        WHERE holder.pid = pg_backend_pid() AND holder.granted AND NOT waiter.granted`.execute(trx)
      expect(rows.length).toBeGreaterThan(0)
    })
    return pending
  })
  return { request, result: await waiting }
}
