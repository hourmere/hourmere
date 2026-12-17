import { randomUUID } from 'node:crypto'
import type { Db, DeletionRequests } from '@hourmere/db'
import type { Mailer } from '@hourmere/mail'
import { type Selectable, sql } from 'kysely'
import type { DeletionQueue } from './account-deletion-mail.ts'
import { deadlines } from './deletion-lifecycle.ts'

export function teamWarning(zh: boolean, dates: ReturnType<typeof deadlines>) {
  const { cancelBefore, purgeBefore } = dates
  return zh
    ? `团队访问权限立即停止。符合条件的所有者可在 ${cancelBefore}（UTC，28 天）之前取消。之后删除不可撤销。我们会在 ${purgeBefore}（UTC，30 天）之前删除范围内的在线数据。备份最多再保留 30 天。团队公开页面将关闭，邀请、密钥和授权将撤销，未来会议将取消。导入的预约只移除本地副本，请在来源系统中管理。外部副本可能仍会保留。恢复后须重新登录、重新连接服务、重新邀请并明确发布。已取消的会议和退款义务不会撤回。个人空间和其他团队不受影响。`
    : `Access stops immediately. Eligible owners can cancel before ${cancelBefore} (UTC, 28 days). After that, deletion is irreversible. We will finish deleting in-scope live data before ${purgeBefore} (UTC, 30 days). Backup copies expire within a further 30 days. Public pages close. Team invitations, keys and grants are revoked. Future team meetings will be cancelled. Manage imported meetings at their source. Only local imports are removed. External copies may remain. Recovery requires new sign-in, reconnection, new invitations and explicit republication. Meeting cancellations and refund obligations stand. Personal spaces and other teams are unaffected.`
}

// Queue an opaque work key, never a list of addresses. The membership reference
// is needed only until delivery. A retried job locks and checks the same intent.
export async function enqueueTeamNotices(
  db: Db,
  queue: DeletionQueue,
  request: Selectable<DeletionRequests>,
  members: readonly { id: string }[],
) {
  const kind = request.state === 'pending' ? 'team_pending' : 'team_cancelled'
  for (const member of members) {
    const id = randomUUID()
    await db
      .insertInto('deletion_work')
      .values({
        generation: request.generation,
        kind,
        target_id: id,
        payload: { memberId: member.id },
      })
      .execute()
    if (
      !db.isTransaction ||
      !(await queue.enqueue(
        'account-deletion-email',
        { kind: 'team', id, generation: request.generation },
        { transaction: db },
      ))
    )
      throw new Error('Could not queue team notice')
  }
}

export async function sendTeamNotice(
  db: Db,
  mailer: Mailer,
  notice: { id: string; generation: string },
  signal: AbortSignal,
) {
  await db.transaction().execute(async (trx) => {
    const work = await trx
      .selectFrom('deletion_work')
      .select(['kind', sql<string>`payload->>'memberId'`.as('memberId')])
      .where('generation', '=', notice.generation)
      .where('target_id', '=', notice.id)
      .where('kind', 'in', ['team_pending', 'team_cancelled'])
      .where('completed_at', 'is', null)
      .forUpdate()
      .executeTakeFirst()
    if (!work) return
    const request = await trx
      .selectFrom('deletion_requests')
      .selectAll()
      .where('scope', '=', 'organization')
      .where('generation', '=', notice.generation)
      .forShare()
      .executeTakeFirstOrThrow()
    const recipient = await trx
      .selectFrom('auth.member as m')
      .innerJoin('auth.organization as o', 'o.id', 'm.organizationId')
      .innerJoin('auth.user as u', 'u.id', 'm.userId')
      .leftJoin('profiles as p', 'p.user_id', 'u.id')
      .select(['o.name', 'u.email', 'p.locale'])
      .where('m.id', '=', work.memberId)
      .where('o.id', '=', request.subject_id)
      .where('u.emailVerified', '=', true)
      .executeTakeFirst()
    // A fast recovery can overtake the pending job. The cancellation message
    // includes the original request date and both deadlines in that case.
    if (recipient && (work.kind === 'team_cancelled' || request.state === 'pending')) {
      const zh = recipient.locale === 'zh-CN'
      const cancelled = work.kind === 'team_cancelled'
      const subject = cancelled
        ? zh
          ? '团队删除已取消'
          : 'Team deletion cancelled'
        : zh
          ? '团队正在等待删除'
          : 'Team deletion pending'
      const dates = deadlines(request)
      const detail = cancelled
        ? zh
          ? `原取消截止时间 ${dates.cancelBefore}，原删除截止时间 ${dates.purgeBefore}（UTC）。团队配置尚未发布。请重新登录、重新连接服务、邀请并发布。会议取消和退款义务仍然有效。`
          : `Previous cancellation deadline ${dates.cancelBefore} and deletion deadline ${dates.purgeBefore} (UTC). Configuration remains unpublished. Sign in again, reconnect, invite again and republish. Meeting cancellations and refund obligations stand.`
        : teamWarning(zh, dates)
      const text = [
        subject,
        recipient.name,
        `${zh ? '请求时间' : 'Requested at'} ${request.requested_at.toISOString()} UTC`,
        (zh ? '回执 ' : 'Receipt ') + request.receipt,
        detail,
      ].join('\n\n')
      try {
        await mailer.send({ sensitive: true, to: recipient.email, subject, text }, { signal })
      } catch {
        throw new Error('Could not send team notice')
      }
    }
    await trx
      .updateTable('deletion_work')
      .set({ completed_at: sql`clock_timestamp()`, payload: {} })
      .where('generation', '=', notice.generation)
      .where('kind', '=', work.kind)
      .where('target_id', '=', notice.id)
      .execute()
  })
}
