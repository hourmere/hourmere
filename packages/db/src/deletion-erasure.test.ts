import { randomBytes, randomUUID } from 'node:crypto'
import { PgBoss } from 'pg-boss'
import { describe, expect, it } from 'vitest'
import {
  countDeletionData,
  eraseBatch,
  eraseRoots,
  hasChildResidue,
  hasErasureResidue,
  type PurgeTarget,
} from './deletion-erasure.ts'
import { enableCloudEntitlements } from './entitlements.ts'
import { groupFixture, occupiedSlot } from './group-seats-fixtures.ts'
import { createDb } from './index.ts'
import { createTestDatabase } from './testing.ts'
import { executionFixture } from './workflow-storage-execution-protections.ts'

const url = process.env.DATABASE_URL
const marker = '00000000-0000-0000-0000-000000000000'
describe.skipIf(!url)('deletion erasure', () => {
  it('removes Cloud approvals in bounded batches and preserves mailbox blocks and usage across account erasure', async () => {
    const fixture = await createTestDatabase(url as string)
    const { pool } = fixture
    const db = createDb(pool)
    enableCloudEntitlements(db)
    try {
      const { owner, personal, team, capture } = await executionFixture(pool)
      const { owner: admin } = await executionFixture(pool)
      const scope = randomUUID()
      await pool.query(
        'INSERT INTO host_mail_scopes(id,organization_id,pilot_approved) VALUES ($1,$2,true)',
        [scope, team],
      )
      const sent = await capture(team)
      const approved = await capture(team)
      const other = await capture(team)
      for (const record of [sent, approved, other]) {
        const activation = randomUUID()
        await pool.query(
          `INSERT INTO host_mail_provenance(organization_id,workflow_id,revision,author_user_id,
             activator_user_id,activation_id,instance_generation,organization_generation,activated_at)
           VALUES ($1,$2,1,$3,$4,$5,1,1,now())`,
          [
            team,
            record.workflow,
            record === sent ? owner : admin,
            record === approved ? owner : admin,
            activation,
          ],
        )
        await pool.query(
          `INSERT INTO host_mail_captures(enrollment_id,organization_id,booking_id,workflow_id,
             revision,activation_id,instance_generation,organization_generation)
           VALUES ($1,$2,$3,$4,1,$5,1,1)`,
          [record.enrollment, team, record.booking, record.workflow, activation],
        )
      }
      const mailbox = randomBytes(32)
      await pool.query(
        'INSERT INTO host_mail_blocks(organization_id,mailbox_hash) VALUES ($1,$2),($3,$2)',
        [team, mailbox, personal],
      )
      await pool.query(
        `INSERT INTO host_mail_chain_counts(root_booking_id,organization_id,mailbox_hash,deliveries)
         VALUES ($1,$2,$3,2)`,
        [sent.booking, team, mailbox],
      )
      await pool.query(
        `INSERT INTO host_mail_charges(claim_id,organization_id,scope_id,mailbox_hash,author_hash,activator_hash)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [sent.claim, team, scope, mailbox, randomBytes(32), randomBytes(32)],
      )
      await pool.query(
        `INSERT INTO host_mail_tokens(token_hash,scope_id,claim_id,purpose) VALUES ($1,$2,$3,'report')`,
        [randomBytes(32), scope, sent.claim],
      )
      const charge = async () => (await pool.query('SELECT * FROM host_mail_charges')).rows
      const original = await charge()
      async function erase(account: boolean) {
        const t: PurgeTarget = {
          generation: randomUUID(),
          scope: account ? 'account' : 'organization',
          organizationId: account ? personal : team,
          userId: account ? owner : null,
          email: null,
        }
        await pool.query(
          `INSERT INTO deletion_requests(generation,scope,subject_id,requested_by,state,requested_at,cancel_before,purge_before)
           VALUES ($1,$2,$3,$4,'purging',now()-interval '700 hours',now()-interval '28 hours',now()+interval '20 hours')`,
          [t.generation, t.scope, t.userId ?? t.organizationId, admin],
        )
        await pool.query("INSERT INTO deletion_barriers VALUES ('organization',$1,$2)", [
          t.organizationId,
          t.generation,
        ])
        if (account)
          await pool.query("INSERT INTO deletion_barriers VALUES ('account',$1,$2)", [
            owner,
            t.generation,
          ])
        let phase = 'erase',
          cursor: string | null = null
        for (let i = 0; i < 30; i++) {
          const next = await db.transaction().execute((trx) => eraseBatch(trx, t, phase, cursor, 1))
          if (next.done) break
          expect(next.count).toBe(1)
          phase = next.phase
          cursor = next.cursor
        }
        // The batches must work before the roots' defensive cascades.
        expect(await db.transaction().execute((trx) => hasChildResidue(trx, t))).toBe(false)
        expect((await pool.query('SELECT workflow_id FROM host_mail_provenance')).rows).toEqual(
          account ? [{ workflow_id: other.workflow }] : [],
        )
        expect((await pool.query('SELECT enrollment_id FROM host_mail_captures')).rows).toEqual(
          account ? [{ enrollment_id: other.enrollment }] : [],
        )
        expect((await pool.query('SELECT organization_id FROM host_mail_blocks')).rows).toEqual(
          account ? [{ organization_id: team }] : [],
        )
        expect((await pool.query('SELECT deliveries FROM host_mail_chain_counts')).rows).toEqual(
          account ? [{ deliveries: 2 }] : [],
        )
        expect((await pool.query('SELECT FROM host_mail_tokens')).rowCount).toBe(account ? 1 : 0)
        const retained = account ? original : [{ ...original[0], organization_id: null }]
        expect(await charge()).toEqual(retained)
        await db.transaction().execute(async (trx) => {
          await eraseRoots(trx, t)
          expect(await hasErasureResidue(trx, t)).toBe(false)
        })
        expect(await charge()).toEqual(retained)
      }
      await erase(true)
      await erase(false)
    } finally {
      await fixture.drop()
    }
  })

  it('unlinks a host, leaves the other controller’s records and queues intact, then purges its group', async () => {
    const fixture = await createTestDatabase(url as string)
    const { pool } = fixture
    const db = createDb(pool)
    const boss = new PgBoss({
      connectionString: fixture.url,
      max: 2,
      supervise: false,
      schedule: false,
    })
    try {
      await boss.start()
      await boss.createQueue('booking-notices')
      const f = await groupFixture(pool)
      const { bookings, slot } = await occupiedSlot(f, 2)
      const personal = randomUUID()
      const owned = randomUUID()
      await pool.query(
        `INSERT INTO auth.organization(id,name,slug,"createdAt") VALUES($1,'Private','private',now())`,
        [personal],
      )
      await pool.query('INSERT INTO personal_organizations VALUES ($1,$2)', [f.host, personal])
      await pool.query(
        `INSERT INTO bookings(id,organization_id,title,start_at,end_at,source)
        VALUES ($1,$2,'Owned',now(),now()+interval '1 hour','web')`,
        [owned, personal],
      )
      await pool.query(
        `INSERT INTO sms_deliveries(key_hash,request_hash,recipient_hash,recipient_mask,
        organization_id,provider_message_id,status)
        SELECT decode(repeat(suffix,32),'hex'),decode(repeat('ee',32),'hex'),
          decode(repeat('ab',32),'hex'),'+****12',team,'provider-id','accepted'
        FROM (VALUES ('11',$1::uuid), ('22',$2::uuid)) AS f(suffix,team)`,
        [personal, f.organization],
      )
      const surviving = randomUUID()
      const revoked = randomUUID()
      await pool.query(
        `INSERT INTO bookings(id,organization_id,title,start_at,end_at,source,required_host_user_ids,
        api_key_id,idempotency_key,idempotency_fingerprint,ical_organizer_email,ical_organizer_name,notification_snapshot)
        VALUES ($1,$2,'Collective',now(),now()+interval '1 hour','api',ARRAY[$3,$4]::uuid[],
        $5,'former-owner',decode(repeat('00',32),'hex'),'gone@example.test','Real host','{"calendarReplyOrganizer":"ciphertext","notifications":{"reminders":[],"followUps":[]},"version":1,"executionMode":"legacy_default"}')`,
        [surviving, f.organization, f.host, f.otherHost, revoked],
      )
      await pool.query(
        `INSERT INTO booking_attendees(booking_id,name,email,time_zone,is_booker)
        VALUES ($1,'Keep me','gone@example.test','UTC',true),($2,'Erase me','other@example.test','UTC',true)`,
        [surviving, owned],
      )
      await pool.query(
        `INSERT INTO booking_notifications(booking_id,kind,recipient) VALUES ($1,'confirmed',$2)`,
        [surviving, `host:${f.host}`],
      )
      await boss.send('booking-notices', { actor: { userId: f.host, sessionId: randomUUID() } })
      await boss.send('booking-notices', { bookingId: owned })
      await boss.send('booking-notices', { bookingId: surviving })
      await boss.send('booking-notices', { bookingId: bookings[0] })
      const target: PurgeTarget = {
        userId: f.host,
        organizationId: personal,
        generation: randomUUID(),
        scope: 'account',
        email: 'gone@example.test',
      }
      async function erase(t: PurgeTarget) {
        await pool.query(
          `INSERT INTO deletion_requests(generation,scope,subject_id,requested_by,state,requested_at,cancel_before,purge_before)
          VALUES ($1,$2,$3,$4,'purging',now()-interval '700 hours',now()-interval '28 hours',now()+interval '20 hours')`,
          [t.generation, t.scope, t.userId ?? t.organizationId, f.otherHost],
        )
        if (t.userId) {
          await pool.query(
            "INSERT INTO deletion_work(generation,kind,target_id) VALUES ($1,'audit_identifier',$2)",
            [t.generation, revoked],
          )
          await pool.query("INSERT INTO deletion_barriers VALUES ('account',$1,$2)", [
            t.userId,
            t.generation,
          ])
        }
        await pool.query("INSERT INTO deletion_barriers VALUES ('organization',$1,$2)", [
          t.organizationId,
          t.generation,
        ])
        expect(await db.transaction().execute((trx) => countDeletionData(trx, t))).toBeGreaterThan(
          0,
        )
        let phase = 'erase',
          cursor: string | null = null
        for (let i = 0; i < 40; i++) {
          const next = await db.transaction().execute((trx) => eraseBatch(trx, t, phase, cursor, 2))
          if (next.done) break
          expect(next.cursor).toBeTruthy()
          expect(next.count).toBeLessThanOrEqual(2)
          phase = next.phase
          cursor = next.cursor
        }
        await db.transaction().execute(async (trx) => {
          expect(await hasErasureResidue(trx, t)).toBe(true)
          await eraseRoots(trx, t)
          expect(await hasErasureResidue(trx, t)).toBe(false)
        })
      }
      await erase(target)
      expect(
        (
          await pool.query(`SELECT encode(key_hash,'hex') AS key,status,organization_id,recipient_mask,provider_message_id
        FROM sms_deliveries ORDER BY key_hash`)
        ).rows,
      ).toEqual([
        {
          key: '11'.repeat(32),
          status: 'expired',
          organization_id: null,
          recipient_mask: null,
          provider_message_id: null,
        },
        {
          key: '22'.repeat(32),
          status: 'accepted',
          organization_id: f.organization,
          recipient_mask: '+****12',
          provider_message_id: 'provider-id',
        },
      ])
      expect(
        (await pool.query('SELECT * FROM bookings WHERE id=$1', [surviving])).rows[0],
      ).toMatchObject({
        required_host_user_ids: [marker, f.otherHost],
        ical_organizer_name: 'Deleted host',
        notification_snapshot: { version: 1, executionMode: 'legacy_default' },
      })
      expect(
        (await pool.query('SELECT notification_snapshot FROM bookings WHERE id=$1', [surviving]))
          .rows[0].notification_snapshot,
      ).not.toHaveProperty('calendarReplyOrganizer')
      expect(
        (await pool.query('SELECT * FROM bookings WHERE id=$1', [surviving])).rows[0],
      ).toMatchObject({
        status: 'confirmed',
        api_key_id: null,
        idempotency_key: null,
        idempotency_fingerprint: null,
      })
      expect(
        (await pool.query('SELECT email FROM booking_attendees WHERE booking_id=$1', [surviving]))
          .rows,
      ).toEqual([{ email: 'gone@example.test' }])
      expect(
        (await pool.query('SELECT host_user_id FROM group_slots WHERE id=$1', [slot])).rows,
      ).toEqual([{ host_user_id: marker }])
      expect((await pool.query('SELECT FROM booking_notifications')).rowCount).toBe(0)
      expect(
        (await pool.query("SELECT FROM pgboss.job WHERE name='booking-notices'")).rowCount,
      ).toBe(2)
      await erase({
        userId: null,
        organizationId: f.organization,
        generation: randomUUID(),
        scope: 'organization',
        email: null,
      })
      expect((await pool.query('SELECT FROM bookings')).rowCount).toBe(0)
      expect((await pool.query("SELECT FROM sms_deliveries WHERE status='expired'")).rowCount).toBe(
        2,
      )
      expect(
        (await pool.query("SELECT FROM pgboss.job WHERE name='booking-notices'")).rowCount,
      ).toBe(0)
      expect(
        (await pool.query('SELECT FROM auth."user" WHERE id=$1', [f.otherHost])).rowCount,
      ).toBe(1)
    } finally {
      await boss.stop()
      await fixture.drop()
    }
  })
})
