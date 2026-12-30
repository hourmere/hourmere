import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { bookingOrigin } from '@hourmere/core/booking-origin'
import { acceptLanguage, explicitLanguage, type InterfaceLanguage } from '@hourmere/core/language'
import type { Db } from '@hourmere/db'
import { EntitlementUnavailable } from '@hourmere/db/entitlements'
import { DomainError, type PublicContext } from '@hourmere/scheduling'
import type { Context, MiddlewareHandler } from 'hono'
import { html } from 'hono/html'
import { bookingFrames, bookingHints, FRAME_PATH } from './custom-domain-frame.ts'
import { createDomainIngress, rawRequestPath, singleHostRequest } from './custom-domain-ingress.ts'
import {
  activeBookingClaim,
  lookupCustomDomain,
  resolveCustomDomain,
} from './custom-domain-lookup.ts'
import type { CustomDomainPolicy } from './custom-domain-policy.ts'
import { OG_IMAGE_PREFIX } from './event-og-preview.ts'
import { APP_CSP } from './security-headers.ts'

export interface DomainRouting {
  db: Db
  policy: CustomDomainPolicy | undefined
  secret: string
}

const labels: Record<InterfaceLanguage, [string, string]> = {
  en: ['Booking form', 'Open on Hourmere'],
  'zh-CN': ['预约表单', '在 Hourmere 打开'],
  de: ['Buchungsformular', 'Auf Hourmere öffnen'],
  es: ['Formulario de reserva', 'Abrir en Hourmere'],
  fr: ['Formulaire de réservation', 'Ouvrir sur Hourmere'],
  'pt-BR': ['Formulário de agendamento', 'Abrir no Hourmere'],
}

const layout =
  'body{margin:0;height:100vh;height:100dvh;display:grid;grid-template-rows:minmax(0,1fr) auto;font:1rem system-ui}iframe{width:100%;height:100%;border:0}a{justify-self:center;padding:.75rem}'
const styleHash = createHash('sha256').update(layout).digest('base64')
const isolated = {
  'Cache-Control': 'no-store',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Content-Security-Policy':
    "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
}

function reject(status: 404 | 421 | 503, invalidFrame = false) {
  return new Response(null, {
    status,
    headers: invalidFrame ? { ...isolated, 'X-Hourmere-Frame-Invalid': '1' } : isolated,
  })
}

export function bookingFrameError(status: 404 | 503, error: Error) {
  // Only a validated binding can reach the image lookup. A changed or removed
  // logo is optional, while an invalid owner, grant or lease stops the form.
  const missingLogo = error instanceof DomainError && error.code === 'brand_logo_not_found'
  return reject(status, !missingLogo)
}

function lookupUnavailable(): never {
  throw new EntitlementUnavailable()
}

function shell(main: URL, src: string, language: InterfaceLanguage, listed: boolean) {
  const [title, open] = labels[language]
  const canonical = main.origin + main.pathname
  const image =
    main.origin +
    OG_IMAGE_PREFIX +
    (main.pathname.startsWith('/team/') ? '' : '/event') +
    main.pathname
  const metadata = listed
    ? html`<link rel="canonical" href="${canonical}">
<meta property="og:url" content="${canonical}">
<meta property="og:image" content="${image}">`
    : ''
  return html`<!doctype html>
<html lang="${language}"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · Hourmere</title>${metadata}
<style>${layout}</style></head><body>
<iframe title="${title}" tabindex="0" credentialless src="${src}" referrerpolicy="no-referrer"></iframe>
<a href="${main.href}" rel="noopener noreferrer">${open}</a>
</body></html>`
}

export const frameHeader = 'X-Hourmere-Booking-Context'

declare module 'hono' {
  interface ContextVariableMap {
    bookingBinding?: PublicContext['bookingBinding']
  }
}

/** Only the anonymous public booking operations belong to the dedicated document. */
function matchesForm(c: Context, origin: string, path: string, owner: string) {
  const base = `/api/v1/public${path.replace(/^\/team\//, '/teams/')}`
  const target = rawRequestPath(c)
  if (!target) return false
  if (c.req.method === 'GET') {
    const logo = `/api/v1/public/branding/${owner}/logo/`
    return (
      target === base ||
      target === `${base}/slots` ||
      (target.startsWith(logo) && /^[a-f0-9]{64}$/.test(target.slice(logo.length)))
    )
  }
  return (
    c.req.method === 'POST' &&
    c.req.header('origin') === origin &&
    /^application\/json(?:\s*;|$)/i.test(c.req.header('content-type') ?? '') &&
    ['/bookings', '/series-preview', '/booking-series', '/waitlist', '/waitlist/resend'].some(
      (suffix) => target === base + suffix,
    )
  )
}

/** Runs before any route, authentication, logging or static fallback. Never pass a
 * customer request to next(), including when policy resolution or rendering fails. */
