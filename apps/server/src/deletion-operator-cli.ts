// Local maintenance only. No transport accepts operator authority, a session
// substitute, a clock override or an instruction to delete data immediately.
import '@hono/zod-openapi'
import {
  bookingCalendarJob,
  bookingConferenceJob,
  calendarBookingNotifier,
  conferenceBookingNotifier,
} from '@hourmere/calendars'
import {
  calDavBookingJob,
  calDavBookingNotifier,
  createCalDavWriteClient,
} from '@hourmere/calendars/caldav'
import { createDb, createPool, type Db } from '@hourmere/db'
import { createJobs } from '@hourmere/jobs'
import { bookingNotificationJob, bookingNotifier } from '@hourmere/notifications'
import { DomainError } from '@hourmere/scheduling'
import { z } from 'zod'
import { deletionStatus, prepareAccountLockout } from './account-deletion.ts'
import { accountDeletionMailJob } from './account-deletion-mail.ts'
import { type Config, loadConfig } from './config.ts'
import { deletionAudit } from './deletion-lifecycle.ts'
import { denyLockout, type LockoutCase, type LockoutDeps } from './deletion-lockout.ts'
import { countPurge, resumePurge } from './deletion-purge.ts'
import { type Terminal, withDeletionTerminal } from './deletion-terminal.ts'
import { configureDeployment } from './entitlement-context.ts'
import { prepareTeamLockout } from './team-deletion.ts'

const commands = z.enum([
  'inspect',
  'dry-run',
  'retry',
  'resume',
  'initiate-account',
  'initiate-team',
  'cancel',
])
type Command = z.infer<typeof commands>
// Reuse the server's cancellation queues with the same policies. The operator
// only enqueues. No handlers, migrations, schedules or external sends run here.
function outbox(db: Db, config: Config) {
  const secret = config.BETTER_AUTH_SECRET
  const mailer = {
    async send() {
      throw new Error('Operator cannot send mail')
    },
  }
  const jobs = createJobs({
    connectionString: config.DATABASE_URL,
    work: false,
    migrate: false,
    log: () => {},
    definitions: [
      accountDeletionMailJob(db, secret, mailer, true),
      bookingNotificationJob({ db, mailer, publicUrl: config.PUBLIC_URL, secret }),
      bookingCalendarJob({ db }),
      bookingConferenceJob({ db }),
      ...(config.CALENDAR_ENCRYPTION_KEY
        ? [
            calDavBookingJob({
              db,
              client: createCalDavWriteClient(),
              encryptionKey: config.CALENDAR_ENCRYPTION_KEY,
            }),
          ]
        : []),
    ],
  })
  const queueEmail = bookingNotifier(jobs)
  const queueCalendar = calendarBookingNotifier(jobs, {
    google: Boolean(config.GOOGLE_CALENDAR_CLIENT_ID),
  })
  const queueConference = conferenceBookingNotifier(jobs)
  const queueCalDav = calDavBookingNotifier(jobs)
  const deps: LockoutDeps = {
    db,
    secret,
    queue: jobs,
    async notify(trx, event, now) {
      if (event.type !== 'cancelled' || !event.deletionGeneration) return denyLockout()
      await queueConference(trx, event)
      await queueEmail(trx, event, now)
      await queueCalendar(trx, event)
      if (config.CALENDAR_ENCRYPTION_KEY) await queueCalDav(trx, event)
    },
  }
  return { deps, jobs }
}

