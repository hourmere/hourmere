import { randomBytes, randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { hostMailMetrics, hostMailThresholds } from './host-mail-metrics.ts'
import { createDb } from './index.ts'
import { createTestDatabase } from './testing.ts'
import { executionFixture } from './workflow-storage-execution-protections.ts'

const organization = {
  organizationId: randomUUID(),
  n: 0,
  complaints: 0,
  hard: 0,
  soft: 0,
  hard24h: 0,
  reportMailboxes: 0,
  unreviewedComplaints: 0,
}
const instance = { ...organization, organizationId: null }

describe('Cloud custom sender thresholds', () => {
  it('uses absolute incidents only for an organization, even without a rate cohort', () => {
    for (const [signal, count, stop] of [
      ['unreviewedComplaints', 1, 'complaint'],
      ['reportMailboxes', 2, 'reports'],
      ['hard24h', 3, 'hard_count'],
    ] as const) {
      expect(hostMailThresholds({ ...organization, [signal]: count - 1 }).stop).toBeNull()
      expect(hostMailThresholds({ ...organization, [signal]: count }).stop).toBe(stop)
      expect(hostMailThresholds({ ...instance, [signal]: count }).stop).toBeNull()
    }
    expect(
      hostMailThresholds({ ...organization, unreviewedComplaints: 1, reportMailboxes: 2 }).stop,
    ).toBe('reports')
  })

  it('needs both complaints and the sender rate, including the exact one per thousand', () => {
    expect(hostMailThresholds({ ...instance, n: 999, complaints: 1 }).stop).toBeNull()
    expect(hostMailThresholds({ ...instance, n: 2001, complaints: 2 }).stop).toBeNull()
    expect(hostMailThresholds({ ...instance, n: 2000, complaints: 2 }).stop).toBe('complaint_rate')
    expect(hostMailThresholds({ ...organization, n: 20, complaints: 2 }).stop).toBeNull()
  })

  for (const [scope, minimum, label] of [
    [organization, 20, 'organization'],
    [instance, 100, 'instance'],
  ] as const) {
    it(`checks the ${label} hard rate and sample size inclusively`, () => {
      const row = { ...scope, n: minimum, hard: minimum / 20 }
      expect(hostMailThresholds({ ...row, n: minimum - 1 }).stop).toBeNull()
      expect(hostMailThresholds({ ...row, n: minimum + 1 }).stop).toBeNull()
      expect(hostMailThresholds(row).stop).toBe('hard_rate')
    })

    it(`alerts before suspending the ${label} on soft bounces`, () => {
      const evaluate = (n: number, soft: number) => hostMailThresholds({ ...scope, n, soft })
      expect(evaluate(19, 2)).toEqual({ softAlert: false, stop: null })
      expect(evaluate(21, 2)).toEqual({ softAlert: false, stop: null })
      expect(evaluate(20, 2)).toEqual({ softAlert: true, stop: null })
      expect(evaluate(49, 10)).toEqual({ softAlert: true, stop: null })
      expect(evaluate(51, 10)).toEqual({ softAlert: true, stop: null })
      expect(evaluate(50, 10)).toEqual({ softAlert: true, stop: 'soft_rate' })
    })
  }
})

const serverUrl = process.env.DATABASE_URL
it.skipIf(!serverUrl)(
  'rolls up distinct claims by send time and incidents by receipt across scopes and erasure',
  async () => {
    const owned = await createTestDatabase(serverUrl as string)
    try {
      const { pool } = owned
      const db = createDb(pool)
      const f = await executionFixture(pool)
      const scope = async (organizationId: string) => {
        const scopeId = randomUUID()
        await db
          .insertInto('host_mail_scopes')
          .values({ id: scopeId, organization_id: organizationId })
          .execute()
        return { scopeId, organizationId }
      }
      const a = await scope(f.team)
      const b = await scope(f.otherTeam)
      const mailbox = randomBytes(32)
      const charge = async (target = a, digest = mailbox) => {
        const { claim } = await f.capture(target.organizationId)
        const key = { scope_id: target.scopeId, claim_id: claim }
        await db
          .insertInto('host_mail_charges')
          .values({
            ...key,
            organization_id: target.organizationId,
            mailbox_hash: digest,
            author_hash: randomBytes(32),
            activator_hash: randomBytes(32),
          })
          .execute()
        return key
      }
      const attempt = async (
        key: Awaited<ReturnType<typeof charge>>,
        outcome: string,
        hours = 48,
      ) => {
        const attempt_id = randomUUID()
        const correlation_hash = randomBytes(32)
        await pool.query(
          `INSERT INTO host_mail_attempts(id,scope_id,claim_id,outcome,attempted_at,correlation_hash)
        VALUES ($1,$2,$3,$4,now()-make_interval(hours=>$5),$6)`,
          [attempt_id, key.scope_id, key.claim_id, outcome, hours, correlation_hash],
        )
        return async (type: string, age = 0) => {
          const event = randomUUID()
          await pool.query(
            `INSERT INTO mail_feedback_events(provider_event_id,event_type,recipient_hash,occurred_at,cleared)
          VALUES ($1,$2,$3,now()-interval '30 days',true)`,
            [event, type, mailbox],
          )
          await pool.query(
            `INSERT INTO host_mail_feedback(provider_event_id,scope_id,attempt_id,correlation_hash,received_at)
          VALUES ($1,$2,$3,$4,now()-make_interval(hours=>$5))`,
            [event, key.scope_id, attempt_id, correlation_hash, age],
          )
          return attempt_id
        }
      }
      expect(await hostMailMetrics(db, a.scopeId)).toMatchObject([
        {
          ...a,
          n: 0,
          complaintRate: null,
          hardRate: null,
          softRate: null,
          maxLagSeconds: null,
          skips: {},
        },
      ])

      const first = await charge()
      const second = await charge()
      const late = await charge(a, randomBytes(32))
      const expired = await charge(a, randomBytes(32))
      await attempt(first, 'known_not_sent')
      const accepted = await attempt(first, 'accepted')
      await accepted('hard_bounce', 25)
      await accepted('hard_bounce', 1)
      await accepted('soft_bounce')
      await accepted('complaint')
      const proved = await attempt(second, 'delivery_unknown')
      await proved('soft_bounce')
      await proved('soft_bounce')
      await attempt(await charge(), 'delivery_unknown')
      const old = await attempt(late, 'accepted', 192)
      await old('hard_bounce')
      await old('complaint')
      for (const outcome of ['known_not_sent', 'rejected', 'skipped', 'dispatching'])
        await attempt(expired, outcome)
      await attempt(await charge(b), 'accepted')
      await db.insertInto('host_mail_reports').values([first, second]).execute()
      expect(await hostMailMetrics(db, a.scopeId)).toMatchObject([{ reportMailboxes: 1 }])
      await db.insertInto('host_mail_reports').values(late).execute()
      await pool.query(
        `INSERT INTO host_mail_reports(scope_id,claim_id,reported_at) VALUES ($1,$2,now()-interval '169 hours')`,
        [a.scopeId, expired.claim_id],
      )
      await pool.query(
        `INSERT INTO host_mail_journal(scope_id,event,reason) VALUES ($1,'denial','blocked'),($1,'outcome','skipped')`,
        [a.scopeId],
      )

      const all = await hostMailMetrics(db)
      expect(all).toHaveLength(3)
      expect(all.find((row) => row.scopeId === a.scopeId)).toMatchObject({
        ...a,
        n: 2,
        hard: 1,
        soft: 2,
        complaints: 1,
        unknown: 1,
        hard24h: 1,
        unreviewedComplaints: 2,
        lateComplaints: 1,
        latestLateClaim: late.claim_id,
        reportMailboxes: 2,
        hardRate: 0.5,
        softRate: 1,
        complaintRate: 0.5,
        skips: { blocked: 1, skipped: 1 },
      })
      expect(all.find((row) => row.scopeId === b.scopeId)).toMatchObject({
        ...b,
        n: 1,
        hard: 0,
        soft: 0,
        complaints: 0,
        unknown: 0,
        hard24h: 0,
        reportMailboxes: 0,
        skips: {},
      })
      const sender = all.find((row) => row.organizationId === null)
      expect(sender).toMatchObject({
        n: 3,
        hardRate: 1 / 3,
        softRate: 2 / 3,
        complaintRate: 1 / 3,
        unknown: 1,
        reportMailboxes: 2,
      })
      expect(sender?.maxLagSeconds).toBeGreaterThanOrEqual(192 * 3600)

      await db
        .insertInto('host_mail_journal')
        .values({ scope_id: a.scopeId, event: 'resume', actor: 'operator' })
        .execute()
      await accepted('complaint')
      expect(await hostMailMetrics(db, a.scopeId)).toMatchObject([
        {
          complaints: 1,
          unreviewedComplaints: 0,
          lateComplaints: 0,
          latestLateClaim: null,
        },
      ])
      // An earlier pending incident matched for the first time after review still counts.
      const id = await proved('complaint', 2)
      await db
        .insertInto('host_mail_journal')
        .values({
          scope_id: a.scopeId,
          event: 'outcome',
          reason: 'complaint',
          actor: 'provider',
          evidence_id: id,
        })
        .execute()
      expect(await hostMailMetrics(db, a.scopeId)).toMatchObject([
        { complaints: 2, unreviewedComplaints: 1 },
      ])
      await pool.query('DELETE FROM auth.organization WHERE id=$1', [a.organizationId])
      expect(await hostMailMetrics(db, a.scopeId)).toEqual([])
      expect(await hostMailMetrics(db, sender?.scopeId)).toMatchObject([
        {
          n: 3,
          complaints: 2,
          hard: 1,
          soft: 2,
          unknown: 1,
          reportMailboxes: 2,
        },
      ])
    } finally {
      await owned.drop()
    }
  },
)
