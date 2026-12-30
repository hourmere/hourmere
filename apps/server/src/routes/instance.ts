import { createRoute, z } from '@hono/zod-openapi'
import {
  PAYMENT_PROVIDER_AVAILABILITIES,
  type PaymentProviderAvailability,
} from '@hourmere/core/payment'
import type { Db } from '@hourmere/db'
import {
  type RecurringBookingAdmissionDeps,
  recurringBookingAdmissionEnabled,
} from '@hourmere/scheduling'
import { workflowsEnabled as areWorkflowsEnabled, type WorkflowSettings } from '@hourmere/workflows'
import type { MiddlewareHandler } from 'hono'
import { createMiddleware } from 'hono/factory'
import { routeBodyLimit } from '../body-limit.ts'
import type { CallerEnv } from '../caller.ts'
import { ErrorBody, errorResponses, json, type RouteModule } from '../openapi.ts'
import {
  type CloudEmbed,
  hostEmbedConfiguration,
  replaceEmbedOrigins,
} from '../organization-embed.ts'
import { EXPECTED_ORGANIZATION_HEADER } from '../team-management.ts'
import { RECURRING_BOOKING_ADMISSION_DESCRIPTION } from './bookings.ts'

const PublicUrl = z.url().openapi({
  description: 'The public origin of this instance, configured by its operator',
})
const originList = z.array(z.string().max(2048)).max(32)
const expectedOrganization = z.object({
  'x-expected-organization-id': z.string().optional().openapi({
    description: 'Bind to the current space. Required for writes.',
  }),
})
const unavailable = { description: 'embed_configuration_unavailable', content: json(ErrorBody) }
const EmbedConfiguration = z
  .object({
    publicUrl: PublicUrl,
    embedMaxOrigins: z.number().int().min(0).max(32).optional().openapi({
      description:
        'Maximum number of eligible origins for a space with its own list. Zero when disabled.',
    }),
    embedAllowedOrigins: z.array(z.url()).max(32).optional().openapi({
      description:
        'Exact website origins approved for embedding; empty when disabled, absent when unknown',
    }),
  })
  .openapi('EmbedConfiguration')

const Instance = z
  .object({
    publicUrl: PublicUrl,
    hostedSignupUrl: z.url().openapi({
      description: 'Hosted service destination for public attribution and sign-up links',
    }),
    privacyPolicyUrl: z.url().optional().openapi({
      description: "This instance operator's privacy policy; absent when not configured",
    }),
    termsUrl: z.url().optional().openapi({
      description: "This instance operator's terms; absent when not configured",
    }),
    smsRemindersAvailable: z.boolean().optional(),
    eventTypePaymentAvailability: z
      .string()
      .optional()
      .openapi({
        description: `Whether hosts can enable Stripe Checkout in event settings. Known values: ${PAYMENT_PROVIDER_AVAILABILITIES.join(', ')}. Absent on older instances. Treat unknown values as unavailable.`,
      }),
    automaticGoogleMeet: z.boolean().optional(),
    automaticZoom: z.boolean().optional(),
    scimProvisioningEnabled: z.boolean().optional().openapi({
      description:
        'Whether the operator enabled SCIM provisioning and owner token creation and rotation',
    }),
    accountDeletionEnabled: z.literal(true).optional(),
    teamOwnershipTransferEnabled: z.literal(true).optional().openapi({
      description: 'Present when the operator enabled browser-based team ownership transfer',
    }),
    slotSnippetsEnabled: z.boolean().optional().openapi({
      description:
        'Whether hosts may copy open times; enable only after direct-slot pages are live',
    }),
    ssoOidcEnabled: z.boolean().optional().openapi({
      description:
        'The effective SSO_OIDC_ENABLED operator setting (on by default); absent when unknown',
    }),
    ssoSamlEnabled: z.boolean().optional().openapi({
      description:
        'The effective SSO_SAML_ENABLED operator setting (on by default); absent when unknown',
    }),
    routingFormsEnabled: z.boolean().optional().openapi({
      description:
        'Effective state of routing forms. ROUTING_FORMS_ENABLED defaults to true. A legacy personal route handle keeps routing forms off. Absent when unknown.',
    }),
    followUpHostNotesEnabled: z.boolean().optional().openapi({
      description: 'Whether hosts may add plain-text notes to follow-up emails',
    }),
    recurringBookingsEnabled: z
      .boolean()
      .optional()
      .openapi({
        description: `Whether recurring booking admission is enabled. Absent on older servers. ${RECURRING_BOOKING_ADMISSION_DESCRIPTION}`,
      }),
    customRolesAvailable: z.literal(true).optional(),
    customRoleRenewalAvailable: z.literal(true).optional(),
    workflowsEnabled: z.boolean().optional().openapi({
      description:
        'Effective WORKFLOWS_ENABLED setting (true by default). Treat an absent field on older servers as false.',
    }),
    embedEnabled: z.boolean().optional().openapi({
      description: 'Whether embedding is enabled; absent when unknown',
    }),
    customDomainsEnabled: z.boolean().optional().openapi({
      description:
        'Whether custom booking domain management is enabled on this instance. The organization also needs domain.custom. Absent when unknown.',
    }),
    signIn: z
      .object({
        email: z.boolean().openapi({ description: 'Sign-in links sent by email' }),
        google: z.boolean(),
        microsoft: z.boolean(),
      })
      .openapi({ description: 'The sign-in methods people can use on this instance' }),
  })
  .openapi('Instance')
