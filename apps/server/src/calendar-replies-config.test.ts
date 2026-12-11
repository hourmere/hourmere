import assert from 'node:assert/strict'
import { createDb } from '@hourmere/db'
import { createTestDatabase } from '@hourmere/db/testing'
import { createFixtures } from '@hourmere/scheduling/testing'
import { expect, it } from 'vitest'
import { startServer } from './server.ts'

const base = {
  DATABASE_URL: 'postgres://synthetic@127.0.0.1:9/config',
  BETTER_AUTH_SECRET: 'synthetic-calendar-reply-config-secret',
}
const enabled = {
  ...base,
  CALENDAR_REPLIES_ENABLED: 'true',
  CALENDAR_REPLY_DOMAIN: 'Replies.Example.test',
  CALENDAR_REPLY_INGRESS_SECRET: 'synthetic-calendar-reply-ingress-secret',
  CALENDAR_REPLY_TRUSTED_AUTHSERV_ID: 'mail.example.test',
  SMTP_URL: 'smtp://127.0.0.1:1',
  MAIL_FROM: 'Hourmere <bookings@example.test>',
}

const databaseUrl = process.env.DATABASE_URL

it.skipIf(!databaseUrl)(
  'wires the operator flag into ordinary REST booking creation',
  async () => {
    assert(databaseUrl)
    const owned = await createTestDatabase(databaseUrl, undefined, { tag: 'reply_config' })
    try {
      const db = createDb(owned.pool)
      const fixtures = createFixtures(db)
      const host = await fixtures.host({ handle: 'reply-test-host', timeZone: 'UTC' })
      await fixtures.schedule(host.userId, { timeZone: 'UTC' })
      const slug = 'calendar-replies'
      await fixtures.eventType(host.organizationId, host.userId, { slug })

      for (const value of ['false', 'true']) {
        const server = await startServer({
          ...enabled,
          DATABASE_URL: owned.url,
          CALENDAR_REPLIES_ENABLED: value,
          PUBLIC_URL: 'http://localhost',
          HOURMERE_ROLE: 'web',
          SIGNUP: 'closed',
          PORT: '0',
        })
        try {
          const page = `http://127.0.0.1:${server.port}/api/v1/public/${host.handle}/${slug}`
          const now = Temporal.Now.instant()
          const slots = await fetch(`${page}/slots?start=${now}&end=${now.add({ hours: 168 })}`)
          expect(slots.status).toBe(200)
          const { data } = (await slots.json()) as { data: { start: string }[] }
          const start = data[0]?.start
          assert(start)
          const response = await fetch(`${page}/bookings`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              start,
              invitee: {
                name: 'Synthetic invitee',
                email: 'invitee@example.test',
                timeZone: 'UTC',
              },
            }),
          })
          expect(response.status).toBe(201)
          const { booking } = (await response.json()) as { booking: { id: string } }
          const row = await db
            .selectFrom('bookings')
            .select(['calendar_reply_eligible', 'calendar_reply_token_digest'])
            .where('id', '=', booking.id)
            .executeTakeFirstOrThrow()
          expect(row.calendar_reply_eligible).toBe(value === 'true')
          if (value === 'true') expect(row.calendar_reply_token_digest).toMatch(/^[a-f0-9]{64}$/)
          else expect(row.calendar_reply_token_digest).toBeNull()
        } finally {
          await server.close()
        }
      }
    } finally {
      await owned.drop()
    }
  },
  60_000,
)
