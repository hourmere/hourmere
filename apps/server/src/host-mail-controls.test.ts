import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { runInNewContext } from 'node:vm'
import { interfaceLanguages } from '@hourmere/core/language'
import { createDb, type Db, purgeHostMailEvidence } from '@hourmere/db'
import { createTestDatabase, type TestDatabase } from '@hourmere/db/testing'
import { applyHostMailControl } from '@hourmere/workflows'
import { Hono } from 'hono'
import { sql } from 'kysely'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { executionFixture } from '../../../packages/db/src/workflow-storage-execution-protections.ts'
import { issueHostMailControls } from '../../../packages/workflows/src/host-mail-controls.ts'
import { registerHostMailControls } from './host-mail-controls.ts'
import { hostMailControlWords } from './i18n/host-mail-controls.ts'
import { inlineAsset } from './sign-in-confirm-testing.ts'

const publicUrl = 'https://schedule.example'
const stop = '/booking/host-mail/stop'
const report = '/booking/host-mail/report'
const key = randomBytes(32).toString('hex')
const secret = () => randomBytes(32).toString('base64url')
const headers = {
  Origin: publicUrl,
  'Sec-Fetch-Site': 'same-origin',
  'Content-Type': 'application/json',
}
const activation = {
  'Sec-Fetch-Site': 'cross-site',
  'Sec-Fetch-Dest': 'document',
  'Sec-Fetch-Mode': 'navigate',
  'Sec-Fetch-User': '?1',
}
function server(db = {} as Db) {
  const app = new Hono()
  registerHostMailControls(app, { db, key, publicUrl })
  return app
}

const post = (app: Hono, path: string, token: string, extra = {}) =>
  app.request(path, { method: 'POST', headers, body: JSON.stringify({ token, ...extra }) })

// Run the page's actual CSP-pinned code. A script calling button.click() cannot
// synthesize a trusted event. A new document can have no local userActivation.
async function visit(path: string, headers: Record<string, string>, preview = false) {
  const response = await server().request(path, { headers })
  const html = await response.text()
  const token = secret()
  const location = { pathname: path, hash: `#${token}` }
  let click: ((event: { isTrusted: boolean }) => void) | undefined
  const action = {
    hidden: true,
    disabled: false,
    addEventListener: (name: string, callback: typeof click) => {
      if (name === 'click') click = callback
    },
  }
  const status = { dataset: { received: 'ok', unavailable: 'unavailable' } }
  const document = {
    visibilityState: 'visible',
    prerendering: preview,
    body: { dataset: { activated: /data-activated="(true|false)"/.exec(html)?.[1] } },
    getElementById: (id: string) => (id === 'action' ? action : status),
  }
  const top = {}
  let posts = 0
  let valid = false
  runInNewContext(inlineAsset(html, 'script'), {
    document,
    location,
    window: { self: top, top },
    history: {
      replaceState: (_: unknown, _title: string, destination: string) => {
        if (destination === path) location.hash = ''
      },
    },
    fetch: async (url: string, init: RequestInit) => {
      posts++
      valid =
        !location.hash &&
        url === path &&
        init.body === JSON.stringify({ token }) &&
        init.method === 'POST' &&
        init.credentials === 'omit' &&
        init.redirect === 'error' &&
        init.mode === undefined &&
        init.cache === 'no-store' &&
        init.referrerPolicy === 'no-referrer'
      return { ok: true }
    },
  })
  expect(location.hash.length).toBe(0)
  return {
    action,
    click: (isTrusted: boolean) => click?.({ isTrusted }),
    submitted: () => ({ posts, valid }),
  }
}

