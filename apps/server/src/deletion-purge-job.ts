import { expireRetention } from '@hourmere/db'
import { defineJob } from '@hourmere/jobs'
import { sql } from 'kysely'
import { z } from 'zod'
import { checkPurgeDeadlines, type PurgeDeps, scanPurges } from './deletion-purge.ts'

export const purgeSchedules = ['deletion-purge-v1', 'deletion-deadlines-v1'] as const
export function deletionPurgeJobs(deps: PurgeDeps, auditDays: number | null) {
  const options = {
    payload: z.strictObject({}),
    policy: 'exclusive' as const,
    expireInSeconds: 60,
    ...(deps.enabled && { schedule: { cron: '* * * * *', payload: {} } }),
  }
  return [
    defineJob({
      ...options,
      name: purgeSchedules[0],
      handler: async (_, { signal }) => {
        if (!deps.enabled) return
        try {
          await scanPurges(deps, AbortSignal.any([signal, AbortSignal.timeout(45_000)]))
        } catch {
          throw new Error('Deletion scan unavailable')
        }
      },
    }),
    defineJob({
      ...options,
      name: purgeSchedules[1],
      handler: async () => {
        if (!deps.enabled) return
        try {
          await checkPurgeDeadlines(deps)
          await expireRetention(deps.db)
          if (auditDays !== null)
            await sql`DELETE FROM deletion_events WHERE ctid IN
          (SELECT ctid FROM deletion_events WHERE occurred_at < clock_timestamp()-make_interval(hours=>${Math.max(30, auditDays) * 24})
          ORDER BY occurred_at LIMIT 500 FOR UPDATE SKIP LOCKED)`.execute(deps.db)
        } catch {
          throw new Error('Deletion deadline or retention check unavailable')
        }
      },
    }),
  ] as const
}
