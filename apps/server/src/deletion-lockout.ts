import type { Database } from '@hourmere/db'
import { checkTeamWriteDeadline } from '@hourmere/db/team-write'
import { DomainError } from '@hourmere/scheduling'
import { sql, type Transaction } from 'kysely'
import type { AccountDeletionDeps } from './account-deletion.ts'
import type { receipt } from './deletion-lifecycle.ts'

type Tx = Transaction<Database>
export type LockoutDeps = Pick<AccountDeletionDeps, 'db' | 'secret' | 'queue' | 'notify'>
export interface LockoutCase {
  action: 'initiate' | 'cancel'
  userId: string
  mailbox: string
  target: string
}

export const denyLockout = (): never => {
  throw new DomainError('forbidden', 'deletion_lockout_denied')
}

// A trusted local operator verifies identity and consent out of band. Never keep
// database locks while the operator reviews the impact or types the confirmation.
export async function prepareLockout<S>(
  input: LockoutCase,
  run: <T>(fn: (trx: Tx, state: S) => Promise<T>) => Promise<T>,
  check: (trx: Tx, state: S) => Promise<{ revision: string; summary: object }>,
  apply: (trx: Tx, state: S) => Promise<ReturnType<typeof receipt>>,
) {
  const preview = await run(async (trx, state) => {
    const { revision, summary } = await check(trx, state)
    const { until } = await trx
      .selectNoFrom(sql<Date>`clock_timestamp() + interval '10 minutes'`.as('until'))
      .executeTakeFirstOrThrow()
    return { revision, summary, until }
  })
  let used = false
  return {
    summary: preview.summary,
    async confirm(verification: string, typed: string) {
      if (used || typed !== input.target || verification !== 'verified-lockout') denyLockout()
      used = true
      return run(async (trx, state) => {
        if ((await check(trx, state)).revision !== preview.revision) denyLockout()
        await sql`SET LOCAL hourmere.deletion_actor = 'operator'`.execute(trx)
        const result = await apply(trx, state)
        await checkTeamWriteDeadline(trx, preview.until.toISOString(), denyLockout)
        return result
      })
    },
  }
}