describe.each([stop, report])('private host mail link %s', (path) => {
  it('serves inert GET and HEAD in every public language, with no cookies or external content', async () => {
    const app = server()
    const head = await app.request(path, { method: 'HEAD', headers: activation })
    expect(head.status).toBe(200)
    expect(await head.text()).toBe('')
    for (const code of interfaceLanguages('public')) {
      const response = await app.request(path, { headers: { 'Accept-Language': code } })
      const html = await response.text()
      expect(html).toContain(hostMailControlWords[code].effect)
      expect(html).toContain(hostMailControlWords[code][path === stop ? 'unsubscribe' : 'report'])
      expect(response.headers.has('set-cookie')).toBe(false)
      expect(response.headers.get('cache-control')).toBe('no-store')
      expect(response.headers.get('referrer-policy')).toBe('no-referrer')
      const policy = response.headers.get('content-security-policy')
      for (const type of ['script', 'style'] as const)
        expect(policy).toContain(
          createHash('sha256').update(inlineAsset(html, type)).digest('base64'),
        )
      expect(policy).toContain("frame-ancestors 'none'")
      expect(html).not.toMatch(/<(?:script|img|link|form)[^>]*(?:src|href|action)=/)
    }
  })

  it('submits once on an activated link navigation and waits for a trusted click on previews', async () => {
    const active = await visit(path, activation)
    expect(active.submitted()).toEqual({ posts: 1, valid: true })
    active.click(true)
    expect(active.submitted().posts).toBe(1)
    for (const headers of [
      {},
      { ...activation, 'Sec-Fetch-User': '' },
      { ...activation, 'Sec-Purpose': 'prefetch' },
      { ...activation, 'Sec-Fetch-Site': 'none' },
    ]) {
      const inactive = await visit(path, headers)
      expect(inactive.action.hidden).toBe(false)
      inactive.click(false)
      expect(inactive.submitted().posts).toBe(0)
      inactive.click(true)
      inactive.click(true)
      expect(inactive.submitted()).toEqual({ posts: 1, valid: true })
    }
    expect((await visit(path, activation, true)).submitted().posts).toBe(0)
  })

  it('enforces configured origin, same-origin metadata, strict JSON and 1 KiB streamed and declared limits', async () => {
    const app = server()
    const send = (extra: Record<string, string>, body = '{}') =>
      app.request(path, { method: 'POST', headers: { ...headers, ...extra }, body })
    expect((await send({ Origin: 'https://team.example' })).status).toBe(403)
    expect((await send({ 'Sec-Fetch-Site': 'same-site' })).status).toBe(403)
    expect((await send({ 'Content-Type': 'text/plain' })).status).toBe(415)
    expect((await send({ 'Content-Length': '1025' })).status).toBe(413)
    expect((await send({}, ' '.repeat(1025))).status).toBe(413)
    expect((await post(app, `${path}?token=invalid`, secret())).status).toBe(400)
    expect((await send({}, '{')).status).toBe(400)
    expect((await post(app, path, secret(), { organizationId: randomUUID() })).status).toBe(400)
    expect(await (await post(app, path, 'invalid')).json()).toEqual({ received: true })
    expect((await post(app, path, secret())).status).toBe(503)
  })
})