const ScimInstance = z
  .object({
    ...Instance.shape,
    scimResourcesEnabled: z.literal(true).optional(),
  })
  .openapi('Instance')

/**
 * What this instance offers, for clients deciding what to show before anyone signs in (the
 * web app's sign-in buttons). Public and the same for every caller; it never carries
 * secrets; the public hosted sign-up destination is safe to share.
 * Only the embed capability is public; approved origins require a verified host session.
 */
export function instanceRoutes({
  publicUrl,
  socialProviders,
  smsRemindersAvailable = false,
  eventTypePaymentAvailability,
  automaticMeet = false,
  automaticZoom = false,
  followUpHostNotesEnabled = true,
  embedAllowedOrigins,
  cloudEmbed,
  customDomainsEnabled = false,
  scimProvisioningEnabled = false,
  accountDeletionEnabled = false,
  teamOwnershipTransferEnabled = false,
  slotSnippetsEnabled = false,
  ssoOidcEnabled = false,
  ssoSamlEnabled = false,
  routingFormsEnabled = false,
  workflowsEnabled,
  recurringBookingsEnabled,
  customRolesDb,
  hostedSignupUrl = 'https://hourmere.com',
  privacyPolicyUrl,
  termsUrl,
}: {
  /** The normalized PUBLIC_URL, independent of request or forwarded host headers. */
  smsRemindersAvailable?: boolean | undefined
  eventTypePaymentAvailability?: PaymentProviderAvailability | undefined
  publicUrl: string
  /** The configured sign-in providers (config.socialProviders); only their presence counts. */
  socialProviders: { google?: unknown; microsoft?: unknown }
  automaticMeet?: boolean
  automaticZoom?: boolean
  followUpHostNotesEnabled?: boolean
  /** Normalized EMBED_ALLOWED_ORIGINS; undefined preserves unknown capability readiness. */
  embedAllowedOrigins?: readonly string[]
  cloudEmbed?: CloudEmbed | undefined
  customDomainsEnabled?: boolean
  scimProvisioningEnabled?: boolean
  accountDeletionEnabled?: boolean
  teamOwnershipTransferEnabled?: boolean
  slotSnippetsEnabled?: boolean
  ssoOidcEnabled?: boolean
  ssoSamlEnabled?: boolean
  /** The effective routing-forms state after the startup collision check. */
  routingFormsEnabled?: boolean
  customRolesDb?: Db
  hostedSignupUrl?: string
  privacyPolicyUrl?: string
  termsUrl?: string
} & WorkflowSettings &
  RecurringBookingAdmissionDeps): RouteModule {
  const body: z.infer<typeof Instance> = {
    publicUrl,
    hostedSignupUrl,
    ...(privacyPolicyUrl && { privacyPolicyUrl }),
    ...(termsUrl && { termsUrl }),
    smsRemindersAvailable,
    eventTypePaymentAvailability,
    automaticGoogleMeet: automaticMeet,
    automaticZoom,
    followUpHostNotesEnabled,
    ...(embedAllowedOrigins !== undefined && { embedEnabled: embedAllowedOrigins.length > 0 }),
    customDomainsEnabled,
    slotSnippetsEnabled,
    ssoOidcEnabled,
    ssoSamlEnabled,
    // Reported as the guards decide it: only the boolean true is on.
    routingFormsEnabled: routingFormsEnabled === true,
    workflowsEnabled: areWorkflowsEnabled({ workflowsEnabled }),
    recurringBookingsEnabled: recurringBookingAdmissionEnabled({ recurringBookingsEnabled }),
    scimProvisioningEnabled,
    ...(accountDeletionEnabled && { accountDeletionEnabled: true }),
    ...(teamOwnershipTransferEnabled && { teamOwnershipTransferEnabled: true }),
    signIn: {
      email: true,
      google: socialProviders.google !== undefined,
      microsoft: socialProviders.microsoft !== undefined,
    },
  }
  const embedConfiguration: z.infer<typeof EmbedConfiguration> = {
    publicUrl,
    ...(embedAllowedOrigins !== undefined && { embedAllowedOrigins: [...embedAllowedOrigins] }),
  }
  return ({ app, caller, scimResourcesEnabled }) => {
    const privateHeaders = createMiddleware(async (c, next) => {
      c.header('Cache-Control', 'private, no-store')
      c.header('Vary', 'Cookie, Authorization')
      await next()
    })
    const sessionOnly = createMiddleware<CallerEnv>(async (c, next) => {
      if (c.var.principal.kind !== 'session')
        return c.json({ error: 'embed_configuration_access_denied' }, 403)
      if (c.req.method === 'PUT' && !c.req.header(EXPECTED_ORGANIZATION_HEADER))
        return c.json({ error: 'organization_context_changed' }, 409)
      await next()
    })
    app.openapi(
      createRoute({
        method: 'get',
        path: '/api/v1/instance',
        summary: 'What this instance offers, such as its sign-in methods',
        tags: ['Instance'],
        responses: {
          200: {
            description: "The instance's features",
            content: json(scimResourcesEnabled ? ScimInstance : Instance),
          },
        },
      }),
      async (c) => {
        const master = await customRolesDb
          ?.selectFrom('custom_role_master_policy')
          .select('enabled')
          .where('singleton', '=', true)
          .executeTakeFirst()
        return c.json(
          {
            ...body,
            ...(master?.enabled && { customRolesAvailable: true as const }),
            ...(customRolesDb && { customRoleRenewalAvailable: true as const }),
            ...(scimResourcesEnabled && { scimResourcesEnabled: true }),
          },
          200,
        )
      },
    )
    app.openapi(
      createRoute({
        method: 'get',
        path: '/api/v1/instance/embed',
        summary: 'Read the embed configuration for the signed-in host interface',
        description:
          'Requires a verified web session and current organization membership. Returns only the current organization’s effective website origins to hosts generating booking widgets; these origins are never included in public instance discovery. API keys and MCP OAuth tokens cannot read this browser-session-only configuration. An absent origin list means unknown configuration; an empty list means embedding is disabled.',
        tags: ['Instance'],
        security: [{ session: [] }],
        request: { headers: expectedOrganization },
        middleware: [privateHeaders, caller, sessionOnly] as [
          typeof privateHeaders,
          typeof caller,
          typeof sessionOnly,
        ],
        responses: {
          200: {
            description: 'Private host embed configuration',
            content: json(EmbedConfiguration),
          },
          ...errorResponses({
            403: 'embed_configuration_access_denied or sso_required',
            409: 'organization_context_changed',
          }),
          503: unavailable,
        },
      }),
      async (c) => {
        const expected = c.req.header(EXPECTED_ORGANIZATION_HEADER)
        if (expected !== undefined && expected.toLowerCase() !== c.var.principal.organization.id)
          return c.json({ error: 'organization_context_changed' }, 409)
        if (!cloudEmbed) return c.json(embedConfiguration, 200)
        const effective = await hostEmbedConfiguration(cloudEmbed, c.var.principal)
        return c.json({ publicUrl, ...effective }, 200)
      },
    )
    const limit: MiddlewareHandler<CallerEnv> = routeBodyLimit(400 * 1024)
    app.openapi(
      createRoute({
        method: 'put',
        path: '/api/v1/organizations/{organizationId}/embed-origins',
        operationId: 'replaceEmbedOrigins',
        summary: 'Replace the current organization’s website embed origins',
        description:
          'Assigned Cloud spaces only. Requires a verified owner or admin session and X-Expected-Organization-Id. Supply exact HTTPS origins within the operator ceiling (HTTP only on loopback). An empty list disables embedding.',
        tags: ['Instance'],
        security: [{ session: [] }],
        middleware: [privateHeaders, caller, sessionOnly, limit] as [
          typeof privateHeaders,
          typeof caller,
          typeof sessionOnly,
          typeof limit,
        ],
        request: {
          params: z.object({ organizationId: z.uuid() }),
          headers: expectedOrganization.required(),
          body: { required: true, content: json(z.strictObject({ origins: originList })) },
        },
        responses: {
          200: {
            description: 'Canonical origins in saved order',
            content: json(z.object({ origins: originList })),
          },
          ...errorResponses({
            400: 'invalid_request or embed_origin_not_allowed',
            409: 'organization_context_changed',
          }),
          403: {
            description:
              'embed_configuration_access_denied, team_management_access_denied, forbidden or entitlement_denied',
            content: json(
              ErrorBody.extend({ key: z.enum(['embed.widget', 'embed.maxOrigins']).optional() }),
            ),
          },
          503: unavailable,
        },
      }),
      async (c) => {
        const result = await replaceEmbedOrigins(
          cloudEmbed,
          c.var.principal,
          c.req.valid('param').organizationId.toLowerCase(),
          c.req.header(EXPECTED_ORGANIZATION_HEADER),
          c.req.valid('json').origins,
        )
        if ('error' in result) return c.json(result, 403)
        return c.json(result, 200)
      },
    )
  }
}
