import { createHash } from 'node:crypto'
import {
  type CalendarReplySpoolClaim,
  type CaptureCalendarReplyTransition,
  claimCalendarReplySpool,
  type Db,
  failCalendarReplySpoolAttempt,
  finishCalendarReplySpool,
  lockCalendarReplySpool,
  recordCalendarReplyDedupe,
} from '@hourmere/db'
import { defineJob } from '@hourmere/jobs'
import {
  type CalendarReplyRoute,
  processCalendarReply,
} from '@hourmere/scheduling/calendar-replies'
import { sql } from 'kysely'
import { z } from 'zod'
import { readCalendarReplySpoolPayload } from './calendar-reply-spool-codec.ts'

export const CALENDAR_REPLY_WORKER_JOB = 'calendar-reply-spool-v1'
// Stop taking new work before the next minute tick, allowing an in-flight attempt to finish.
const CLAIM_BUDGET_MS = 45_000

interface CalendarReplyWorkerDeps extends CalendarReplyRoute {
  db: Db
  generation: string
  trustedAuthservId: string
  encryptionKey: Buffer
  now?: () => Date
  monotonicNow?: (() => number) | undefined
  captureTransition?: CaptureCalendarReplyTransition | undefined
}

async function processClaim(deps: CalendarReplyWorkerDeps, claim: CalendarReplySpoolClaim) {
  await deps.db.transaction().execute(async (trx) => {
    await sql`SET LOCAL lock_timeout = '2s'; SET LOCAL transaction_timeout = '10s'`.execute(trx)
    const row = await lockCalendarReplySpool(trx, claim, deps.now?.() ?? new Date())
    if (!row?.encrypted_payload) return
    const delivery = readCalendarReplySpoolPayload(
      deps.encryptionKey,
      claim.deliveryKey,
      row.encrypted_payload,
    )
    if (!delivery) {
      await finishCalendarReplySpool(trx, claim, {
        outcome: 'failed',
        reason: 'unreadable_payload',
      })
      return
    }

    const bodyDigest = createHash('sha256').update(delivery.raw).digest('hex')
    const first = await recordCalendarReplyDedupe(trx, {
      bodyDigest,
      envelopeRecipient: delivery.envelopeRecipient.toLowerCase(),
      receivedAt: claim.receivedAt,
    })
    const outcome = first
      ? await processCalendarReply(
          trx,
          {
            ...delivery,
            trustedAuthservId: deps.trustedAuthservId,
            receivedAt: claim.receivedAt,
          },
          deps,
          deps.captureTransition,
        )
      : 'duplicate'
    // Roll back the dedupe key so an in-flight issuance can be matched on retry.
    if (outcome === 'issuance_pending') throw new Error('Calendar reply issuance is pending')
    await finishCalendarReplySpool(trx, claim, { outcome })
  })
}

/** A missing configuration disables processing. The separate TTL task still purges the spool. */
export function calendarReplyWorkerJob(deps?: CalendarReplyWorkerDeps) {
  return defineJob({
    name: CALENDAR_REPLY_WORKER_JOB,
    payload: z.strictObject({}),
    policy: 'exclusive',
    ...(deps && { schedule: { cron: '* * * * *', payload: {} } }),
    handler: async (_, { signal }) => {
      if (!deps) return
      try {
        const monotonicNow = deps.monotonicNow ?? (() => performance.now())
        const deadline = monotonicNow() + CLAIM_BUDGET_MS
        while (monotonicNow() < deadline) {
          signal.throwIfAborted()
          const now = deps.now?.() ?? new Date()
          const claim = await claimCalendarReplySpool(deps.db, now, deps.generation)
          if (claim === undefined) return
          if (claim === null) continue
          try {
            await processClaim(deps, claim)
          } catch {
            // The durable claim has already scheduled the next attempt and accounts for this one.
            await failCalendarReplySpoolAttempt(deps.db, claim)
          }
        }
      } catch {
        // pg-boss persists and logs errors. Database details can contain decrypted values.
        throw new Error('Calendar reply spool job could not complete')
      }
    },
  })
}
