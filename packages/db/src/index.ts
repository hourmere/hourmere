import { Kysely, PostgresDialect } from 'kysely'
import pg from 'pg'
import type { DB } from './tables.ts'
import { trackTransaction } from './transaction-context.ts'

export {
  type CalendarReplyInput,
  type CalendarReplyPartstat,
  type CalendarReplyResult,
  type CalendarReplyTransition,
  type CaptureCalendarReplyTransition,
  readCalendarReplyState,
  recordCalendarReply,
} from './calendar-replies.ts'
export {
  CALENDAR_REPLY_DEDUPE_PURGE_BATCH,
  calendarReplyEligibilityAtCreation,
  findCalendarReplyRootByTokenDigest,
  purgeExpiredCalendarReplyDedupe,
  recordCalendarReplyDedupe,
  revokeCalendarReplyEligibility,
} from './calendar-reply-routing.ts'
export {
  type CalendarReplySpoolClaim,
  claimCalendarReplySpool,
  failCalendarReplySpoolAttempt,
  finishCalendarReplySpool,
  lockCalendarReplySpool,
  recordCalendarReplyReceipt,
  setCalendarReplyEnablement,
} from './calendar-reply-spool.ts'
export { bookingDispatchBlocked } from './deletion-dispatch.ts'
export { hostMailCorrelation } from './host-mail-feedback.ts'
export { evidenceHandle, hostMailAgentTag, hostMailHealth } from './host-mail-health.ts'
export * from './host-mail-metrics.ts'
export * from './host-mail-operations.ts'
export { purgeHostMailEvidence, purgeHostMailJournal } from './host-mail-retention.ts'
export { importedBookingCondition } from './imported-booking-condition.ts'
export { importedBookingIds, isImportedBooking } from './imported-bookings.ts'
export {
  clearMailSuppression,
  findMailSuppression,
  listMailSuppressions,
  lockMailRecipient,
  type MailFeedbackEvent,
  type MailSuppression,
  type MailSuppressionReason,
  mailFeedbackRecipientHash,
  purgeMailFeedbackEvents,
  recordMailFeedback,
  removeMailSuppression,
} from './mail-feedback.ts'
export { mailRecipientHash } from './mail-recipient-hash.ts'
export type * from './meeting-poll-types.ts'
export { runMigrations } from './migrate.ts'
export { countOrganizationApiRequest, purgeExpiredApiMinutes } from './organization-api-counters.ts'
export {
  deleteUnreferencedRoutingVersions,
  purgeExpiredRoutingReceipts,
  ROUTING_RECEIPT_PURGE_BATCH,
  ROUTING_VERSION_CLEANUP_BATCH,
  ROUTING_VERSION_SCAN_BATCH,
  type RoutingTargetHealthCode,
  type RoutingVersionCleanup,
  routingTargetsInUse,
  setRoutingTargetHealth,
} from './routing-lifecycle.ts'
export type * from './tables.ts'

// Generated from the migrated database by `npm run db:types`; CI fails if it is stale.
export type Database = DB

export type Db = Kysely<Database>

// node-postgres turns DATE into a Date at local midnight, which shifts the day in any time
// zone west or east of UTC. Calendar dates stay 'YYYY-MM-DD' strings.
pg.types.setTypeParser(pg.types.builtins.DATE, (v) => v)

/**
 * Keeps a dropped connection (Postgres restart, failover, pg_terminate_backend,
 * idle_in_transaction_session_timeout) from killing the process with an unhandled 'error'.
 * pg-pool listens only on idle clients, re-emitting their errors on the pool and discarding
 * them; a checked-out client (e.g. a transaction kept open while a mail server answers) has
 * no listener of its own, so it gets one while it is out. Its next query then fails, which
 * its caller handles. Each error is logged once; `label` names the pool.
 */
export function guardPoolErrors(pool: pg.Pool, label = ''): void {
  // Vitest forwards console output over IPC. After its parent has gone, logging
  // can exit an orphan on EPIPE before DROP DATABASE WITH (FORCE) finishes.
  pool.on('error', (err) => {
    if (process.connected !== false) {
      console.error(`idle Postgres client error${label}: ${err.message}`)
    }
  })
  const inUse = (err: Error) => {
    if (process.connected !== false) {
      console.error(`Postgres client error while in use${label}: ${err.message}`)
    }
  }
  pool.on('acquire', (client) => client.on('error', inUse))
  pool.on('release', (_err, client) => client.removeListener('error', inUse))
}

/**
 * How long a query waits for a connection, whether the pool must free one or open a new one,
 * before it fails. Without a limit an exhausted pool (a leak, a stuck transaction, a database
 * that stopped answering) queues every later request forever; with it they fail, and the
 * server answers 503 service_unavailable. The server sets it from DATABASE_CONNECTION_TIMEOUT.
 */
export const DEFAULT_CONNECTION_TIMEOUT_MS = 10_000

export interface PoolOptions {
  /** Milliseconds; default DEFAULT_CONNECTION_TIMEOUT_MS. 0 waits indefinitely. */
  connectionTimeoutMillis?: number | undefined
}

/** The pool's connection settings for `options`, shared by the application and auth pools. */
export function poolTimeouts(options: PoolOptions = {}): pg.PoolConfig {
  return {
    connectionTimeoutMillis: options.connectionTimeoutMillis ?? DEFAULT_CONNECTION_TIMEOUT_MS,
  }
}

// node-postgres (pg-pool) reports both limits with plain errors; only the message tells them
// apart. The first: no pooled connection was free in time. The second: opening a new one took
// too long.
const CONNECTION_TIMEOUT_MESSAGES = new Set([
  'timeout exceeded when trying to connect',
  'Connection terminated due to connection timeout',
])

/** True when `error`, or an error it wraps, is a pool's connection timeout. */
export function isConnectionTimeout(error: unknown): boolean {
  let current = error
  for (let depth = 0; depth < 5 && current instanceof Error; depth++) {
    if (CONNECTION_TIMEOUT_MESSAGES.has(current.message)) return true
    current = current.cause
  }
  return false
}

export function createPool(
  connectionString: string,
  options: PoolOptions & Pick<pg.PoolConfig, 'max' | 'statement_timeout' | 'query_timeout'> = {},
): pg.Pool {
  const { max, statement_timeout, query_timeout } = options
  const pool = new pg.Pool({
    connectionString,
    ...poolTimeouts(options),
    max,
    statement_timeout,
    query_timeout,
  })
  // The pool discards a broken client and opens a new one on the next query.
  guardPoolErrors(pool)
  return pool
}

class AppDb extends Kysely<Database> {
  override transaction() {
    return trackTransaction(super.transaction())
  }
}

export function createDb(pool: pg.Pool): Db {
  return new AppDb({ dialect: new PostgresDialect({ pool }) })
}
export {
  countDeletionData,
  eraseBatch,
  eraseRoots,
  hasChildResidue,
  hasErasureResidue,
  type PurgeTarget,
} from './deletion-erasure.ts'
export {
  expireRetention,
  hasRetentionResidue,
  pinDeletionCredentials,
  retainDeletionBatch,
} from './deletion-retention.ts'
