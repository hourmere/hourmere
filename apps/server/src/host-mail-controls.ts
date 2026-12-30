import { createHash } from 'node:crypto'
import { acceptLanguage } from '@hourmere/core/language'
import type { Db } from '@hourmere/db'
import { darkTokens, tokens } from '@hourmere/design-tokens'
import { applyHostMailControl } from '@hourmere/workflows'
import type { Context, Env, Hono } from 'hono'
import { apiBodyLimit, routeBodyLimit } from './body-limit.ts'
import { clientIp } from './client-ip.ts'
import { hostMailControlWords } from './i18n/host-mail-controls.ts'
import { createRateLimiter, PUBLIC_RATE_LIMITS, rateLimit, rateLimitKey } from './rate-limit.ts'

const TOKEN = /^[A-Za-z0-9_-]{43}$/
const SCRIPT = `
(() => {
  let token = location.hash.slice(1);
  history.replaceState(null, '', location.pathname);
  const button = document.getElementById('action');
  const status = document.getElementById('status');
  if (!${TOKEN.toString()}.test(token)) {
    status.textContent = status.dataset.incomplete;
    return;
  }
  async function submit() {
    if (!token || button.disabled) return;
    button.disabled = true;
    try {
      const res = await fetch(location.pathname, {
        method: 'POST', redirect: 'error', credentials: 'omit',
        cache: 'no-store', referrerPolicy: 'no-referrer',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({token}),
      });
      if (res.ok) {
        token = null;
        button.hidden = true;
        status.textContent = status.dataset.received;
        return;
      }
    } catch {}
    status.textContent = status.dataset.unavailable;
    button.disabled = false;
    button.hidden = false;
  }
  button.addEventListener('click', (event) => {
    if (event.isTrusted) void submit();
  });
  if (document.body.dataset.activated === 'true' && window.top === window.self &&
      document.visibilityState === 'visible' && !document.prerendering) void submit();
  else button.hidden = false;
})();
`

const STYLE = `
:root { color-scheme: light dark; font: ${tokens['--hm-text-md']}/1.55 system-ui, sans-serif; color: ${tokens['--hm-color-text']}; background: ${tokens['--hm-color-bg']}; }
main { width: min(100% - 2rem, 30rem); margin: 10vh auto; overflow-wrap: anywhere; }
h1 { font-size: ${tokens['--hm-text-xl']}; line-height: 1.25; }
button { width: 100%; min-height: 44px; cursor: pointer; padding: .7rem; font: inherit; border: 0; border-radius: ${tokens['--hm-radius-small']}; color: ${tokens['--hm-color-accent-text']}; background: ${tokens['--hm-color-cobalt']}; }
:focus-visible { outline: 3px solid ${tokens['--hm-color-focus']}; outline-offset: 2px; }
@media (prefers-color-scheme: dark) {
  :root { color: ${darkTokens['--hm-color-text']}; background: ${darkTokens['--hm-color-bg']}; }
  :focus-visible { outline-color: ${darkTokens['--hm-color-focus']}; }
}
`
const hash = (source: string) => `'sha256-${createHash('sha256').update(source).digest('base64')}'`
const CSP = [
  "default-src 'none'",
  `script-src ${hash(SCRIPT)}`,
  `style-src ${hash(STYLE)}`,
  "connect-src 'self'",
  "form-action 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join('; ')

function page(c: Context, purpose: 'unsubscribe' | 'report') {
  // A new document need not inherit navigator.userActivation. Use the browser's
  // activation signal on a link navigation. Direct loads and previews need the button.
  const activated =
    c.req.header('Sec-Fetch-User') === '?1' &&
    c.req.header('Sec-Fetch-Mode') === 'navigate' &&
    c.req.header('Sec-Fetch-Dest') === 'document' &&
    ['cross-site', 'same-site', 'same-origin'].includes(c.req.header('Sec-Fetch-Site') ?? '') &&
    !c.req.header('Sec-Purpose') &&
    !c.req.header('Purpose') &&
    !c.req.header('X-Moz')
  const language = acceptLanguage(c.req.header('Accept-Language'), 'public')
  const words = hostMailControlWords[language]
  return c.html(`<!doctype html>
<html lang="${language}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${words[purpose]}</title>
<style>${STYLE}</style>
</head>
<body data-activated="${activated}">
<main>
<strong>Hourmere</strong>
<h1>${words[purpose]}</h1>
<p>${words.effect}</p>
<p id="status" role="status" aria-live="polite" data-received="${words.received}" data-incomplete="${words.incomplete}" data-unavailable="${words.unavailable}"></p>
<button type="button" id="action" hidden>${words[purpose]}</button>
<noscript><p>${words.javascript}</p></noscript>
</main>
<script>${SCRIPT}</script>
</body>
</html>`)
}

export interface HostMailControlDeps {
  db: Db
  key: string
  publicUrl: string
  trustedProxies?: readonly string[] | undefined
}

/** Capability-only endpoints outside the management API. No tenant or mailbox input. */
export function registerHostMailControls<E extends Env>(app: Hono<E>, deps: HostMailControlDeps) {
  const origin = new URL(deps.publicUrl).origin
  const limit = rateLimit(createRateLimiter(PUBLIC_RATE_LIMITS.manage))
  for (const [path, purpose] of [
    ['/booking/host-mail/stop', 'unsubscribe'],
    ['/booking/host-mail/report', 'report'],
  ] as const) {
    app.use(path, async (c, next) => {
      c.header('Cache-Control', 'no-store')
      c.header('Referrer-Policy', 'no-referrer')
      c.header('Content-Security-Policy', CSP)
      c.header('X-Content-Type-Options', 'nosniff')
      c.header('X-Frame-Options', 'DENY')
      if (new URL(c.req.url).search) return c.json({ error: 'invalid_request' }, 400)
      await next()
    })
    app.on(['GET', 'HEAD'], path, (c) => page(c, purpose))
    app.post(
      path,
      clientIp(deps.trustedProxies ?? []),
      limit,
      apiBodyLimit(),
      routeBodyLimit(1024),
      async (c) => {
        const site = c.req.header('Sec-Fetch-Site')
        if (c.req.header('Origin') !== origin || (site !== undefined && site !== 'same-origin'))
          return c.json({ error: 'forbidden' }, 403)
        if (!/^application\/json(?:\s*;|$)/i.test(c.req.header('Content-Type') ?? ''))
          return c.json({ error: 'unsupported_media_type' }, 415)
        const body: unknown = await c.req.json().catch(() => null)
        if (
          !body ||
          typeof body !== 'object' ||
          Object.keys(body).length !== 1 ||
          !('token' in body) ||
          typeof body.token !== 'string'
        )
          return c.json({ error: 'invalid_request' }, 400)
        try {
          if (TOKEN.test(body.token)) {
            const result = await applyHostMailControl(deps.db, {
              key: deps.key,
              token: body.token,
              purpose,
              ip: rateLimitKey(c.var.clientIp),
            })
            if (result === 'limited') {
              c.header('Retry-After', '60')
              return c.json({ error: 'rate_limited' }, 429)
            }
          }
          return c.json({ received: true })
        } catch {
          // Never forward driver errors carrying private evidence to a request logger.
          return c.json({ error: 'service_unavailable' }, 503)
        }
      },
    )
  }
}
