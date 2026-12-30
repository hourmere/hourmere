import { z } from '@hono/zod-openapi'
import { EntitlementUnavailable } from '@hourmere/db/entitlements'
import { type DiscoverEntitlements, OrganizationEntitlements } from '../entitlement-discovery.ts'
import { defineTool } from './tools.ts'

export function organizationEntitlementsTool(discover?: DiscoverEntitlements) {
  return defineTool({
    name: 'get_organization_entitlements',
    title: 'Read organization entitlements',
    description:
      'Read the effective plan, feature availability, limits and policy revision for the organization bound to this API key or OAuth grant. A null plan means no Cloud plan is applied. Unavailable discovery means unknown. Takes no arguments. API keys need read or full scope.',
    input: z.strictObject({}),
    output: OrganizationEntitlements,
    annotations: {
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
    run: async (_args, { caller }) => {
      if (!discover) throw new EntitlementUnavailable()
      return discover(caller.organization)
    },
  })
}