export function customDomainRouting(
  publicUrl: string,
  trustedProxies: readonly string[],
  webDist: string | undefined,
  scimResourcesEnabled: boolean,
  routing: DomainRouting | undefined,
): MiddlewareHandler {
  const origin = bookingOrigin(publicUrl, 'canonical')
  const policy = routing?.policy
  const classify = createDomainIngress(publicUrl, trustedProxies, policy?.reservedZones)
  const frames = routing && policy && bookingFrames(routing.secret, origin)
  return async (c, next) => {
    try {
      const url = new URL(c.req.url)
      const document = url.pathname === FRAME_PATH || url.pathname.startsWith(`${FRAME_PATH}/`)
      const context = c.req.header(frameHeader)
      const read = c.req.method === 'GET' || c.req.method === 'HEAD'
      // Single-host installs need no claim configuration. Still protect the HTTPS
      // listener after a kill switch, including when the operator removed the target.
      if (
        url.pathname !== '/booking-frame.html' &&
        !routing &&
        !document &&
        context === undefined &&
        (!publicUrl.startsWith('https:') || singleHostRequest(c))
      )
        return next()
      const ingress = classify(c)
      if (ingress.kind === 'reject') return reject(421)
      if (ingress.kind === 'custom') {
        if (!routing || !policy || !frames) return reject(421)
        const path = read ? ingress.path : undefined
        const page = await lookupCustomDomain(
          routing.db,
          policy,
          scimResourcesEnabled,
          { name: ingress.name },
          path,
        )
        if (typeof page === 'number') return reject(page)
        if (!path) return reject(404)
        const main = new URL(path, origin)
        const hints = bookingHints(url)
        main.search = hints
        if (page === 'redirect' || page.paid)
          return new Response(null, {
            status: 302,
            headers: {
              ...isolated,
              ...(page === 'redirect' && { 'X-Hourmere-Retired': '1' }),
              Location: `${main.href}#`,
            },
          })
        const language =
          explicitLanguage(main.searchParams.get('language')) ??
          acceptLanguage(c.req.header('accept-language'), 'public')
        const src = `${origin}${FRAME_PATH}${path}?context=${frames.issue(page, path, hints)}`
        return c.html(shell(main, src, language, page.listed), 200, {
          ...isolated,
          'Content-Security-Policy': `${isolated['Content-Security-Policy']}; frame-src ${origin}; style-src 'sha256-${styleHash}'`,
          ...(!page.listed && { 'X-Robots-Tag': 'noindex, nofollow' }),
        })
      }
      if (url.pathname === '/booking-frame.html') return reject(404)
      if (!document && context === undefined) return next()
      if (!routing || !policy || !frames) return reject(404, true)
      const token = document ? (url.searchParams.get('context') ?? '') : (context ?? '')
      const pinned = frames.read(token)
      if (!pinned) return reject(404, true)
      if (
        document &&
        (!read ||
          context !== undefined ||
          rawRequestPath(c) !== FRAME_PATH + pinned.path ||
          url.search !== `?context=${token}`)
      )
        return reject(404, true)
      const page = await lookupCustomDomain(
        routing.db,
        policy,
        scimResourcesEnabled,
        pinned,
        pinned.path,
      )
      if (typeof page === 'number' || page === 'redirect' || page.paid) return reject(404, true)
      c.req.raw.headers.delete('cookie')
      c.req.raw.headers.delete('authorization')
      if (!document) {
        if (!matchesForm(c, origin, pinned.path, page.organizationId)) return reject(404, true)
        c.set('bookingBinding', {
          organizationId: pinned.organizationId,
          eventId: pinned.eventId,
          generation: pinned.generation,
          name: pinned.name,
          async checkLease(trx) {
            const claim = await activeBookingClaim(trx, pinned).catch(lookupUnavailable)
            if (!claim || pinned.expires <= Date.now())
              throw new DomainError('not_found', 'event_type_not_found')
          },
          async validate(trx, lock) {
            const current = await resolveCustomDomain(
              trx,
              policy,
              scimResourcesEnabled,
              pinned,
              pinned.path,
              lock,
            ).catch(lookupUnavailable)
            if (typeof current === 'number' || current.paid || pinned.expires <= Date.now())
              throw new DomainError('not_found', 'event_type_not_found')
          },
        })
        await next()
        c.res.headers.set('Cache-Control', 'no-store')
        c.res.headers.delete('Set-Cookie')
        return
      }
      if (!webDist) return reject(503)
      const template = await readFile(join(webDist, 'booking-frame.html'), 'utf8')
      const address = pinned.path + (pinned.hints ? `?${pinned.hints}` : '')
      const headers = new Headers(isolated)
      headers.delete('X-Frame-Options')
      headers.set(
        'Content-Security-Policy',
        APP_CSP.replace("frame-ancestors 'none'", `frame-ancestors https://${page.name}`),
      )
      headers.set('X-Robots-Tag', 'noindex, nofollow')
      headers.set('Content-Type', 'text/html; charset=UTF-8')
      return new Response(
        template
          .replace('__BOOKING_ADDRESS__', () => encodeURIComponent(address))
          .replace('__BOOKING_CONTEXT__', () => token),
        { headers },
      )
    } catch {
      return reject(503, c.req.header(frameHeader) !== undefined)
    }
  }
}
