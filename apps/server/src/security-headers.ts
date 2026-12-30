// Response headers that tell browsers how to treat what the server sends: on every response,
// and a Content-Security-Policy and opener isolation on HTML pages.

import { isIP } from 'node:net'
import type { Context, MiddlewareHandler } from 'hono'
import { createMiddleware } from 'hono/factory'
import { isOneTimeLinkPath } from './one-time-link-privacy.ts'
import {
  isPublicRoutingContinuationPage,
  isPublicRoutingFormPage,
  isPublicRoutingFormPath,
} from './routing-form-privacy.ts'

/**
 * The web app's Content-Security-Policy, for HTML pages that bring no policy of their own.
 * The built app (apps/web/dist) is one module script and one stylesheet under /assets plus
 * icons at the root, with no inline script or style; Vite inlines the small SVG logos as
 * data: URLs, hence img-src data:. React sets style props through the CSSOM, which style-src
 * does not restrict. Sign-in with Google or Microsoft leaves the page by navigation, which
 * no directive here limits.
 *
 * Normal pages keep frame-ancestors 'none' and X-Frame-Options DENY. Only dedicated
 * public embed routes with a configured exact parent get a route-specific ancestor policy.
 */
export const APP_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self'",
  "connect-src 'self'",
  "worker-src 'self'",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
  "form-action 'self'",
].join('; ')

/**
 * HSTS_MAX_AGE's default: a year, renewed by every response (scanners such as Mozilla's
 * Observatory want at least six months).
 */
export const DEFAULT_HSTS_MAX_AGE = 365 * 24 * 60 * 60

/**
 * The Strict-Transport-Security value for an instance at `publicUrl`, or undefined when it
 * should send none: only for https on a real host name. Browsers ignore it on IP addresses,
 * and on localhost it would hold every local port to https. Host only: includeSubDomains
 * would bind every host below PUBLIC_URL's, which for an instance at the apex (example.com)
 * is the whole domain, and preload goes further; the reverse proxy can add them. A max-age
 * of 0 tells browsers to forget an earlier policy.
 */
export function strictTransportSecurity(publicUrl: string, maxAge: number): string | undefined {
  const { protocol, hostname } = new URL(publicUrl)
  const local = hostname === 'localhost' || hostname.endsWith('.localhost')
  if (protocol !== 'https:' || local || isIP(hostname.replace(/^\[|\]$/g, ''))) return undefined
  return `max-age=${maxAge}`
}

/**
 * The invitee's manage page (/booking#token=…), like the sign-in confirm page, sends no
 * Referer at all. Its secret is in the fragment, which no Referer carries anyway; this keeps
 * that true if anything secret ever ends up in its path or query.
 */
const NO_REFERRER_PAGES = /^\/booking(\/|$)/i

const HTML = /^text\/html/i

function isSeriesManagePage(path: string): boolean {
  try {
    return /^\/series\/manage\/*$/i.test(decodeURIComponent(path))
  } catch {
    return false
  }
}

function isPollPage(path: string): boolean {
  try {
    return /^\/poll(?:\/|$)/i.test(decodeURIComponent(path))
  } catch {
    return /^\/poll(?:\/|$)/i.test(path)
  }
}

export function isPrivateHandoffPath(path: string): boolean {
  let decoded = path
  try {
    decoded = decodeURIComponent(path)
  } catch {}
  return /^\/(?:api\/v1\/booking-handoffs(?:\/|$)|booking\/handoff(?:\/|$))/i.test(decoded)
}

export function isPublicSeriesCreationPath(path: string): boolean {
  return /^\/api\/v1\/public\/(?:teams\/)?[^/]+\/[^/]+\/booking-series\/?$/i.test(path)
}

export function isManagedSeriesRequest(c: Context): boolean {
  let path = c.req.path
  try {
    path = decodeURIComponent(path)
  } catch {}
  return (
    /^\/api\/v1\/booking-series\/manage(?:\/cancel)?\/?$/i.test(path) ||
    (c.req.raw.headers.has('x-series-manage-token') &&
      /^\/api\/v1\/bookings\/manage(?:\/(?:slots|reschedule|cancel))?\/?$/i.test(path))
  )
}

declare module 'hono' {
  interface ContextVariableMap {
    /** Set only after the dedicated booking document passes embed admission. */
    approvedEmbedParent?: string
  }
}