async function operate(db: Db, config: Config, command: Command, io: Terminal) {
  const initiate = command === 'initiate-account' || command === 'initiate-team'
  const action = initiate ? 'initiate' : command
  let request: { receipt: string; scope: string; subject_id: string } | null = null
  try {
    const target = await io.ask(
      initiate ? 'Exact organization slug / 当前空间标识' : 'Exact receipt / 回执',
    )
    if (!initiate) {
      if (!z.uuid().safeParse(target).success) return denyLockout()
      request =
        (await db
          .selectFrom('deletion_requests')
          .select(['receipt', 'scope', 'subject_id'])
          .where('receipt', '=', target)
          .executeTakeFirst()) ?? null
      if (!request || request.receipt !== target) return denyLockout()
      if (command === 'inspect' || command === 'dry-run') {
        const status = await deletionStatus(
          db,
          target,
          request.scope === 'account' ? 'account' : 'organization',
        )
        const count = command === 'dry-run' ? await countPurge(db, target) : undefined
        await deletionAudit(db, request, command, 'operator', 'ok', count)
        return { ...status, scope: request.scope, remaining: count }
      }
      if (command === 'retry' || command === 'resume') {
        if ((await io.ask('Retype receipt to resume / 再次输入回执以继续')) !== target)
          return denyLockout()
        return await db.transaction().execute(async (trx) => {
          if (!(await resumePurge(trx, target))) return denyLockout()
          await deletionAudit(trx, request, command, 'operator')
          return { receipt: target, eligible: true }
        })
      }
    }
    const mailbox = await io.ask('Verified holder mailbox / 经核实的持有人邮箱')
    const user = await db
      .selectFrom('auth.user')
      .select('id')
      .where('email', '=', mailbox)
      .where('emailVerified', '=', true)
      .executeTakeFirst()
    if (!user) return denyLockout()
    const input: LockoutCase = {
      userId: user.id,
      mailbox,
      target,
      action: initiate ? 'initiate' : 'cancel',
    }
    const team = command === 'initiate-team' || request?.scope === 'organization'
    const teamId = team
      ? (request?.subject_id ??
        (
          await db
            .selectFrom('auth.organization')
            .select('id')
            .where('slug', '=', target)
            .executeTakeFirst()
        )?.id)
      : undefined
    if (team && !teamId) return denyLockout()
    const { jobs, deps } = outbox(db, config)
    try {
      const preview = teamId
        ? await prepareTeamLockout(deps, input, teamId)
        : await prepareAccountLockout(deps, input)
      io.show(preview.summary)
      const attestation = await io.ask(
        'Type verified-lockout only after verifying identity, lockout and consent / 核实身份、无法登录及授权后输入 verified-lockout',
      )
      const typed = await io.ask(
        initiate
          ? 'Retype slug to initiate deletion / 再次输入标识以发起删除'
          : 'Retype receipt to cancel deletion / 再次输入回执以取消删除',
      )
      if (attestation !== 'verified-lockout' || typed !== target) return denyLockout()
      await jobs.start()
      return await preview.confirm(attestation, typed)
    } finally {
      await jobs.stop()
    }
  } catch (error) {
    await deletionAudit(
      db,
      request,
      action,
      'operator',
      error instanceof DomainError ? 'denied' : 'failed',
    )
    throw error
  }
}

export async function runDeletionOperator(args: string[], env: NodeJS.ProcessEnv, io: Terminal) {
  try {
    const command = commands.parse(args[0])
    const config = loadConfig(env)
    if (args.length !== 1 || !config.ACCOUNT_DELETION_ENABLED) return 1
    const db = createDb(
      createPool(config.DATABASE_URL, {
        connectionTimeoutMillis: config.databaseConnectionTimeout,
      }),
    )
    try {
      if (command === 'dry-run') configureDeployment(db, config, false)
      // Receipts authorize private status lookups. The service delivers new
      // ones through its normal notices. Never echo them in terminal output.
      const { receipt: _privateReceipt, ...result } = await operate(db, config, command, io)
      io.show(result)
      return 0
    } finally {
      await db.destroy()
    }
  } catch {
    // Never echo operator input, driver errors, environment or queue payloads.
    return 1
  }
}

if (import.meta.main) {
  process.exitCode = await withDeletionTerminal((io) =>
    runDeletionOperator(process.argv.slice(2), process.env, io),
  )
  if (process.exitCode)
    console.error(
      'Operation refused or unavailable. Check the private terminal, command and server configuration. / 操作被拒绝或不可用，请检查终端、命令及服务器配置。',
    )
}
