import { isIP } from 'node:net'
import type { Context } from 'hono'
import { createMiddleware } from 'hono/factory'
import { matchedRoutes } from 'hono/route'
import type { MiddlewareHandler } from 'hono/types'

/** At most `limit` requests per client IP in each `windowSeconds`. */
export interface RateLimit {
  limit: number
  windowSeconds: number
}

/** Limits for unauthenticated endpoints (public pages and invitee links). */
export const PUBLIC_RATE_LIMITS = {
  /** Public event page. */
  page: { limit: 120, windowSeconds: 60 },
  /** All preview requests, shared across personal and team event URLs. */
  ogImage: { limit: 600, windowSeconds: 60 },
  /** Current event eligibility and display data, including for cached previews. */
  ogImageLookup: { limit: 120, windowSeconds: 60 },
  /** New event-specific previews that need a render. */
  ogImageRender: { limit: 60, windowSeconds: 60 },
  /** Available slots. */
  slots: { limit: 120, windowSeconds: 60 },
  /** Creating a booking. */
  book: { limit: 10, windowSeconds: 60 },
  /** Invitee manage links: show, cancel, reschedule. */
  manage: { limit: 30, windowSeconds: 60 },
  /** Routing form submissions. */
  routingSubmission: { limit: 10, windowSeconds: 60 },
  /** Routing continuation resolution and slots. */
  routingContinuation: { limit: 120, windowSeconds: 60 },
} as const satisfies Record<string, RateLimit>

export interface RateLimiter {
  /** Counts a request from `key`. Returns the seconds to wait when it is over the limit. */
  hit(key: string): number | undefined
}

/**
 * A fixed-window counter per key, kept in this process's memory. Each server instance
 * counts on its own, so with several instances a client gets the limit once per instance;
 * a shared store (e.g. Postgres or Redis) comes with multi-instance deployments.
 */
export function createRateLimiter(
  { limit, windowSeconds }: RateLimit,
  {
    now = Date.now,
    maxKeys = 100_000,
  }: {
    /** The clock in milliseconds, injectable for tests. */
    now?: () => number
    /**
     * Bounds memory when many addresses show up within one window: the oldest entries are
     * then dropped (down to 90%, so this is rare) and those clients start a new window.
     */
    maxKeys?: number
  } = {},
): RateLimiter & {
  /** Returns the wait for a full window without changing the counter or starting a window. */
  peek(key: string): number | undefined
  /** Reserve a place up front. Returns a one-shot refund, or the seconds to wait. */
  reserve(key: string): (() => void) | number
} {
  const windowMs = windowSeconds * 1000
  const keysAfterEviction = Math.floor(maxKeys * 0.9)
  const windows = new Map<string, { count: number; resetAt: number }>()
  let nextSweep = now() + windowMs

  const retryAfter = (resetAt: number, t: number) => Math.max(1, Math.ceil((resetAt - t) / 1000))

  function sweep(t: number) {
    for (const [key, w] of windows) if (w.resetAt <= t) windows.delete(key)
    if (windows.size < maxKeys) return
    for (const key of windows.keys()) {
      if (windows.size <= keysAfterEviction) break
      windows.delete(key)
    }
  }

  function take(key: string) {
    const t = now()
    if (t >= nextSweep || windows.size >= maxKeys) {
      sweep(t)
      nextSweep = t + windowMs
    }
    let w = windows.get(key)
    if (!w || w.resetAt <= t) {
      w = { count: 0, resetAt: t + windowMs }
      // Re-inserted, so the map stays ordered by window start for eviction.
      windows.delete(key)
      windows.set(key, w)
    }
    if (w.count >= limit) return retryAfter(w.resetAt, t)
    w.count++
    return w
  }

  return {
    peek(key) {
      const t = now()
      const w = windows.get(key)
      return w && w.resetAt > t && w.count >= limit ? retryAfter(w.resetAt, t) : undefined
    },
    hit(key) {
      const result = take(key)
      return typeof result === 'number' ? result : undefined
    },
    reserve(key) {
      const result = take(key)
      if (typeof result === 'number') return result
      // A slow verification must never refund a newer window for the same key.
      let refunded = false
      return () => {
        if (!refunded) result.count--
        refunded = true
      }
    },
  }
}

