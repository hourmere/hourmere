import { createHmac } from 'node:crypto'
import type { Db, DeletionProofs, DeletionRequests } from '@hourmere/db'
import { defineJob, type EnqueueOptions } from '@hourmere/jobs'
import type { Mailer } from '@hourmere/mail'
import { type Selectable, sql } from 'kysely'
import { z } from 'zod'

const name = 'account-deletion-email'
const payload = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('challenge'), id: z.uuid() }),
  z.strictObject({ kind: z.enum(['pending', 'cancelled']), id: z.uuid() }),
])
type Notice = z.infer<typeof payload>
export interface DeletionQueue {
  enqueue(job: typeof name, notice: Notice, options: EnqueueOptions): Promise<string | null>
}

export async function queueDeletionMail(trx: Db, queue: DeletionQueue, notice: Notice) {
  if (!trx.isTransaction || !(await queue.enqueue(name, notice, { transaction: trx })))
    throw new Error('Could not queue account notice')
}

export function digest(secret: string, ...parts: unknown[]) {
  return createHmac('sha256', secret)
    .update(JSON.stringify(['account-deletion', ...parts]))
    .digest('hex')
}
export function signature(secret: string, p: Selectable<DeletionProofs>) {
  return digest(
    secret,
    p.id,
    p.action,
    p.user_id,
    p.session_id,
    p.browser_digest,
    p.mailbox_digest,
    p.revision,
  )
}
export function deadlines(r: Pick<Selectable<DeletionRequests>, 'cancel_before' | 'purge_before'>) {
  return { cancelBefore: r.cancel_before.toISOString(), purgeBefore: r.purge_before.toISOString() }
}
export function warning(
  zh: boolean,
  { cancelBefore, purgeBefore }: ReturnType<typeof deadlines>,
  committed = false,
) {
  const preparation = committed ? '' : zh ? '请先导出预约。' : 'Export your bookings first. '
  return zh
    ? `访问权限立即停止。您可以在 ${cancelBefore}（UTC，28 天）之前取消。之后删除不可撤销。我们会在 ${purgeBefore}（UTC，30 天）之前删除范围内的在线数据。备份最多再保留 30 天。${preparation}需要您主持的未来会议将取消。导入的预约只移除本地副本，请在来源系统中管理。已发送的副本无法收回，外部副本可能仍会保留。取消删除后仍须重新登录、连接服务并发布。会议取消和退款义务不会撤回。`
    : `Access stops immediately. You can cancel before ${cancelBefore} (UTC, 28 days). After that, deletion is irreversible. We will finish deleting in-scope live data before ${purgeBefore} (UTC, 30 days). Backup copies expire within a further 30 days. ${preparation}Future meetings requiring you will be cancelled. Imported bookings are removed only locally. Manage them at the source. Delivered copies cannot be recalled and external copies may remain. Recovery requires new sign-in, reconnection and republication. Meeting cancellations and refund obligations stand.`
}
export function accountDeletionMailJob(db: Db, secret: string, mailer: Mailer, enabled: boolean) {
  return defineJob({
    name,
    payload,
    handler: async (notice, { signal }) => {
      if (!enabled) return
      const proof =
        notice.kind === 'challenge'
          ? await db
              .selectFrom('deletion_proofs')
              .selectAll()
              .where('id', '=', notice.id)
              .where('consumed_at', 'is', null)
              .where(sql<boolean>`issued_at + interval '10 minutes' > clock_timestamp()`)
              .executeTakeFirst()
          : undefined
      if (notice.kind === 'challenge' && !proof) return
      const generation = proof ? proof.generation : notice.id
      const request = generation
        ? await db
            .selectFrom('deletion_requests')
            .selectAll()
            .where('generation', '=', generation)
            .where('scope', '=', 'account')
            .where('state', '=', notice.kind === 'challenge' ? 'pending' : notice.kind)
            .$if(notice.kind === 'challenge', (q) =>
              q.where('cancel_before', '>', sql<Date>`clock_timestamp()`),
            )
            .executeTakeFirst()
        : undefined
      if (generation && !request) return
      const userId = proof?.user_id ?? request?.subject_id
      if (!userId) return
      const user = await db
        .selectFrom('auth.user as u')
        .leftJoin('profiles as p', 'p.user_id', 'u.id')
        .select(['u.email', 'p.locale'])
        .where('u.id', '=', userId)
        .where('u.emailVerified', '=', true)
        .executeTakeFirst()
      if (!user || (proof && proof.mailbox_digest !== digest(secret, 'mailbox', user.email))) return
      if (
        proof?.session_id &&
        !(await db
          .selectFrom('auth.session')
          .select('id')
          .where('userId', '=', userId)
          .where('id', '=', proof.session_id)
          .where('expiresAt', '>', sql<Date>`clock_timestamp()`)
          .executeTakeFirst())
      )
        return
      const zh = user.locale === 'zh-CN'
      const cancel = proof?.action === 'cancel'
      const subject = proof
        ? cancel
          ? zh
            ? '确认取消账户删除'
            : 'Confirm recovery of your account'
          : zh
            ? '确认删除账户'
            : 'Confirm account deletion'
        : notice.kind === 'cancelled'
          ? zh
            ? '账户删除已取消'
            : 'Account deletion cancelled'
          : zh
            ? '账户正在等待删除'
            : 'Account deletion pending'
      const lines = [subject]
      if (request) {
        lines.push((zh ? '回执 ' : 'Receipt ') + request.receipt)
        const dates = deadlines(request)
        lines.push(
          notice.kind === 'cancelled'
            ? zh
              ? `原取消截止时间 ${dates.cancelBefore}，原删除截止时间 ${dates.purgeBefore}（UTC）。请重新登录、连接服务并发布。已取消的会议不会恢复。`
              : `Previous cancellation deadline ${dates.cancelBefore} and deletion deadline ${dates.purgeBefore} (UTC). Sign in again, reconnect and republish. Cancelled meetings stay cancelled.`
            : warning(zh, dates, true),
        )
      }
      if (proof) {
        if (!request)
          lines.push(
            zh
              ? '以下截止时间为预估值，以确认后的回执为准。'
              : 'These dates are estimates. Your receipt will show the exact deadlines.',
            warning(zh, estimatedDeadlines(proof.issued_at)),
          )
        lines.push(
          zh
            ? '验证码 10 分钟内有效。只能用于上述操作。'
            : 'This code is valid for ten minutes, only for the action above.',
          `${proof.id}.${signature(secret, proof)}`,
        )
      }
      try {
        await mailer.send(
          { sensitive: true, to: user.email, subject, text: lines.join('\n\n') },
          { signal },
        )
      } catch {
        throw new Error('Could not send account notice')
      }
    },
  })
}

export function estimatedDeadlines(at: Date) {
  const after = (hours: number) => new Date(at.getTime() + hours * 3600000).toISOString()
  return { cancelBefore: after(672), purgeBefore: after(720) }
}
