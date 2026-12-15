import { createRoute, z } from '@hono/zod-openapi'
import { createMiddleware } from 'hono/factory'
import type { CallerEnv } from '../caller.ts'
import { ErrorBody, errorResponses, json, type RouteModule } from '../openapi.ts'
import { createRateLimiter, rateLimit } from '../rate-limit.ts'
import {
  getScimSsoBinding,
  type ScimSsoBindingDeps,
  SetScimSsoBindingInput,
  setScimSsoBinding,
} from '../scim-sso-binding.ts'
import { teamManagementSessionCaller } from '../team-management.ts'
import { FreshProofChallenge } from './sso-drafts.ts'

const bindingPath = '/api/v1/organizations/{organizationId}/provisioning/sso-binding'
const Binding = z
  .object({
    connectionId: z.uuid().nullable(),
    providerId: z.uuid().nullable(),
    revision: z.int().positive().nullable(),
  })
  .openapi('ScimSsoBinding')
const ClaimStatus = z.object({
  scimUserId: z.uuid(),
  claimId: z.uuid().optional(),
  expectedAdmissionRevision: z.int().positive().optional(),
  expiresAt: z.iso.datetime(),
  status: z.string().openapi({ description: 'Open status code. Display unknown codes neutrally.' }),
  relatedScimUserIds: z.array(z.uuid()).max(2),
  renewable: z
    .boolean()
    .openapi({ description: 'The current snapshot permits an owner to try renewal.' }),
})
const BindingRead = Binding.extend({
  claims: z
    .object({
      items: z.array(ClaimStatus).max(25),
      nextCursor: z.uuid().nullable(),
      providerAvailable: z.boolean(),
      samlProviderSelection: z.literal(true).optional().openapi({
        description: 'The owner can select a SAML provider for directory claims when available.',
      }),
    })
    .optional()
    .openapi({
      description:
        'Present when directory claims are enabled or the team has a stored SAML binding.',
    }),
}).openapi('ScimSsoBindingRead')
const privateResponse = createMiddleware<CallerEnv>(async (c, next) => {
  c.header('Cache-Control', 'private, no-store')
  c.header('Referrer-Policy', 'no-referrer')
  await next()
})

export function scimSsoBindingRoutes(deps: ScimSsoBindingDeps): RouteModule {
  return ({ app, caller }) => {
    const session = teamManagementSessionCaller(caller)
    const limit = rateLimit(createRateLimiter({ limit: 30, windowSeconds: 60 }))
    const common = {
      path: bindingPath,
      tags: ['SCIM provisioning'],
      security: [{ session: [] }],
      responses: {
        401: { description: 'Invalid browser credentials', content: json(ErrorBody) },
      },
    }
    const params = z.object({ organizationId: z.uuid() })
    app.openapi(
      createRoute({
        ...common,
        method: 'get',
        operationId: 'getScimSsoBinding',
        summary: 'Read the active team’s SCIM-to-SSO provider binding',
        description:
          'Requires a current verified owner or administrator browser session in the path team. Omit Authorization. A team without a SCIM connection has null connectionId, providerId and revision. When directory claims are enabled or the team has a stored SAML binding, claims lists up to 25 latest invitation-free SSO enrollment claims for the connection in SCIM User ID order. Follow nextCursor as cursor in the same team. Pages reflect the database clock when read. No mailboxes, local account identifiers or invitation details are returned.',
        middleware: [privateResponse, session] as const,
        request: {
          params,
          query: z.object({ cursor: z.uuid().optional() }),
          headers: z.object({
            'x-expected-organization-id': z.string().optional().openapi({
              description: 'When supplied, must match the path and active organization.',
            }),
          }),
        },
        responses: {
          200: {
            description: 'Binding metadata and optional directory claim status',
            content: json(BindingRead),
          },
          ...errorResponses({ 400: 'invalid_request', 403: 'team_management_access_denied' }),
          ...common.responses,
        },
      }),
      async (c) =>
        c.json(
          await getScimSsoBinding(
            deps,
            c.var.principal,
            c.req.valid('param').organizationId,
            c.req.raw.headers,
            c.req.valid('query').cursor,
          ),
          200,
        ),
    )
    app.openapi(
      createRoute({
        ...common,
        method: 'put',
        operationId: 'setScimSsoBinding',
        summary: 'Set or clear the SCIM-to-SSO provider binding',
        description:
          'Requires a current verified owner browser session in the path team, exact same-origin Origin, the expected organization header and fresh administration proof. Omit Authorization. Send a null providerId to clear the binding.',
        middleware: [privateResponse, limit, session] as const,
        request: {
          params,
          headers: z.object({
            'x-expected-organization-id': z.string().optional().openapi({
              description: 'Required. Must match the path and active organization.',
            }),
          }),
          body: { required: true, content: json(SetScimSsoBindingInput) },
        },
        responses: {
          200: { description: 'Current binding metadata', content: json(Binding) },
          ...errorResponses({
            400: 'invalid_request',
            404: 'scim_sso_binding_connection_not_found or sso_disabled',
            409: 'scim_sso_binding_changed, scim_sso_binding_provider_unavailable, sso_domain_unverified or organization_context_changed',
          }),
          ...common.responses,
          429: { description: 'Retry after the request budget resets', content: json(ErrorBody) },
          403: {
            description: 'team_management_access_denied or sso_reauthentication_required',
            content: json(FreshProofChallenge),
          },
        },
      }),
      async (c) => {
        const result = await setScimSsoBinding(
          deps,
          c.var.principal,
          c.req.valid('param').organizationId,
          c.req.raw.headers,
          c.req.valid('json'),
        )
        if (result.setCookie) c.header('Set-Cookie', result.setCookie, { append: true })
        if (result.status === 'proof_required') return c.json(result.body, 403)
        return c.json(result.value, 200)
      },
    )
  }
}