/**
 * The key a client is counted under: its IPv4 address, or the /64 network of its IPv6
 * address. One subscriber usually gets a whole /64 (or more), so counting single IPv6
 * addresses would let a client rotate through billions of them.
 */
export function rateLimitKey(ip: string | undefined): string {
  if (ip === undefined || isIP(ip) !== 6) return ip ?? 'unknown'
  const [address = ''] = ip.split('%') // zone index, e.g. fe80::1%eth0
  const [head = '', tail] = address.split('::')
  const groups = (part: string) =>
    // An embedded IPv4 address (::ffff:1.2.3.4) takes the last two groups.
    part ? part.split(':').flatMap((g) => (g.includes('.') ? ['0', '0'] : [g])) : []
  const left = groups(head)
  const right = tail === undefined ? [] : groups(tail)
  const full = [...left, ...Array(8 - left.length - right.length).fill('0'), ...right]
  return `${full
    .slice(0, 4)
    .map((g) => Number.parseInt(g, 16).toString(16))
    .join(':')}::/64`
}

const LIMITER = Symbol('rate limiter')
interface RouteRateLimit {
  limiter: RateLimiter
  refusalStatus: 429 | 503
  beforeBodyLimit: boolean
}
/** The limiters routeRateLimits already counted each request against. */
const counted = new WeakMap<Context, Set<RateLimiter>>()

/** Counts the request and returns the route's rejection status when over its limit. */
function check(c: Context, { limiter, refusalStatus }: RouteRateLimit): Response | undefined {
  const retryAfter = limiter.hit(rateLimitKey(c.var.clientIp))
  if (retryAfter === undefined) return undefined
  c.header('Retry-After', String(retryAfter))
  return c.json({ error: 'rate_limited' }, refusalStatus)
}

/**
 * Answers `rate_limited` with Retry-After once the client (c.var.clientIp, which honors
 * TRUSTED_PROXIES; IPv6 by /64, see rateLimitKey) is over the limiter's limit. For routes'
 * `middleware`. createApp counts it earlier, in routeRateLimits, before the body is read;
 * the route middleware then lets the request through, and counts it itself whenever
 * routeRateLimits did not (no routeRateLimits in the app, or it could not see this limiter).
 * The default status is 429; provider callbacks can choose 503 when only 5xx is retried.
 */
export function rateLimit(
  limiter: RateLimiter,
  {
    refusalStatus = 429,
    beforeBodyLimit = false,
  }: { refusalStatus?: 429 | 503; beforeBodyLimit?: boolean } = {},
): MiddlewareHandler {
  const declaration = { limiter, refusalStatus, beforeBodyLimit }
  const middleware = createMiddleware(async (c, next) => {
    if (!counted.get(c)?.has(limiter)) {
      const refused = check(c, declaration)
      if (refused) return refused
    }
    await next()
  })
  return Object.assign(middleware, { [LIMITER]: declaration })
}

/** Whether a route middleware is a rateLimit declaration, which createApp counts up front. */
export function isRouteRateLimit(handler: unknown): boolean {
  return typeof handler === 'function' && LIMITER in handler
}

/**
 * Applies the rate limits of the matched route (its rateLimit middleware) up front, before
 * the body is read or parsed. A first pass ahead of the declared-length check can count
 * routes that opt in to charging even requests refused by that check.
 */
export function routeRateLimits({ beforeBodyLimit = false } = {}): MiddlewareHandler {
  return createMiddleware(async (c, next) => {
    const checked = counted.get(c) ?? new Set<RateLimiter>()
    const declarations = new Map<RateLimiter, RouteRateLimit>()
    for (const { handler } of matchedRoutes(c)) {
      const declaration = (handler as { [LIMITER]?: RouteRateLimit })[LIMITER]
      if (!declaration || (beforeBodyLimit && !declaration.beforeBodyLimit)) continue
      if (!checked.has(declaration.limiter)) declarations.set(declaration.limiter, declaration)
    }
    for (const declaration of declarations.values()) {
      const refused = check(c, declaration)
      if (refused) return refused
      checked.add(declaration.limiter)
    }
    counted.set(c, checked)
    await next()
  })
}
