import type { CallerResolver } from '@hourmere/auth'
import { countOrganizationApiRequest, type Db, purgeExpiredApiMinutes } from '@hourmere/db'
import { cloudEnabled, EntitlementUnavailable, entitlements } from '@hourmere/db/entitlements'
import { defineJob } from '@hourmere/jobs'
import { z } from 'zod'

/** One charge per resolved credential, before product dispatch (including optional bearers).
 * Plan changes serialize with the increment, but never replace the current window. */
export async function chargeOrganization(db: Db | undefined, id: string) {
  if (!db || !cloudEnabled(db)) return
  try {
    return await db.transaction().execute(async (trx) => {
      const limit = (await entitlements(trx, id))?.limits['api.requestsPerMinute']
      if (limit == null) return
      const counter = await countOrganizationApiRequest(trx, id)
      if (counter.request_count > limit) return counter.retry_seconds
    })
  } catch {
    throw new EntitlementUnavailable()
  }
}

export function budgetedResolver(resolve: CallerResolver, db?: Db): CallerResolver {
  if (!db || !cloudEnabled(db)) return resolve
  return async (...args) => {
    const result = await resolve(...args)
    if (result.ok && result.principal.kind === 'api_key') {
      const retryAfterSeconds = await chargeOrganization(db, result.principal.organization.id)
      if (retryAfterSeconds !== undefined)
        return { ok: false, error: 'rate_limited', retryAfterSeconds, setCookie: result.setCookie }
    }
    return result
  }
}

export function apiMinuteCleanupJob(db: Db) {
  return defineJob({
    name: 'organization-api-minute-cleanup',
    payload: z.strictObject({}),
    schedule: { cron: '* * * * *', payload: {} },
    handler: async () => {
      await purgeExpiredApiMinutes(db)
    },
  })
}