export interface SecurityHeadersOptions {
  /** The Strict-Transport-Security value (see strictTransportSecurity); none if undefined. */
  hsts?: string | undefined
  routingFormsEnabled?: boolean | undefined
}

/**
 * Adds the headers to every response, errors and 404s included, once it is made. Every
 * response gets nosniff and, when given, HSTS, whatever it says itself; it also gets
 * X-Frame-Options DENY and Referrer-Policy strict-origin-when-cross-origin (no-referrer on the
 * manage page) unless it has a value of its own, which the route set on purpose (the sign-in
 * confirm page's no-referrer, for instance). HTML pages also get APP_CSP and
 * Cross-Origin-Opener-Policy same-origin, likewise unless they have their own (the confirm
 * page's stricter CSP). An empty value counts as none.
 */
export function securityHeaders({
  hsts,
  routingFormsEnabled = false,
}: SecurityHeadersOptions = {}): MiddlewareHandler {
  return createMiddleware(async (c, next) => {
    await next()
    let headers = c.res.headers
    try {
      headers.set('X-Content-Type-Options', 'nosniff')
    } catch {
      // Immutable headers, as Response.redirect() and fetch() make: copy the response.
      c.res = new Response(c.res.body, c.res)
      headers = c.res.headers
      headers.set('X-Content-Type-Options', 'nosniff')
    }
    const setDefault = (name: string, value: string) => {
      if (!headers.get(name)?.trim()) headers.set(name, value)
    }
    if (hsts) headers.set('Strict-Transport-Security', hsts)
    // A validated image address may end in a reserved-looking event slug such as "book".
    // Actual capability paths and malformed image addresses keep their privacy headers.
    if (
      (!c.var.isOgEventAddress && isOneTimeLinkPath(c.req.path)) ||
      isPublicRoutingFormPath(c.req.path) ||
      isPublicSeriesCreationPath(c.req.path) ||
      isManagedSeriesRequest(c)
    ) {
      headers.set('Referrer-Policy', 'no-referrer')
      headers.set('Cache-Control', 'no-store')
    }
    setDefault('X-Frame-Options', 'DENY')
    if (HTML.test(headers.get('content-type') ?? '')) {
      const url = new URL(c.req.url)
      const parent = c.var.approvedEmbedParent
      if (parent) {
        headers.delete('X-Frame-Options')
        headers.set(
          'Content-Security-Policy',
          APP_CSP.replace("frame-ancestors 'none'", `frame-ancestors ${parent}`),
        )
        headers.set('Referrer-Policy', 'no-referrer')
      } else setDefault('Content-Security-Policy', APP_CSP)
      setDefault('Cross-Origin-Opener-Policy', 'same-origin')
      if (NO_REFERRER_PAGES.test(c.req.path)) setDefault('Referrer-Policy', 'no-referrer')
      if (
        isPublicRoutingContinuationPage(url.pathname) ||
        (routingFormsEnabled && isPublicRoutingFormPage(url.pathname))
      ) {
        headers.set('Referrer-Policy', 'no-referrer')
        headers.set('Cache-Control', 'no-store')
      }
    }
    if (!c.var.isOgEventAddress && /\/waitlist(?:\/|$)/i.test(c.req.path)) {
      headers.set('Referrer-Policy', 'no-referrer')
      headers.set('Cache-Control', 'no-store')
    }
    if (
      isPollPage(c.req.path) ||
      isPrivateHandoffPath(c.req.path) ||
      isSeriesManagePage(c.req.path)
    ) {
      headers.set('Referrer-Policy', 'no-referrer')
      headers.set('Cache-Control', 'no-store')
      headers.set('X-Robots-Tag', 'noindex, nofollow')
    }
    setDefault('Referrer-Policy', 'strict-origin-when-cross-origin')
  })
}
