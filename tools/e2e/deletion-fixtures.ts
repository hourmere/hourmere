import { createHmac, randomBytes } from 'node:crypto'
import { createServer } from 'node:net'
import { fileURLToPath } from 'node:url'
import { LANGUAGE_COOKIE } from '@hourmere/core/language'
import { createDb } from '@hourmere/db'
import { createTestDatabase } from '@hourmere/db/testing'
import { createFixtures } from '@hourmere/scheduling/testing'
import type { Locator } from '@playwright/test'
import type { RunningServer } from '../../apps/server/src/server.ts'
import { fakeSmtpServer } from '../../packages/mail/src/smtp-testing.ts'
import { startFixtureServer } from './fixture-server.ts'
import { test as base, expect } from './fixtures.ts'
import { fillPrivate } from './keycloak/browser.ts'
import { listenOwned, type OwnedListener } from './listeners.ts'
import { smtpTextBody } from './smtp-text-body.ts'

export { expect }

export interface DeletionFixture {
  url: string
  language: 'en' | 'zh-CN'
  slug: string
  ownerEmail: string
  signIn: (role: 'owner' | 'admin', personal?: boolean) => Promise<void>
  pasteProof: (input: Locator, kind: 'account' | 'team') => Promise<void>
  checkNotices: (
    request: { receipt: string; cancelBefore: string; purgeBefore: string },
    count: number,
  ) => Promise<void>
  states: () => Promise<string[]>
}

