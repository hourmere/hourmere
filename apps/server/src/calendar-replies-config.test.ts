import assert from 'node:assert/strict'
import { createDb } from '@hourmere/db'
import { createTestDatabase } from '@hourmere/db/testing'
import { createFixtures } from '@hourmere/scheduling/testing'
import { describe, expect, it } from 'vitest'
import { loadConfig } from './config.ts'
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

describe('calendar reply startup configuration', () => {
  it('defaults to off with no SMTP or ingress configuration', () => {
    for (const value of [undefined, '', 'false']) {
      expect(loadConfig({ ...base, CALENDAR_REPLIES_ENABLED: value })).toMatchObject({
        CALENDAR_REPLIES_ENABLED: false,
        CALENDAR_REPLY_LOCAL_PART: 'rsvp',
        CALENDAR_REPLY_MAX_BYTES: 1048576,
        CALENDAR_REPLY_RSVP_TRUE: false,
      })
    }
    expect(() => loadConfig({ ...base, CALENDAR_REPLIES_ENABLED: 'yes' })).toThrow(
      /CALENDAR_REPLIES_ENABLED must be true, false or empty/,
    )
  })

  it.each([
    'CALENDAR_REPLY_DOMAIN',
    'CALENDAR_REPLY_INGRESS_SECRET',
    'CALENDAR_REPLY_TRUSTED_AUTHSERV_ID',
    'SMTP_URL',
    'MAIL_FROM',
  ])('requires %s before enabling', (key) => {
    expect(() => loadConfig({ ...enabled, [key]: '' })).toThrow(`${key} is required`)
  })

  it('normalizes the domain and keeps local-part case', () => {
    expect(loadConfig({ ...enabled, CALENDAR_REPLY_LOCAL_PART: 'Replies+Calendar' })).toMatchObject(
      {
        CALENDAR_REPLIES_ENABLED: true,
        CALENDAR_REPLY_DOMAIN: 'replies.example.test',
        CALENDAR_REPLY_LOCAL_PART: 'Replies+Calendar',
      },
    )
  })

  it('reserves address space for the routing token', () => {
    const env = {
      ...enabled,
      CALENDAR_REPLY_LOCAL_PART: 'a'.repeat(41),
      CALENDAR_REPLY_DOMAIN: [63, 62, 62].map((length) => 'a'.repeat(length)).join('.'),
    }
    expect(loadConfig(env).CALENDAR_REPLIES_ENABLED).toBe(true)
    expect(() => loadConfig({ ...env, CALENDAR_REPLY_LOCAL_PART: 'a'.repeat(42) })).toThrow(
      /CALENDAR_REPLY_LOCAL_PART must be at most 41 characters/,
    )
    expect(() =>
      loadConfig({
        ...env,
        CALENDAR_REPLY_DOMAIN: [63, 63, 62].map((length) => 'a'.repeat(length)).join('.'),
      }),
    ).toThrow(/must total at most 230 characters/)
  })
})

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
