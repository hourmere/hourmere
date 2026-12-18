import { randomUUID } from 'node:crypto'
import {
  alertHostMail,
  type Db,
  evaluateHostMail,
  evidenceHandle,
  hostMailCorrelation,
  hostMailHealth,
  lockHostMailMonitor,
  purgeHostMailJournal,
  recordHostMailFault,
} from '@hourmere/db'
import { defineJob } from '@hourmere/jobs'
import { type Mailer, sendWorkflowSmtpAttempt } from '@hourmere/mail'
import { z } from 'zod'

interface Monitor {
  db: Db
  key: string
  agentTag: string
  agentId: string
  probe?: { mailer: Mailer; recipient: string } | undefined
}

export async function monitorHostMail({ db, key, agentId, agentTag, probe }: Monitor) {
  const work = await db.transaction().execute(async (tx) => {
    const scope_id = await lockHostMailMonitor(tx)
    // Evaluate the *previous* heartbeat before renewing. Recovery never
    // reopens delivery, even after the first good pass following an outage.
    const alerts = await evaluateHostMail(tx, agentTag)
    await purgeHostMailJournal(tx)
    await tx
      .insertInto('host_mail_journal')
      .values({
        scope_id,
        event: 'outcome',
        actor: 'worker',
        reason: 'monitor_heartbeat',
      })
      .execute()
    if (!probe || !(await hostMailHealth(tx, agentTag)).due) return { alerts }
    const reference = randomUUID()
    const to = probe.recipient.replace('@', `+${randomUUID()}@`)
    const correlation = hostMailCorrelation(key, agentId, reference, to)
    await tx
      .insertInto('host_mail_journal')
      .values({
        id: evidenceHandle(correlation),
        scope_id,
        event: 'attempt',
        actor: 'worker',
        reason: 'probe_registered',
        evidence_id: agentTag,
      })
      .execute()
    return { alerts, submission: { correlation, reference, to, mailer: probe.mailer } }
  })
  alertHostMail(work.alerts)
  if (!work.submission) return
  const { correlation, reference, to, mailer } = work.submission
  const result = await sendWorkflowSmtpAttempt(mailer, {
    to,
    hostMailReference: reference,
    sensitive: true,
    subject: 'Hourmere delivery check',
    text: 'Automated sender verification.',
  })
  if (result !== 'sent') {
    const alerts = await db.transaction().execute(async (tx) => {
      await recordHostMailFault(tx, 'proof_failed', correlation)
      return evaluateHostMail(tx, agentTag)
    })
    alertHostMail(alerts)
  }
}

export function hostMailMonitorJob(deps?: Monitor) {
  return defineJob({
    name: 'host-mail-monitor-v1',
    payload: z.strictObject({}),
    policy: 'exclusive',
    ...(deps && { schedule: { cron: '* * * * *', payload: {} } }),
    handler: async () => {
      if (!deps) return
      try {
        await monitorHostMail(deps)
      } catch {
        throw new Error('Host mail monitoring failed')
      }
    },
  })
}