describe.skipIf(!process.env.DATABASE_URL)('durable recipient controls', () => {
  let database: TestDatabase
  let db: Db
  beforeAll(async () => {
    database = await createTestDatabase(process.env.DATABASE_URL as string)
    db = createDb(database.pool)
  })
  afterAll(async () => database?.drop())

  async function fixture() {
    const f = await executionFixture(database.pool)
    const { claim } = await f.capture()
    const { id } = await db
      .insertInto('host_mail_scopes')
      .values({ organization_id: f.team, suspended: true })
      .returning('id')
      .executeTakeFirstOrThrow()
    const hash = randomBytes(32)
    await db
      .insertInto('host_mail_charges')
      .values({
        scope_id: id,
        claim_id: claim,
        organization_id: f.team,
        mailbox_hash: hash,
        author_hash: randomBytes(32),
        activator_hash: randomBytes(32),
      })
      .execute()
    const issue = () =>
      db
        .transaction()
        .execute((trx) =>
          issueHostMailControls(trx, { scopeId: id, claimId: claim, publicUrl, key }),
        )
    const links = await issue()
    const unsubscribe = new URL(links.unsubscribe)
    const complaint = new URL(links.report)
    expect(unsubscribe.origin + unsubscribe.pathname).toBe(publicUrl + stop)
    expect(complaint.origin + complaint.pathname).toBe(publicUrl + report)
    expect(unsubscribe.hash.length === 44 && unsubscribe.hash !== complaint.hash).toBe(true)
    const blocks = () =>
      db
        .selectFrom('host_mail_blocks')
        .where('mailbox_hash', '=', hash)
        .select('organization_id')
        .execute()
    return {
      blocks,
      claim,
      issue,
      id,
      f,
      unsubscribe: unsubscribe.hash.slice(1),
      complaint: complaint.hash.slice(1),
    }
  }

  it('accepts one action per purpose across replicas while suspended and keeps the block after expiry', async () => {
    const { f, claim, id, blocks, issue, unsubscribe, complaint } = await fixture()
    const app = server(db)
    const other = server(createDb(database.pool))
    expect((await post(app, stop, unsubscribe, { organizationId: f.otherTeam })).status).toBe(400)
    for (const response of [
      await post(app, report, unsubscribe),
      await post(app, stop, complaint),
      await post(app, stop, secret()),
    ])
      expect(await response.json()).toEqual({ received: true })
    expect(await blocks()).toEqual([])
    const requests = async (path: string, token: string) => {
      const responses = await Promise.all(
        [app, other, app, other].map((replica) => post(replica, path, token)),
      )
      for (const response of responses) expect(await response.json()).toEqual({ received: true })
    }
    const reports = () =>
      db.selectFrom('host_mail_reports').where('scope_id', '=', id).select('claim_id').execute()
    const alert = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      await requests(stop, unsubscribe)
      expect(await reports()).toHaveLength(0)
      expect(alert.mock.calls.length).toBe(0)
      expect(await blocks()).toEqual([{ organization_id: f.team }])
      await expect(issue()).rejects.toThrow('already consumed')
      await requests(report, complaint)
      expect(await reports()).toEqual([{ claim_id: claim }])
      expect(alert.mock.calls.length).toBe(1)
      expect(
        /^\S+ ERROR host-mail report [a-f\d-]{36}$/.test(String(alert.mock.calls[0]?.[0])),
      ).toBe(true)
    } finally {
      alert.mockRestore()
    }
    const journal = await db
      .selectFrom('host_mail_journal')
      .select(['actor', 'event', 'evidence_id'])
      .where('scope_id', '=', id)
      .orderBy('id')
      .execute()
    expect(journal).toEqual(
      ['unsubscribe', 'report'].map((event) => ({ event, actor: 'recipient', evidence_id: claim })),
    )
    await sql`UPDATE host_mail_tokens SET issued_at=issued_at-interval '31 days',
      used_at=used_at-interval '31 days' WHERE scope_id=${id}`.execute(db)
    await purgeHostMailEvidence(db)
    expect(
      await db
        .selectFrom('host_mail_tokens')
        .select('purpose')
        .where('scope_id', '=', id)
        .execute(),
    ).toHaveLength(0)
    expect(await blocks()).toEqual([{ organization_id: f.team }])
  })

  it('rotates both secrets on retry, expires them at 720 hours and permits report alone', async () => {
    const { blocks, issue, id, f, unsubscribe, complaint } = await fixture()
    const second = await issue()
    const app = server(db)
    for (const response of [await post(app, stop, unsubscribe), await post(app, report, complaint)])
      expect(await response.json()).toEqual({ received: true })
    await sql`UPDATE host_mail_tokens SET issued_at=clock_timestamp()-interval '720 hours'
      WHERE scope_id=${id} AND purpose='unsubscribe'`.execute(db)
    expect(await (await post(app, stop, new URL(second.unsubscribe).hash.slice(1))).json()).toEqual(
      { received: true },
    )
    expect(await blocks()).toEqual([])
    const alert = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      expect(await (await post(app, report, new URL(second.report).hash.slice(1))).json()).toEqual({
        received: true,
      })
      expect(await blocks()).toEqual([{ organization_id: f.team }])
    } finally {
      alert.mockRestore()
    }
  })

  it('shares both keyed IP and token limits across adapters', async () => {
    const other = createDb(database.pool)
    const ip = '192.0.2.3'
    const request = (i: number, ip: string, token: string) =>
      applyHostMailControl(i % 2 ? db : other, { ip, token, purpose: 'report', key })
    const token = secret()
    const byToken = await Promise.all(
      Array.from({ length: 12 }, (_, i) => request(i, `192.0.2.${i + 20}`, token)),
    )
    expect(byToken.filter((result) => result === 'limited')).toHaveLength(2)
    const byIp = await Promise.all(Array.from({ length: 31 }, (_, i) => request(i, ip, secret())))
    expect(byIp.filter((result) => result === 'limited')).toHaveLength(1)
  })
})
