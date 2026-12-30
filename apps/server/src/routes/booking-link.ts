import { createRoute, type OpenAPIHono, z } from '@hono/zod-openapi'
import { type BookingLinks, bookingLinkOrigin } from '../booking-links.ts'
import { bookingHints } from '../custom-domain-frame.ts'
import { rawRequestPath } from '../custom-domain-ingress.ts'
import { reusableBookingPath } from '../custom-domain-lookup.ts'
import { ErrorBody, json, type RouteModule } from '../openapi.ts'
import { createRateLimiter, PUBLIC_RATE_LIMITS, rateLimit } from '../rate-limit.ts'

export function bookingLinkRoutes(deps: BookingLinks): RouteModule {
  const security: Record<string, string[]>[] = [{}, { apiKey: [] }]
  return ({ app, scimResourcesEnabled }) => {
    mountOpenBooking(app, deps, scimResourcesEnabled)
    app.openapi(
      createRoute({
        method: 'get',
        path: '/api/v1/booking-link',
        operationId: 'resolveBookingLink',
        security,
        tags: ['Public'],
        summary: 'Resolve a saved event’s current full-page share URL',
        description:
          'Use the canonical personal or team booking path. Returns the main URL unless this exact event has an eligible, active custom domain. Resolve again before copying. Never use this URL for widget markup or private actions.',
        middleware: rateLimit(createRateLimiter(PUBLIC_RATE_LIMITS.page)),
        request: {
          query: z.object({
            path: z.string().max(160).refine(reusableBookingPath),
            purpose: z.enum(['share', 'slot']),
            eventTypeId: z.uuid(),
          }),
        },
        responses: {
          200: {
            description: 'Full-page booking URL without query or fragment',
            content: json(z.object({ url: z.url() })),
          },
          400: { description: 'invalid_request', content: json(ErrorBody) },
          401: { description: 'Invalid API key', content: json(ErrorBody) },
          429: { description: 'rate_limited', content: json(ErrorBody) },
        },
      }),
      async (c) => {
        const { path, purpose, eventTypeId } = c.req.valid('query')
        const origin = await bookingLinkOrigin(deps, purpose, {
          path,
          eventTypeId,
          scimResourcesEnabled,
        })
        c.header('Cache-Control', 'no-store')
        return c.json({ url: origin + path }, 200)
      },
    )
  }
}

/** Old frames and already open tabs keep only this main-origin address. No
 * parent-supplied target, arbitrary query or inherited fragment crosses hosts. */
function mountOpenBooking(app: OpenAPIHono, deps: BookingLinks, scimResourcesEnabled: boolean) {
  const prefix = '/booking/open'
  app.get(`${prefix}/*`, rateLimit(createRateLimiter(PUBLIC_RATE_LIMITS.page)), async (c) => {
    c.header('Cache-Control', 'no-store')
    c.header('Referrer-Policy', 'no-referrer')
    const path = rawRequestPath(c)?.slice(prefix.length)
    const url = new URL(c.req.url)
    const ids = url.searchParams.getAll('eventTypeId')
    if (
      !path ||
      !reusableBookingPath(path) ||
      ids.length > 1 ||
      (ids.length && !z.uuid().safeParse(ids[0]).success)
    )
      return c.body(null, 404)
    const origin = await bookingLinkOrigin(deps, 'open', {
      path,
      eventTypeId: ids[0],
      scimResourcesEnabled,
    })
    const hints = bookingHints(url)
    return c.redirect(`${origin}${path}${hints ? `?${hints}` : ''}#`, 302)
  })
}
