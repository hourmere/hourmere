import { type EntitlementContext, resolveEntitlements } from '@hourmere/core/entitlements'
import type { Db } from '@hourmere/db'
import {
  cloudEnabled,
  configureEntitlements,
  EntitlementUnavailable,
  readEntitlementPolicy,
} from '@hourmere/db/entitlements'
import type { WorkflowSettings } from '@hourmere/workflows'
import type { Config } from './config.ts'
import { resolveRoutingFormsEnabled } from './routing-form-setting.ts'

/** Instance capabilities for resolving organization policy. No host credentials or network probes. */
export async function organizationEntitlementContext(
  db: Db,
  config: Config,
  routingRequested: boolean,
  organizationId: string,
): Promise<EntitlementContext> {
  const personal = await db
    .selectFrom('personal_organizations')
    .select('organization_id')
    .where('organization_id', '=', organizationId)
    .executeTakeFirst()
  const routing =
    routingRequested &&
    (await resolveRoutingFormsEnabled({
      db,
      routingFormsEnabled: true,
      warn: () => {},
    }))
  return instanceEntitlementContext(config, routing, organizationId, !!personal)
}

export function workflowTemplatePolicy(
  config: Config,
): NonNullable<WorkflowSettings['workflowTemplates']> {
  const mode = config.HOURMERE_DEPLOYMENT
  return {
    mode,
    enabled:
      config.WORKFLOWS_ENABLED &&
      (mode === 'cloud'
        ? config.CLOUD_WORKFLOW_TEMPLATES_ENABLED === true
        : config.FOLLOW_UP_HOST_NOTES_ENABLED),
  }
}

export function configureDeployment(db: Db, config: Config, routing: boolean) {
  if (config.HOURMERE_DEPLOYMENT === 'cloud')
    configureEntitlements(db, (id, personal) =>
      instanceEntitlementContext(config, routing, id, personal),
    )
  else if (cloudEnabled(db)) configureEntitlements(db)
}

/** Unlike generic admission, preserve effective features for both kinds of null plan. */
export async function effectiveOrganizationEntitlements(
  db: Db,
  context: EntitlementContext,
  organizationId: string,
) {
  const read =
    context.mode === 'cloud'
      ? await readEntitlementPolicy(db, organizationId)
      : { status: 'known' as const, policy: { plan: null, revision: 0, overrides: {} } }
  if (read.status === 'unknown') throw new EntitlementUnavailable()
  const effective = resolveEntitlements(context, read.policy)
  if (effective.status === 'unknown') throw new EntitlementUnavailable()
  return effective
}

export function instanceEntitlementContext(
  config: Config,
  routing: boolean,
  organizationId: string,
  personal: boolean,
): EntitlementContext {
  // loadConfig validates prerequisites for Zoom, Meet, Microsoft Calendar, webhooks and SMS.
  return {
    mode: config.HOURMERE_DEPLOYMENT,
    personal,
    origins: config.EMBED_ALLOWED_ORIGINS,
    limits: {
      'workflows.mailPerHour': config.WORKFLOW_OWNER_MAIL_MAX_PER_HOUR,
      'booking.inviteeReschedules': config.BOOKING_MAX_INVITEE_RESCHEDULES,
    },
    features: {
      'embed.widget': config.EMBED_ALLOWED_ORIGINS.length > 0,
      'meetings.zoom': config.ZOOM_MEETINGS_ENABLED,
      'meetings.googleMeet': config.GOOGLE_MEET_ENABLED,
      'meetings.microsoftTeams': !!config.MICROSOFT_CALENDAR_CLIENT_ID,
      webhooks: config.WEBHOOKS_ENABLED,
      slack: config.WEBHOOKS_ENABLED,
      'routing.forms': routing,
      workflows: config.WORKFLOWS_ENABLED,
      'booking.recurring': config.RECURRING_BOOKINGS_ENABLED,
      'booking.slotSnippets': config.SLOT_SNIPPETS_ENABLED,
      'mail.hostNotes': config.FOLLOW_UP_HOST_NOTES_ENABLED,
      'booking.group': true,
      'booking.waitlist': !!config.SMTP_URL && !!config.MAIL_FROM,
      'booking.polls': true,
      'booking.oneTimeLinks': true,
      'team.roundRobin': true,
      'team.collective': true,
      'team.analytics': true,
      'team.publicHome': config.TEAM_PUBLIC_HOME_ORGANIZATION_IDS.includes(organizationId),
      'team.transfer': config.TEAM_OWNERSHIP_TRANSFER_ENABLED,
      'team.bulkCancel': config.TEAM_BOOKING_BULK_CANCELLATION_ENABLED,
      'team.handoffs': config.DEPARTURE_HANDOFFS_ENABLED,
      'identity.scim': config.SCIM_PROVISIONING_ENABLED,
      // Both protocols need encrypted storage for new provider configurations.
      'identity.oidc': config.SSO_OIDC_ENABLED && !!config.SSO_ENCRYPTION_KEY,
      'identity.saml': config.SSO_SAML_ENABLED && !!config.SSO_ENCRYPTION_KEY,
      'api.mcpOAuth': config.MCP_OAUTH_ENABLED,
      // No account verification in this CLI. Production custom roles remain unwired.
      'booking.paid': false,
      'mail.sms': config.SMS_PROVIDER === 'twilio',
      'team.customRoles': false,
      branding: true,
      'branding.hideAttribution': true,
      'domain.custom': config.CUSTOM_DOMAINS_ENABLED,
      'mail.templates': workflowTemplatePolicy(config).enabled,
    },
  }
}