export const test = base.extend<{
  deployment: 'cloud' | 'self-hosted'
  deletionEnabled: boolean
  deletion: DeletionFixture
}>({
  deployment: ['self-hosted', { option: true }],
  deletionEnabled: [true, { option: true }],
  deletion: async ({ context, deployment, deletionEnabled }, use, testInfo) => {
    const bootstrap = process.env.HOURMERE_E2E_BOOTSTRAP_URL
    if (!bootstrap) throw new Error('Deletion tests require HOURMERE_E2E_BOOTSTRAP_URL')
    const owned = await createTestDatabase(bootstrap, undefined, { tag: 'deletion_browser' })
    let listener: OwnedListener | undefined
    let smtpListener: OwnedListener | undefined
    let app: RunningServer | undefined
    try {
      const db = createDb(owned.pool)
      const fixture = createFixtures(db)
      const actors = {
        owner: await fixture.host({ name: 'Deletion Owner' }),
        admin: await fixture.host({ name: 'Deletion Admin' }),
      }
      const language = testInfo.project.name === 'mobile' ? 'zh-CN' : 'en'
      const slug = 'deletion-team'
      const team = await fixture.organization(slug)
      const email = (role: string) => `${role}@hourmere.invalid`
      for (const [role, { userId }] of Object.entries(actors)) {
        await fixture.member(userId, team, role)
        await db
          .updateTable('auth.user')
          .set({ email: email(role) })
          .where('id', '=', userId)
          .execute()
        await db
          .updateTable('profiles')
          .set({ locale: language })
          .where('user_id', '=', userId)
          .execute()
      }
      const cloud = deployment === 'cloud'
      if (cloud) {
        await db
          .insertInto('organization_entitlements')
          .values(
            [team, actors.owner.organizationId, actors.admin.organizationId].map(
              (organization_id) => ({
                organization_id,
                plan: organization_id === team ? 'team' : 'free',
              }),
            ),
          )
          .execute()
      }
      const smtp = fakeSmtpServer()
      smtpListener = await listenOwned(smtp.server)
      listener = await listenOwned(createServer({ allowHalfOpen: true }))
      const { url } = listener
      const secret = randomBytes(32).toString('base64url')
      app = await startFixtureServer(listener, {
        DATABASE_URL: owned.url,
        BETTER_AUTH_SECRET: secret,
        HOURMERE_DEPLOYMENT: deployment,
        SIGNUP: cloud ? 'open' : 'closed',
        ...(cloud && { CLOUD_DEFAULT_PLAN: 'free', FOLLOW_UP_HOST_NOTES_ENABLED: 'false' }),
        HOURMERE_ROLE: deletionEnabled ? 'all' : 'web',
        ...(deletionEnabled && { ACCOUNT_DELETION_ENABLED: 'true' }),
        TEAM_OWNERSHIP_TRANSFER_ENABLED: 'true',
        SMTP_URL: `smtp://127.0.0.1:${smtpListener.port}`,
        MAIL_FROM: 'Hourmere Fixture <fixture@hourmere.invalid>',
        WEB_DIST:
          process.env.HOURMERE_E2E_WEB_DIST ??
          fileURLToPath(new URL('../../apps/web/dist', import.meta.url)),
      })
      let external = 0
      await context.route('**/*', (route) => {
        if (new URL(route.request().url()).origin === url) return route.continue()
        external++
        return route.abort('blockedbyclient')
      })
      let cursor = 0
      const addressedTo = (message: string, role: string) =>
        message.split(/\r?\n/).some((line) => /^To: /i.test(line) && line.includes(email(role)))
      await use({
        url,
        language,
        slug,
        ownerEmail: email('owner'),
        async signIn(role, personal = false) {
          const { userId, organizationId } = actors[role]
          const token = randomBytes(24).toString('base64url')
          await db
            .insertInto('auth.session')
            .values({
              userId,
              activeOrganizationId: personal ? organizationId : team,
              token,
              updatedAt: new Date(),
              expiresAt: new Date(Date.now() + 3_600_000),
            })
            .execute()
          const signature = createHmac('sha256', secret).update(token).digest('base64')
          await context.addCookies([
            {
              name: 'better-auth.session_token',
              value: encodeURIComponent(`${token}.${signature}`),
              url,
              httpOnly: true,
              sameSite: 'Lax',
            },
            { name: LANGUAGE_COOKIE, value: language, url },
          ])
        },
        async pasteProof(input, kind) {
          // Only read newly delivered owner mail. Never include a proof in a test diagnostic.
          let proof: string | undefined
          await expect
            .poll(
              () => {
                while (cursor < smtp.received.messages.length) {
                  const message = smtp.received.messages[cursor++]
                  if (!message || !addressedTo(message, 'owner')) continue
                  proof = smtpTextBody(message)
                    .split(/\r?\n/)
                    .find((line) =>
                      kind === 'team'
                        ? line.startsWith(`${url}/app/mailbox-proof#`)
                        : /^[a-f0-9-]{36}\.[a-f0-9]{64}$/.test(line),
                    )
                  if (proof) break
                }
                return Boolean(proof)
              },
              { message: 'A new proof should reach the verified owner mailbox' },
            )
            .toBe(true)
          if (!proof) throw new Error('Missing proof')
          await fillPrivate(input, proof)
        },
        async checkNotices({ receipt, cancelBefore, purgeBefore }, count) {
          await expect
            .poll(
              () => {
                const messages = smtp.received.messages.filter((m) =>
                  [receipt, cancelBefore, purgeBefore].every((value) =>
                    smtpTextBody(m).includes(value),
                  ),
                )
                return ['owner', 'admin'].every(
                  (role) =>
                    messages.filter(
                      (m) =>
                        addressedTo(m, role) &&
                        !addressedTo(m, role === 'owner' ? 'admin' : 'owner'),
                    ).length === count,
                )
              },
              {
                message: 'Both members should receive separate notices containing the team receipt',
              },
            )
            .toBe(true)
        },
        async states() {
          return (
            await db
              .selectFrom('deletion_requests')
              .select(['scope', 'state'])
              .orderBy('scope')
              .execute()
          ).map((row) => `${row.scope}:${row.state}`)
        },
      })
      expect(external).toBe(0)
    } finally {
      try {
        await app?.close()
      } finally {
        try {
          await Promise.all([listener?.close(), smtpListener?.close()])
        } finally {
          await owned.drop()
        }
      }
    }
  },
})
