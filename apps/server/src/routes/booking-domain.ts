import { createRoute, z } from '@hono/zod-openapi'
import { createMiddleware } from 'hono/factory'
import {
  type BookingDomainDeps,
  bookingDomainStatus,
  disconnectBookingDomain,
  issueBookingChallenge,
  manageBookingDomain,
} from '../booking-domain.ts'
import { maxBookingDomainLength } from '../booking-domain-name.ts'
import type { CallerEnv } from '../caller.ts'
import { ErrorBody, json, type RouteModule } from '../openapi.ts'
import { EXPECTED_ORGANIZATION_HEADER } from '../team-management.ts'

const path = '/api/v1/organizations/{organizationId}/booking-domain'
const params = z.object({ organizationId: z.uuid() })
const headers = z.object({ 'x-expected-organization-id': z.string() })
const revision = z.int().positive().max(2147483647)
const date = z.iso.datetime().nullable()
const domain = z
  .object({
    id: z.uuid(),
    name: z.string(),
    revision,
    state: z.string().openapi({
      description:
        'Stored claim state (pending, verified, active or suspended). Does not imply serving readiness.',
    }),
    txtName: z.string(),
    cnameTarget: z.string(),
    challengeExpiresAt: date.openapi({ description: 'Pending or staged TXT proof deadline.' }),
    generationExpiresAt: date,
    proofExpiresAt: date,
    lastCheckOutcome: z.string().nullable(),
    lastCheckedAt: date,
    nextCheckAt: z.iso.datetime(),
    tlsNotAfter: date,
  })
  .openapi('BookingDomain')
const errors = {
  400: { description: 'invalid_request or invalid_booking_domain', content: json(ErrorBody) },
  401: { description: 'No valid session', content: json(ErrorBody) },
  403: {
    description:
      'Requires a verified personal owner or team owner/admin session with current SSO and exact write Origin. New challenges also require domain.custom',
    content: json(ErrorBody),
  },
  404: { description: 'Custom domains are disabled', content: json(ErrorBody) },
  409: {
    description:
      'organization_context_changed or booking_domain_conflict. Refresh status before retrying.',
    content: json(ErrorBody),
  },
  429: { description: 'rate_limited', content: json(ErrorBody) },
  503: { description: 'service_unavailable', content: json(ErrorBody) },
}

export function bookingDomainRoutes(deps: BookingDomainDeps): RouteModule {
  const main = new URL(deps.publicUrl)
  const mainHosts = new Set([main.host])
  if (!main.port) mainHosts.add(`${main.hostname}:443`)
  return ({ app, caller }) => {
    const guard = createMiddleware<CallerEnv>(async (c, next) => {
      c.header('Cache-Control', 'private, no-store')
      c.header('Vary', 'Cookie, Authorization')
      if (!deps.customDomains) return c.json({ error: 'not_found' }, 404)
      // A reverse proxy can terminate HTTPS. Check both authorities independently
      // because an absolute request target need not match its Host header.
      const host = c.req.header('host')?.toLowerCase()
      const write = c.req.method === 'POST' || c.req.method === 'DELETE'
      const origin = c.req.header('origin')
      if (
        !mainHosts.has(new URL(c.req.url).host) ||
        (host !== undefined && !mainHosts.has(host)) ||
        ((write || origin !== undefined) && origin !== main.origin) ||
        c.req.raw.headers.has('authorization')
      )
        return c.json({ error: 'forbidden' }, 403)
      if (write && !c.req.header(EXPECTED_ORGANIZATION_HEADER))
        return c.json({ error: 'organization_context_changed' }, 409)
      await next()
    })
    const common = {
      tags: ['Booking domains'],
      security: [{ session: [] }],
      middleware: [guard, caller] as [typeof guard, typeof caller],
    }
    app.openapi(
      createRoute({
        ...common,
        method: 'get',
        path,
        operationId: 'getBookingDomain',
        summary: 'Inspect the current space’s booking hostname without revealing its proof',
        request: { params, headers: headers.partial() },
        responses: {
          ...errors,
          200: {
            description: 'Effective grant and current claim, including after loss of grant',
            content: json(z.object({ allowed: z.boolean(), domain: z.union([domain, z.null()]) })),
          },
        },
      }),
      async (c) => {
        const result = await manageBookingDomain(
          deps,
          c.var.principal,
          c.req.valid('param').organizationId.toLowerCase(),
          c.req.header(EXPECTED_ORGANIZATION_HEADER),
          bookingDomainStatus,
        )
        return c.json(result, 200)
      },
    )
    app.openapi(
      createRoute({
        ...common,
        method: 'post',
        path: `${path}/challenges`,
        operationId: 'issueBookingDomainChallenge',
        summary: 'Claim one hostname or rotate its TXT proof',
        description:
          'Supply a name and revision zero for an empty slot, or the current claim ID and revision to rotate. Save the returned TXT value now. A pending claim reserves no name.',
        request: {
          params,
          headers,
          body: {
            required: true,
            content: json(
              z.union([
                z.strictObject({
                  name: z.string().min(1).max(maxBookingDomainLength),
                  expectedRevision: z.literal(0),
                }),
                z.strictObject({ id: z.uuid(), expectedRevision: revision }),
              ]),
            ),
          },
        },
        responses: {
          ...errors,
          200: {
            description: 'Claim and one-time TXT value',
            content: json(z.object({ domain, txtValue: z.string() })),
          },
        },
      }),
      async (c) => {
        const result = await manageBookingDomain(
          deps,
          c.var.principal,
          c.req.valid('param').organizationId.toLowerCase(),
          c.req.header(EXPECTED_ORGANIZATION_HEADER),
          (trx, policy, actor) =>
            issueBookingChallenge(trx, policy, actor, deps.publicUrl, c.req.valid('json')),
        )
        if (!result) return c.json({ error: 'rate_limited' }, 429)
        return c.json(result, 200)
      },
    )
    app.openapi(
      createRoute({
        ...common,
        method: 'delete',
        path,
        operationId: 'disconnectBookingDomain',
        summary: 'Discard a pending claim or retire a held hostname, including after loss of grant',
        request: {
          params,
          headers,
          query: z.strictObject({
            id: z.uuid(),
            expectedRevision: z
              .string()
              .regex(/^[1-9][0-9]{0,9}$/)
              .transform(Number)
              .pipe(revision),
          }),
        },
        responses: { ...errors, 204: { description: 'Disconnected' } },
      }),
      async (c) => {
        await manageBookingDomain(
          deps,
          c.var.principal,
          c.req.valid('param').organizationId.toLowerCase(),
          c.req.header(EXPECTED_ORGANIZATION_HEADER),
          (trx, _policy, actor) => disconnectBookingDomain(trx, actor, c.req.valid('query')),
        )
        return c.body(null, 204)
      },
    )
  }
}
