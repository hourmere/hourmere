import { createRoute, z } from '@hono/zod-openapi'
import { DomainError } from '@hourmere/scheduling'
import { createMiddleware } from 'hono/factory'
import type { CallerEnv } from '../caller.ts'
import { ErrorBody, errorResponses, json, type RouteModule } from '../openapi.ts'
import { createRateLimiter, rateLimit } from '../rate-limit.ts'
import {
  RenewScimClaimInput,
  renewScimClaim,
  type ScimClaimRenewalDeps,
  scimClaimRenewalAvailability,
} from '../scim-claim-renewal.ts'
import { teamManagementSessionCaller } from '../team-management.ts'
import { FreshProofChallenge } from './sso-drafts.ts'

export function scimClaimRenewalRoutes(deps: ScimClaimRenewalDeps): RouteModule {
  return ({ app, caller }) => {
    const privateResponse = createMiddleware<CallerEnv>(async (c, next) => {
      c.header('Cache-Control', 'private, no-store')
      c.header('Referrer-Policy', 'no-referrer')
      await next()
    })
    const { error } = scimClaimRenewalAvailability(deps)
    // The app counts registered rate limiters before entering the route middleware.
    const access = error
      ? createMiddleware<CallerEnv>(async () => {
          throw new DomainError('not_found', error)
        })
      : rateLimit(createRateLimiter({ limit: 30, windowSeconds: 60 }))
    app.openapi(
      createRoute({
        method: 'post',
        path: '/api/v1/organizations/{organizationId}/provisioning/users/{scimUserId}/renew-claim',
        operationId: 'renewScimClaim',
        tags: ['SCIM provisioning'],
        security: [{ session: [] }],
        summary: 'Renew an expired directory enrollment claim',
        description:
          'Requires SCIM provisioning and a current provider binding for a protocol enabled for directory claims. Requires a verified current owner in the active team, exact same-origin Origin, the expected organization header and fresh administration proof. Omit Authorization. A successful renewal creates a new invitation-free claim for the same active User.',
        middleware: [privateResponse, access, teamManagementSessionCaller(caller)] as const,
        request: {
          params: z.object({ organizationId: z.uuid(), scimUserId: z.uuid() }),
          headers: z.object({
            'x-expected-organization-id': z.string().optional().openapi({
              description: 'Required. Must match the path and active organization.',
            }),
          }),
          body: { required: true, content: json(RenewScimClaimInput) },
        },
        responses: {
          204: { description: 'Created a fresh enrollment claim' },
          ...errorResponses({
            400: 'invalid_request',
            404: 'scim_claim_renewal_unavailable, scim_resources_disabled or sso_disabled',
            409: 'scim_claim_renewal_unavailable or organization_context_changed',
          }),
          403: {
            description: 'team_management_access_denied or sso_reauthentication_required',
            content: json(FreshProofChallenge),
          },
          429: {
            description: 'Retry after the request budget resets',
            headers: { 'Retry-After': { required: true, schema: { type: 'integer', minimum: 1 } } },
            content: json(ErrorBody),
          },
        },
      }),
      async (c) => {
        const { organizationId, scimUserId } = c.req.valid('param')
        const result = await renewScimClaim(
          deps,
          c.var.principal,
          organizationId,
          scimUserId,
          c.req.raw.headers,
          c.req.valid('json'),
        )
        if (result.setCookie) c.header('Set-Cookie', result.setCookie, { append: true })
        if (result.status === 'proof_required') return c.json(result.body, 403)
        return c.body(null, 204)
      },
    )
  }
}
