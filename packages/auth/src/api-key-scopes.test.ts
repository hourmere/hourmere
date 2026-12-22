import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { describe, expect, it } from 'vitest'
import type { ApiKeyScope } from './api-key-metadata.ts'
import {
  API_KEY_CLI_OPERATIONS,
  API_KEY_MCP_OPERATIONS,
  API_KEY_OPERATIONS,
  API_KEY_REST_OPERATIONS,
  apiKeyOperation,
} from './api-key-operations.ts'
import {
  ApiKeyScopeError,
  type ApiKeyScopePrincipal,
  apiKeyAllows,
  requireApiKeyOperation,
} from './api-key-scopes.ts'

// Permission expectations are the accepted contract, independent of the runtime classification.
const restContract = {
  other_read: [
    'GET /api/v1/organizations/{organizationId}/entitlements',
    'GET /api/v1/team/sso/providers',
    'GET /api/v1/team/sso/policy',
    'GET /api/v1/routing-forms',
    'GET /api/v1/routing-forms/{id}',
    'GET /api/v1/branding',
    'GET /api/v1/branding/logo/{hash}',
    'GET /api/v1/bookings/export.csv',
    'GET /api/v1/slack-destinations',
    'GET /api/v1/analytics/bookings',
    'GET /api/v1/calendar-connections',
    'GET /api/v1/conference-connections',
    'GET /api/v1/event-type-hosts',
    'GET /api/v1/event-types/{id}/waitlist',
    'GET /api/v1/event-types/{id}/waitlist/entries',
    'GET /api/v1/event-types/{eventTypeId}/one-time-links',
    'GET /api/v1/event-types/{eventTypeId}/one-time-links/{id}',
    'GET /api/v1/schedules',
    'GET /api/v1/schedules/{id}',
    'GET /api/v1/schedules/{id}/availability',
    'GET /api/v1/schedules/{id}/overrides',
    'GET /api/v1/webhooks',
    'GET /api/v1/webhooks/{id}/deliveries',
    'GET /api/v1/workflows',
    'GET /api/v1/workflows/{id}',
    'GET /api/v1/workflows/{id}/runs',
  ],
  booking_read: [
    'GET /api/v1/meeting-polls',
    'GET /api/v1/meeting-polls/{id}',
    'GET /api/v1/meeting-polls/{id}/results',
    'POST /api/v1/public/meeting-polls/read',
    'POST /api/v1/booking-handoffs/offer',
    'POST /api/v1/open-time-snippets',
    'GET /api/v1/book/{token}',
    'GET /api/v1/book/{token}/slots',
    'GET /api/v1/bookings',
    'GET /api/v1/bookings/{id}/attendees',
    'GET /api/v1/group-occurrences/{id}/attendees',
    'GET /api/v1/bookings/{id}',
    'GET /api/v1/bookings/{id}/slots',
    'GET /api/v1/bookings/manage',
    'GET /api/v1/bookings/manage/slots',
    'GET /api/v1/booking-series',
    'GET /api/v1/booking-series/{id}',
    'GET /api/v1/booking-series/manage',
    'GET /api/v1/event-types',
    'GET /api/v1/event-types/{id}',
    'GET /api/v1/me',
    'GET /api/v1/profile',
    'GET /api/v1/booking-link',
    'GET /api/v1/public/{handle}',
    'GET /api/v1/public/-/routing/{handle}/{slug}',
    'GET /api/v1/public/-/routing/teams/{teamSlug}/{slug}',
    'GET /api/v1/public/{handle}/{slug}',
    'GET /api/v1/public/{handle}/{slug}/slots',
    'POST /api/v1/public/{handle}/{slug}/series-preview',
    'POST /api/v1/public/checkout/status',
    'GET /api/v1/public/teams/{handle}/{slug}',
    'GET /api/v1/public/teams/{handle}',
    'GET /api/v1/public/teams/{handle}/{slug}/slots',
    'POST /api/v1/public/teams/{handle}/{slug}/series-preview',
  ],
  booking_write: [
    'POST /api/v1/meeting-polls',
    'POST /api/v1/meeting-polls/{id}/invitations',
    'POST /api/v1/meeting-polls/{id}/invitations/{voterId}/resend',
    'DELETE /api/v1/meeting-polls/{id}/voters/{voterId}',
    'POST /api/v1/meeting-polls/{id}/remove-unverified',
    'POST /api/v1/meeting-polls/{id}/rotate-link',
    'POST /api/v1/meeting-polls/{id}/close',
    'POST /api/v1/meeting-polls/{id}/cancel',
    'DELETE /api/v1/meeting-polls/{id}',
    'POST /api/v1/meeting-polls/{id}/finalize',
    'POST /api/v1/public/-/routing/{handle}/{slug}/route',
    'POST /api/v1/public/-/routing/teams/{teamSlug}/{slug}/route',
    'POST /api/v1/routing-continuations/resolve',
    'POST /api/v1/routing-continuations/slots',
    'POST /api/v1/routing-continuations/bookings',
    'POST /api/v1/public/meeting-polls/enroll',
    'POST /api/v1/public/meeting-polls/recover',
    'POST /api/v1/public/meeting-polls/verify',
    'POST /api/v1/public/meeting-polls/vote',
    'POST /api/v1/booking-handoffs/answer',
    'POST /api/v1/public/meeting-polls/withdraw',
    'POST /api/v1/public/meeting-polls/reminder-opt-out',

    'POST /api/v1/event-types/{eventTypeId}/one-time-links',
    'DELETE /api/v1/event-types/{eventTypeId}/one-time-links/{id}',
    'POST /api/v1/book/{token}/bookings',
    'POST /api/v1/bookings/{id}/calendar-copy/retry',
    'POST /api/v1/bookings/{id}/cancel',
    'POST /api/v1/group-occurrences/{id}/cancel',
    'PATCH /api/v1/bookings/{id}/attendees/{attendeeId}/no-show',
    'POST /api/v1/bookings/{id}/conference/retry',
    'POST /api/v1/bookings/{id}/reschedule',
    'POST /api/v1/bookings/{id}/request-reschedule',
    'POST /api/v1/bookings/manage/cancel',
    'POST /api/v1/bookings/manage/reschedule',
    'POST /api/v1/booking-series/{id}/cancel',
    'POST /api/v1/booking-series/manage/cancel',
    'POST /api/v1/public/{handle}/{slug}/bookings',
    'POST /api/v1/public/{handle}/{slug}/booking-series',
    'POST /api/v1/public/{handle}/{slug}/checkout',
    'POST /api/v1/public/checkout/cancel',
    'POST /api/v1/public/teams/{handle}/{slug}/bookings',
    'POST /api/v1/public/teams/{handle}/{slug}/booking-series',
    'POST /api/v1/public/{handle}/{slug}/waitlist',
    'POST /api/v1/public/{handle}/{slug}/waitlist/resend',
    'POST /api/v1/public/teams/{handle}/{slug}/waitlist',
    'POST /api/v1/public/teams/{handle}/{slug}/waitlist/resend',
  ],
  // Account actions and mailbox recovery never accept keys.
  session_only: [
    'GET /api/v1/account/deletion',
    'POST /api/v1/account/deletion/challenge',
    'POST /api/v1/account/deletion',
    'POST /api/v1/account/deletion/recovery',
    'POST /api/v1/account/deletion/cancel',
    'POST /api/v1/account/deletion/status',
    'GET /api/v1/team/deletion',
    'POST /api/v1/team/deletion/challenge',
    'POST /api/v1/team/deletion',
    'POST /api/v1/team/deletion/cancel',
    'POST /api/v1/team/deletion/status',
    'POST /api/v1/team/sso/domains',
    'POST /api/v1/team/sso/domains/{domainId}/verify',
    'DELETE /api/v1/team/sso/domains/{domainId}',
    'POST /api/v1/team/sso/providers',
    'PATCH /api/v1/team/sso/providers/{providerId}',
    'DELETE /api/v1/team/sso/providers/{providerId}',
    'POST /api/v1/team/sso/providers/{providerId}/test',
    'POST /api/v1/team/sso/providers/{providerId}/activation',
    'PUT /api/v1/team/sso/policy',
    'POST /api/v1/team/sso/providers/{providerId}/link',
    'DELETE /api/v1/team/sso/providers/{providerId}/link',
    'DELETE /api/v1/team/sso/providers/{providerId}/links/{linkId}',
    'POST /api/v1/team/sso/delegations',
    'DELETE /api/v1/team/sso/delegations/{bindingId}',
    'POST /api/v1/team/sso/recovery',
    'POST /api/v1/team/sso/recovery/{enrollmentId}/accept',
    'POST /api/v1/team/sso/recovery/use',
    'GET /api/v1/organizations/{organizationId}/provisioning-tokens',
    'POST /api/v1/organizations/{organizationId}/provisioning-tokens',
    'POST /api/v1/organizations/{organizationId}/provisioning-tokens/{id}/rotate',
    'DELETE /api/v1/organizations/{organizationId}/provisioning-tokens/{id}',
    'GET /api/v1/organizations/{organizationId}/provisioning/sso-binding',
    'PUT /api/v1/organizations/{organizationId}/provisioning/sso-binding',
    'POST /api/v1/organizations/{organizationId}/provisioning/users/{scimUserId}/renew-claim',
    'GET /api/v1/bookings/{id}/organization',
    'DELETE /api/v1/calendar-connections/{id}',
    'POST /api/v1/calendar-connections/caldav/discover',
    'POST /api/v1/calendar-connections/caldav',
    'POST /api/v1/calendar-connections/google/authorize',
    'POST /api/v1/calendar-connections/microsoft/authorize',
    'DELETE /api/v1/conference-connections/{id}',
    'POST /api/v1/conference-connections/{id}/authorize-meetings',
    'POST /api/v1/conference-connections/{id}/reconnect',
    'POST /api/v1/conference-connections/{id}/refresh',
    'POST /api/v1/conference-connections/zoom/authorize',
    'POST /api/v1/conference-connections/zoom/authorize-meetings',
    'GET /api/v1/organizations/{organizationId}/booking-domain',
    'POST /api/v1/organizations/{organizationId}/booking-domain/challenges',
    'DELETE /api/v1/organizations/{organizationId}/booking-domain',
    'GET /api/v1/instance/embed',
    'PUT /api/v1/organizations/{organizationId}/embed-origins',
    'GET /api/v1/mcp-oauth/connections',
    'DELETE /api/v1/mcp-oauth/connections/{id}',
    'POST /api/v1/mcp-oauth/consent',
    'POST /api/v1/mcp-oauth/request',
    'POST /api/v1/mcp-oauth/select',
    'GET /api/v1/readiness/self',
    'GET /api/v1/team/bookings',
    'GET /api/v1/team/bookings/{id}',
    'POST /api/v1/team/bookings/{id}/cancel',
    'GET /api/v1/team/bookings/{id}/handoff-preview',
    'POST /api/v1/team/bookings/{id}/handoff-offers',
    'GET /api/v1/team/bookings/{id}/handoff-offers/{offerId}',
    'POST /api/v1/team/bookings/{id}/handoff-offers/{offerId}/withdraw',
    'POST /api/v1/team/bookings/{id}/handoff-offers/{offerId}/resend',
    'POST /api/v1/team/bookings/{id}/handoff-offers/{offerId}/apply',
    'POST /api/v1/team/bookings/handoff-runs',
    'GET /api/v1/team/bookings/handoff-runs/{runId}',
    'POST /api/v1/team/bookings/handoff-runs/{runId}/control',
    'POST /api/v1/team/bookings/bulk-cancellations/preview',
    'POST /api/v1/team/bookings/bulk-cancellations/{id}/confirm',
    'GET /api/v1/team/bookings/bulk-cancellations/{id}',
    'GET /api/v1/team/invitations',
    'GET /api/v1/team/invitations/{invitationId}',
    'POST /api/v1/team/invitations/{invitationId}/cancel',
    'GET /api/v1/team/member-removals/{operationId}',
    'GET /api/v1/team/members/{memberUserId}/departure-impact',
    'POST /api/v1/team/members/{memberUserId}/removal',
    'GET /api/v1/team/members/{memberUserId}/removal-handling',
    'POST /api/v1/teams/{teamId}/leave',
    'GET /api/v1/teams/{teamId}/ownership-transfer',
    'POST /api/v1/teams/{teamId}/ownership-transfer',
    'POST /api/v1/teams/{teamId}/ownership-transfer/{transferId}/confirm',
    'POST /api/v1/teams/{teamId}/ownership-transfer/{transferId}/revoke',
    'POST /api/v1/teams/{teamId}/ownership-transfer/{transferId}/decline',
    'GET /api/v1/teams/{teamId}/member-readiness',
    'GET /api/v1/teams/{teamId}/readiness',
    'GET /api/v1/teams/{teamId}/permissions',
    'GET /api/v1/teams/{teamId}/permissions-mode',
    'PUT /api/v1/teams/{teamId}/permissions-mode',
    'POST /api/v1/teams/{teamId}/permissions/renew',
    'GET /api/v1/teams/{teamId}/roles',
    'GET /api/v1/teams/{teamId}/roles/{roleId}',
    'POST /api/v1/teams/{teamId}/roles',
    'PATCH /api/v1/teams/{teamId}/roles/{roleId}',
    'DELETE /api/v1/teams/{teamId}/roles/{roleId}',
    'GET /api/v1/teams/{teamId}/members/{memberId}/custom-role',
    'PUT /api/v1/teams/{teamId}/members/{memberId}/custom-role',
  ],
  audit_read: ['GET /api/v1/audit-events', 'GET /api/v1/audit-log/settings'],
  other_write: [
    'POST /api/v1/routing-forms',
    'PATCH /api/v1/routing-forms/{id}',
    'DELETE /api/v1/routing-forms/{id}',
    'POST /api/v1/routing-forms/{id}/publish',
    'POST /api/v1/routing-forms/{id}/preview',
    'PATCH /api/v1/workflows/{id}',
    'DELETE /api/v1/workflows/{id}',
    'POST /api/v1/workflows',
    'POST /api/v1/workflows/preview',
    'PUT /api/v1/audit-log/settings',
    'PATCH /api/v1/branding',
    'POST /api/v1/branding/logo',
    'PUT /api/v1/schedules/{id}/availability',
    'POST /api/v1/slack-destinations',
    'PATCH /api/v1/slack-destinations/{id}',
    'DELETE /api/v1/slack-destinations/{id}',
    'POST /api/v1/slack-destinations/{id}/test',
    'POST /api/v1/calendar-connections/{id}/refresh',
    'PUT /api/v1/calendar-destination',
    'PATCH /api/v1/calendars/{id}',
    'POST /api/v1/calendars/{id}/sync',
    'POST /api/v1/event-types',
    'POST /api/v1/event-types/{id}/duplicate',
    'DELETE /api/v1/event-types/{id}',
    'PATCH /api/v1/event-types/{id}',
    'PUT /api/v1/event-types/{id}/notifications',
    'PUT /api/v1/event-types/{id}/waitlist',
    'DELETE /api/v1/event-types/{id}/waitlist/entries/{entryId}',
    'POST /api/v1/event-types/{id}/round-robin/activate',
    'PUT /api/v1/profile',
    'PATCH /api/v1/profile/name',
    'POST /api/v1/schedules',
    'DELETE /api/v1/schedules/{id}',
    'PATCH /api/v1/schedules/{id}',
    'PUT /api/v1/schedules/{id}/overrides/{date}',
    'DELETE /api/v1/schedules/{id}/overrides/{date}',
    'POST /api/v1/schedules/default',
    'POST /api/v1/webhooks',
    'DELETE /api/v1/webhooks/{id}',
    'PATCH /api/v1/webhooks/{id}',
    'POST /api/v1/webhooks/{id}/rotate-secret',
    'POST /api/v1/webhooks/{id}/end-secret-grace',
  ],
  diagnostic_read: ['GET /api/v1/event-types/{id}/availability-troubleshooting'],
  public_metadata: [
    'GET /api/v1/instance',
    'GET /api/v1/openapi.json',
    'GET /api/v1/public/branding/{organizationId}/logo/{hash}',
  ],
} as const

const allowedClasses: Record<ApiKeyScope, readonly string[]> = {
  full: [
    'booking_read',
    'booking_write',
    'other_read',
    'other_write',
    'audit_read',
    'diagnostic_read',
    'session_only',
    'public_metadata',
  ],
  read: ['booking_read', 'other_read', 'public_metadata'],
  bookings: ['booking_read', 'booking_write', 'public_metadata'],
}

type Allows = typeof apiKeyAllows

function sourceCopyPolicy(
  replacement?: readonly [string, string],
  operation = apiKeyOperation,
): Allows {
  let source = readFileSync(new URL('./api-key-scopes.ts', import.meta.url), 'utf8')
  if (replacement) {
    expect(source.includes(replacement[0]), 'source-copy mutation anchor').toBe(true)
    source = source.replace(replacement[0], replacement[1])
  }
  source = source.replace(/^import .*?from '[^']+'\n/gm, '')
  source = stripTypeScriptTypes(source).replace(/\bexport /g, '')
  return new Function('apiKeyOperation', `${source}; return apiKeyAllows`)(operation) as Allows
}

function sourceCopyRegistry(replacement?: readonly [string, string]): typeof apiKeyOperation {
  let source = readFileSync(new URL('./api-key-operations.ts', import.meta.url), 'utf8')
  if (replacement) {
    expect(source.includes(replacement[0]), 'source-copy mutation anchor').toBe(true)
    source = source.replace(replacement[0], replacement[1])
  }
  source = source.replace(/^import .*?from '[^']+'\n/gm, '')
  source = stripTypeScriptTypes(source).replace(/\bexport /g, '')
  return new Function(`${source}; return apiKeyOperation`)() as typeof apiKeyOperation
}

function sourceCopyRequirement(
  replacement?: readonly [string, string],
): typeof requireApiKeyOperation {
  let source = readFileSync(new URL('./api-key-scopes.ts', import.meta.url), 'utf8')
  if (replacement) {
    expect(source.includes(replacement[0]), 'source-copy mutation anchor').toBe(true)
    source = source.replace(replacement[0], replacement[1])
  }
  source = source.replace(/^import .*?from '[^']+'\n/gm, '')
  source = stripTypeScriptTypes(source).replace(/\bexport /g, '')
  return new Function('apiKeyOperation', `${source}; return requireApiKeyOperation`)(
    apiKeyOperation,
  ) as typeof requireApiKeyOperation
}

function verifyRequiredScope(requireOperation: typeof requireApiKeyOperation) {
  expect(() =>
    requireOperation({ kind: 'api_key', apiKeyScope: 'read' }, 'mcp:create_booking'),
  ).toThrow('This API key does not allow this operation.')
}

function verifyFrozenScopes(operation: typeof apiKeyOperation) {
  const row = operation('GET /api/v1/schedules')
  if (!row) throw new Error('Missing scope fixture')
  expect(() => (row.allowedScopes as string[]).push('bookings')).toThrow(TypeError)
}

function verifyUnknownDenied(allows: Allows) {
  for (const apiKeyScope of ['read', 'bookings'] as const) {
    for (const id of [
      'GET /api/v1/future',
      'POST /api/v1/future',
      'mcp:future',
      'mcp:create_booking:future',
      'cli:future',
      'GET /api/v1/schedules/actual-id',
    ]) {
      expect(allows({ kind: 'api_key', apiKeyScope }, id), `${apiKeyScope} ${id}`).toBe(false)
    }
  }
}

function verifyMinimalBookingReads(allows: Allows) {
  const principal = { kind: 'api_key', apiKeyScope: 'bookings' } as const
  for (const id of restContract.other_read) expect(allows(principal, id), id).toBe(false)
  for (const tool of [
    'list_schedules',
    'get_schedule',
    'get_schedule_availability',
    'list_calendar_connections',
    'list_conference_connections',
  ]) {
    expect(allows(principal, `mcp:${tool}`), tool).toBe(false)
  }
}

function verifyOneTimeWrites(allows: Allows) {
  for (const id of ['POST /api/v1/book/{token}/bookings', 'mcp:create_booking:oneTimeLink']) {
    expect(allows({ kind: 'api_key', apiKeyScope: 'read' }, id)).toBe(false)
    for (const apiKeyScope of ['full', 'bookings'] as const) {
      expect(allows({ kind: 'api_key', apiKeyScope }, id)).toBe(true)
    }
  }
}

it('authorizes routed booking over REST, MCP and CLI with full or bookings keys', () => {
  const rest = 'POST /api/v1/routing-continuations/bookings'
  expect(apiKeyOperation(rest)).toMatchObject({ authentication: 'optional_key' })
  for (const id of [rest, 'mcp:create_booking:routed', 'cli:book']) {
    expect(apiKeyAllows({ kind: 'api_key', apiKeyScope: 'read' }, id), id).toBe(false)
    for (const apiKeyScope of ['full', 'bookings'] as const)
      expect(apiKeyAllows({ kind: 'api_key', apiKeyScope }, id), id).toBe(true)
  }
})

function verifyPollWriteScopes(allows: Allows) {
  for (const id of [
    'POST /api/v1/meeting-polls/{id}/finalize',
    'mcp:finalize_meeting_poll',
    'cli:polls finalize',
    'POST /api/v1/meeting-polls',
    'mcp:create_meeting_poll',
    'cli:polls create',
    'POST /api/v1/meeting-polls/{id}/invitations',
    'mcp:invite_meeting_poll_voters',
    'cli:polls invite',
    'POST /api/v1/meeting-polls/{id}/invitations/{voterId}/resend',
    'mcp:resend_meeting_poll_invitation',
    'cli:polls resend-invitation',
    'DELETE /api/v1/meeting-polls/{id}/voters/{voterId}',
    'mcp:remove_meeting_poll_voter',
    'cli:polls remove-voter',
    'POST /api/v1/meeting-polls/{id}/remove-unverified',
    'mcp:remove_unverified_meeting_poll_voters',
    'cli:polls remove-unverified',
    'POST /api/v1/meeting-polls/{id}/rotate-link',
    'mcp:rotate_meeting_poll_link',
    'cli:polls rotate-link',
  ]) {
    expect(allows({ kind: 'api_key', apiKeyScope: 'read' }, id), id).toBe(false)
    for (const apiKeyScope of ['full', 'bookings'] as const)
      expect(allows({ kind: 'api_key', apiKeyScope }, id), id).toBe(true)
  }
}

function verifyOneTimeManagementScopes(operation: typeof apiKeyOperation) {
  for (const id of [
    'POST /api/v1/event-types/{eventTypeId}/one-time-links',
    'DELETE /api/v1/event-types/{eventTypeId}/one-time-links/{id}',
    'mcp:create_one_time_link',
    'mcp:revoke_one_time_link',
    'cli:one-time-links create',
    'cli:one-time-links revoke',
  ]) {
    expect(operation(id), id).toMatchObject({
      operationClass: 'booking_write',
      allowedScopes: ['full', 'bookings'],
    })
  }
  for (const id of [
    'GET /api/v1/event-types/{eventTypeId}/one-time-links',
    'GET /api/v1/event-types/{eventTypeId}/one-time-links/{id}',
    'mcp:list_one_time_links',
    'cli:one-time-links list',
  ]) {
    expect(operation(id), id).toMatchObject({
      operationClass: 'other_read',
      allowedScopes: ['full', 'read'],
    })
  }
}

function verifyEventTypeConfigurationScopes(operation: typeof apiKeyOperation) {
  for (const tool of ['create_event_type', 'update_event_type', 'duplicate_event_type']) {
    expect(operation(`mcp:${tool}`)).toMatchObject({
      operationClass: 'other_write',
      allowedScopes: ['full'],
    })
  }
  for (const command of ['create-event', 'update-event', 'duplicate-event']) {
    expect(operation(`cli:${command}`)).toMatchObject({
      operationClass: 'other_write',
      allowedScopes: ['full'],
    })
  }
}

function verifyNotificationWrites(allows: Allows) {
  for (const id of [
    'PUT /api/v1/event-types/{id}/notifications',
    'mcp:set_event_type_notifications',
    'cli:set-event-notifications',
  ]) {
    for (const apiKeyScope of ['full', 'read', 'bookings'] as const)
      expect(allows({ kind: 'api_key', apiKeyScope }, id), `${apiKeyScope} ${id}`).toBe(
        apiKeyScope === 'full',
      )
  }
}

function verifyWaitlistScopes(operation: typeof apiKeyOperation) {
  for (const id of [
    'GET /api/v1/event-types/{id}/waitlist',
    'GET /api/v1/event-types/{id}/waitlist/entries',
    'mcp:get_event_type_waitlist',
    'mcp:list_waitlist_entries',
    'cli:event-waitlist',
    'cli:waitlist-entries',
  ])
    expect(operation(id)?.allowedScopes).toEqual(['full', 'read'])
  for (const id of [
    'PUT /api/v1/event-types/{id}/waitlist',
    'DELETE /api/v1/event-types/{id}/waitlist/entries/{entryId}',
    'mcp:set_event_type_waitlist',
    'mcp:remove_waitlist_entry',
    'cli:set-event-waitlist',
    'cli:remove-waitlist-entry',
  ])
    expect(operation(id)?.allowedScopes).toEqual(['full'])
  for (const name of ['join_waitlist', 'resend_waitlist_verification'])
    for (const mode of ['', ':personal', ':team'])
      expect(operation(`mcp:${name}${mode}`)?.allowedScopes).toEqual(['full', 'bookings'])
  for (const name of ['join-waitlist', 'resend-waitlist-verification'])
    expect(operation(`cli:${name}`)?.allowedScopes).toEqual(['full', 'bookings'])
}

describe('shared API-key scope policy', () => {
  it('detects reclassifying poll finalization as a booking read', () => {
    verifyPollWriteScopes(apiKeyAllows)
    const mutated = sourceCopyRegistry([
      "rest('POST', '/api/v1/meeting-polls/{id}/finalize', 'booking_write', 'key')",
      "rest('POST', '/api/v1/meeting-polls/{id}/finalize', 'booking_read', 'key')",
    ])
    expect(() => verifyPollWriteScopes(sourceCopyPolicy(undefined, mutated))).toThrow(
      expect.objectContaining({
        name: 'AssertionError',
        message: expect.stringContaining('POST /api/v1/meeting-polls/{id}/finalize'),
      }),
    )
  })

  for (const [operationClass, operations] of Object.entries(restContract)) {
    describe(operationClass, () => {
      it.each(operations)('%s follows the full/read/bookings contract', (id) => {
        expect(apiKeyOperation(id)?.operationClass).toBe(operationClass)
        for (const apiKeyScope of ['full', 'read', 'bookings'] as const) {
          expect(apiKeyAllows({ kind: 'api_key', apiKeyScope }, id), `${apiKeyScope} ${id}`).toBe(
            allowedClasses[apiKeyScope].includes(operationClass),
          )
        }
      })
    })
  }

  it('has exactly the classified REST routes and no duplicate operation IDs', () => {
    expect(API_KEY_REST_OPERATIONS.map((operation) => operation.id).sort()).toEqual(
      Object.values(restContract).flat().sort(),
    )
    expect(new Set(API_KEY_OPERATIONS.map((operation) => operation.id)).size).toBe(
      API_KEY_OPERATIONS.length,
    )
  })

  it('preserves the exact MCP discovery sets and CLI inheritance', () => {
    const expected = {
      full: [
        'delete_workflow',
        'preview_workflow',
        'list_routing_forms',
        'get_routing_form',
        'create_routing_form',
        'update_routing_form',
        'archive_routing_form',
        'publish_routing_form',
        'preview_routing_form',
        'get_public_routing_form',
        'get_public_team',
        'route_lead',
        'resolve_routing_continuation',
        'find_routed_slots',
        'update_workflow',
        'create_workflow',
        'list_audit_events',
        'get_audit_log_settings',
        'set_audit_log_settings',
        'troubleshoot_availability',
        'get_organization_entitlements',
        'get_branding',
        'set_branding',
        'save_schedule_availability',
        'list_slack_destinations',
        'create_slack_destination',
        'update_slack_destination',
        'delete_slack_destination',
        'test_slack_destination',
        'list_webhooks',
        'create_webhook',
        'update_webhook',
        'delete_webhook',
        'rotate_webhook_secret',
        'end_webhook_secret_grace',
        'list_webhook_deliveries',
        'whoami',
        'find_available_slots',
        'preview_booking_series',
        'create_booking_series',
        'generate_open_time_snippet',
        'create_booking',
        'reschedule_booking',
        'request_reschedule',
        'cancel_booking',
        'cancel_booking_series',
        'cancel_group_occurrence',
        'list_bookings',
        'list_booking_series',
        'get_booking_series',
        'get_booking',
        'get_booking_attendees',
        'get_group_occurrence_attendees',
        'export_bookings',
        'get_booking_activity',
        'retry_conference',
        'retry_calendar_copy',
        'set_attendee_no_show',
        'get_profile',
        'update_profile',
        'list_event_types',
        'get_event_type',
        'set_event_type_notifications',
        'list_schedules',
        'get_schedule',
        'get_schedule_availability',
        'create_event_type',
        'duplicate_event_type',
        'update_event_type',
        'create_one_time_link',
        'list_one_time_links',
        'revoke_one_time_link',
        'list_calendar_connections',
        'list_conference_connections',
        'get_event_type_waitlist',
        'set_event_type_waitlist',
        'list_waitlist_entries',
        'remove_waitlist_entry',
        'join_waitlist',
        'resend_waitlist_verification',
        'list_meeting_polls',
        'get_meeting_poll',
        'get_meeting_poll_results',
        'close_meeting_poll',
        'cancel_meeting_poll',
        'delete_meeting_poll',
        'finalize_meeting_poll',
        'create_meeting_poll',
        'invite_meeting_poll_voters',
        'resend_meeting_poll_invitation',
        'remove_meeting_poll_voter',
        'remove_unverified_meeting_poll_voters',
        'rotate_meeting_poll_link',
        'read_meeting_poll',
        'read_booking_handoff_offer',
        'enroll_meeting_poll_voter',
        'recover_meeting_poll_voter',
        'verify_meeting_poll_voter',
        'submit_meeting_poll_vote',
        'answer_booking_handoff_offer',
        'withdraw_meeting_poll_vote',
        'opt_out_meeting_poll_reminder',

        'list_sso_providers',
        'get_sso_policy',
        'list_workflows',
        'get_workflow',
        'list_workflow_runs',
      ],
      read: [
        'list_meeting_polls',
        'get_meeting_poll',
        'get_meeting_poll_results',
        'read_meeting_poll',
        'read_booking_handoff_offer',
        'get_public_routing_form',
        'get_public_team',
        'list_routing_forms',
        'get_routing_form',
        'get_organization_entitlements',
        'get_branding',
        'list_slack_destinations',
        'list_webhooks',
        'list_webhook_deliveries',
        'whoami',
        'find_available_slots',
        'preview_booking_series',
        'generate_open_time_snippet',
        'list_bookings',
        'list_booking_series',
        'get_booking_series',
        'get_booking',
        'get_booking_attendees',
        'get_group_occurrence_attendees',
        'export_bookings',
        'get_booking_activity',
        'get_profile',
        'list_event_types',
        'get_event_type',
        'list_schedules',
        'get_schedule',
        'get_schedule_availability',
        'list_one_time_links',
        'list_calendar_connections',
        'list_conference_connections',
        'get_event_type_waitlist',
        'list_waitlist_entries',
        'list_sso_providers',
        'get_sso_policy',
        'list_workflows',
        'get_workflow',
        'list_workflow_runs',
      ],
      bookings: [
        'get_public_routing_form',
        'get_public_team',
        'route_lead',
        'resolve_routing_continuation',
        'find_routed_slots',
        'create_one_time_link',
        'revoke_one_time_link',
        'whoami',
        'find_available_slots',
        'preview_booking_series',
        'create_booking_series',
        'generate_open_time_snippet',
        'create_booking',
        'reschedule_booking',
        'request_reschedule',
        'cancel_booking',
        'cancel_booking_series',
        'cancel_group_occurrence',
        'list_bookings',
        'list_booking_series',
        'get_booking_series',
        'get_booking',
        'get_booking_attendees',
        'get_group_occurrence_attendees',
        'retry_conference',
        'retry_calendar_copy',
        'set_attendee_no_show',
        'get_profile',
        'list_event_types',
        'get_event_type',
        'join_waitlist',
        'resend_waitlist_verification',
        'list_meeting_polls',
        'get_meeting_poll',
        'get_meeting_poll_results',
        'close_meeting_poll',
        'cancel_meeting_poll',
        'delete_meeting_poll',
        'finalize_meeting_poll',
        'create_meeting_poll',
        'invite_meeting_poll_voters',
        'resend_meeting_poll_invitation',
        'remove_meeting_poll_voter',
        'remove_unverified_meeting_poll_voters',
        'rotate_meeting_poll_link',
        'read_meeting_poll',
        'read_booking_handoff_offer',
        'enroll_meeting_poll_voter',
        'recover_meeting_poll_voter',
        'verify_meeting_poll_voter',
        'submit_meeting_poll_vote',
        'answer_booking_handoff_offer',
        'withdraw_meeting_poll_vote',
        'opt_out_meeting_poll_reminder',
      ],
    }
    for (const apiKeyScope of ['full', 'read', 'bookings'] as const) {
      const principal = { kind: 'api_key', apiKeyScope } as const
      expect(
        API_KEY_MCP_OPERATIONS.filter(
          (operation) => operation.mode === undefined && apiKeyAllows(principal, operation.id),
        )
          .map((operation) => operation.tool)
          .sort(),
      ).toEqual(expected[apiKeyScope].sort())
      for (const operation of API_KEY_CLI_OPERATIONS) {
        expect(apiKeyAllows(principal, operation.id)).toBe(
          expected[apiKeyScope].includes(operation.tool),
        )
      }
    }
  })

  it('allows one-time consumption only as a booking write', () => verifyOneTimeWrites(apiKeyAllows))

  it('requires booking write access for one-time link writes and read for history', () =>
    verifyOneTimeManagementScopes(apiKeyOperation))

  it('denies unknown operations and never matches actual paths or HTTP/MCP hints', () =>
    verifyUnknownDenied(apiKeyAllows))
  it('excludes raw configuration and integration metadata from bookings', () =>
    verifyMinimalBookingReads(apiKeyAllows))
  it('allows only full keys to configure notifications across REST, MCP and CLI', () =>
    verifyNotificationWrites(apiKeyAllows))

  it('classifies event type writes as full-only account configuration', () =>
    verifyEventTypeConfigurationScopes(apiKeyOperation))

  it('separates manager waitlist reads and writes from invitee admission', () =>
    verifyWaitlistScopes(apiKeyOperation))

  it('lets full and non-key principals retain their native authorization for unknown operations', () => {
    const principals: ApiKeyScopePrincipal[] = [
      { kind: 'api_key', apiKeyScope: 'full' },
      { kind: 'session' },
      { kind: 'oauth' },
    ]
    for (const principal of principals) expect(apiKeyAllows(principal, 'unknown')).toBe(true)
  })

  it('returns an opaque uniform insufficient_scope error', () => {
    for (const id of [
      'POST /api/v1/event-types',
      'POST /api/v1/event-types/{id}/duplicate',
      'POST /api/v1/public/{handle}/{slug}/bookings',
      'mcp:create_booking',
      'unknown',
    ]) {
      expect(() => requireApiKeyOperation({ kind: 'api_key', apiKeyScope: 'read' }, id)).toThrow(
        ApiKeyScopeError,
      )
      try {
        requireApiKeyOperation({ kind: 'api_key', apiKeyScope: 'read' }, id)
      } catch (error) {
        expect(error).toMatchObject({
          name: 'ApiKeyScopeError',
          status: 403,
          error: 'insufficient_scope',
          message: 'This API key does not allow this operation.',
        })
      }
    }
  })

  it('freezes every policy row and its nested authorization data', () => {
    expect(Object.isFrozen(API_KEY_OPERATIONS)).toBe(true)
    for (const operation of API_KEY_OPERATIONS) {
      expect(Object.isFrozen(operation)).toBe(true)
      expect(Object.isFrozen(operation.allowedScopes)).toBe(true)
      if ('rest' in operation) expect(Object.isFrozen(operation.rest)).toBe(true)
    }
  })
})

describe('scope policy source-copy mutation checks', () => {
  it.each([
    [
      "rest('GET', '/api/v1/bookings/export.csv', 'other_read'",
      "rest('GET', '/api/v1/bookings/export.csv', 'booking_read'",
    ],
    ["mcp('export_bookings', 'other_read'", "mcp('export_bookings', 'booking_read'"],
    ["cli('export', 'export_bookings')", "cli('export', 'list_bookings')"],
  ] as const)('kills broadened export scope: %s', (before, after) => {
    const verify = (operation: typeof apiKeyOperation) => {
      for (const id of ['GET /api/v1/bookings/export.csv', 'mcp:export_bookings', 'cli:export'])
        expect(operation(id)?.allowedScopes).toEqual(['full', 'read'])
    }
    verify(sourceCopyRegistry())
    expect(() => verify(sourceCopyRegistry([before, after]))).toThrow()
  })

  it.each([
    [
      "mcp('get_event_type_waitlist', 'other_read'",
      "mcp('get_event_type_waitlist', 'booking_read'",
    ],

    [
      "rest('GET', '/api/v1/event-types/{id}/waitlist/entries', 'other_read'",
      "rest('GET', '/api/v1/event-types/{id}/waitlist/entries', 'booking_read'",
    ],
    [
      "rest('PUT', '/api/v1/event-types/{id}/waitlist', 'other_write'",
      "rest('PUT', '/api/v1/event-types/{id}/waitlist', 'booking_write'",
    ],
    [
      "rest('DELETE', '/api/v1/event-types/{id}/waitlist/entries/{entryId}', 'other_write'",
      "rest('DELETE', '/api/v1/event-types/{id}/waitlist/entries/{entryId}', 'booking_write'",
    ],
    ["mcp('list_waitlist_entries', 'other_read'", "mcp('list_waitlist_entries', 'booking_read'"],
    [
      "mcp('set_event_type_waitlist', 'other_write'",
      "mcp('set_event_type_waitlist', 'booking_write'",
    ],
    ["mcp('remove_waitlist_entry', 'other_write'", "mcp('remove_waitlist_entry', 'booking_write'"],
    ["mcp(tool, 'booking_write', [personal, team])", "mcp(tool, 'booking_read', [personal, team])"],
    [
      "cli('waitlist-entries', 'list_waitlist_entries')",
      "cli('waitlist-entries', 'list_bookings')",
    ],
  ] as const)('kills broadened waitlist scope policy: %s', (before, after) => {
    verifyWaitlistScopes(sourceCopyRegistry())
    expect(() => verifyWaitlistScopes(sourceCopyRegistry([before, after]))).toThrow(
      expect.objectContaining({ name: 'AssertionError' }),
    )
  })
  it.each([
    [
      "rest('POST', '/api/v1/event-types/{eventTypeId}/one-time-links', 'booking_write'",
      "rest('POST', '/api/v1/event-types/{eventTypeId}/one-time-links', 'booking_read'",
    ],
    [
      "rest('DELETE', '/api/v1/event-types/{eventTypeId}/one-time-links/{id}', 'booking_write'",
      "rest('DELETE', '/api/v1/event-types/{eventTypeId}/one-time-links/{id}', 'booking_read'",
    ],
    [
      "rest('GET', '/api/v1/event-types/{eventTypeId}/one-time-links', 'other_read'",
      "rest('GET', '/api/v1/event-types/{eventTypeId}/one-time-links', 'booking_read'",
    ],
    [
      "rest('GET', '/api/v1/event-types/{eventTypeId}/one-time-links/{id}', 'other_read'",
      "rest('GET', '/api/v1/event-types/{eventTypeId}/one-time-links/{id}', 'booking_read'",
    ],
    ["mcp('create_one_time_link', 'booking_write'", "mcp('create_one_time_link', 'booking_read'"],
    ["mcp('revoke_one_time_link', 'booking_write'", "mcp('revoke_one_time_link', 'booking_read'"],
    ["mcp('list_one_time_links', 'other_read'", "mcp('list_one_time_links', 'booking_read'"],
    [
      "cli('one-time-links create', 'create_one_time_link')",
      "cli('one-time-links create', 'create_event_type')",
    ],
    [
      "cli('one-time-links revoke', 'revoke_one_time_link')",
      "cli('one-time-links revoke', 'update_event_type')",
    ],
    [
      "cli('one-time-links list', 'list_one_time_links')",
      "cli('one-time-links list', 'list_bookings')",
    ],
  ] as const)('kills broadened one-time management scopes: %s', (before, after) => {
    verifyOneTimeManagementScopes(sourceCopyRegistry())
    expect(() => verifyOneTimeManagementScopes(sourceCopyRegistry([before, after]))).toThrow(
      expect.objectContaining({ name: 'AssertionError' }),
    )
  })
  it.each([
    [
      "rest('POST', '/api/v1/book/{token}/bookings', 'booking_write', 'optional_key')",
      "rest('POST', '/api/v1/book/{token}/bookings', 'booking_read', 'optional_key')",
    ],
    [
      "mcp('create_booking', 'booking_write', ['POST /api/v1/book/{token}/bookings'], 'oneTimeLink')",
      "mcp('create_booking', 'booking_read', ['POST /api/v1/book/{token}/bookings'], 'oneTimeLink')",
    ],
  ] as const)('kills broadened one-time consumption: %s', (before, after) => {
    verifyOneTimeWrites(sourceCopyPolicy(undefined, sourceCopyRegistry()))
    const mutant = sourceCopyPolicy(undefined, sourceCopyRegistry([before, after]))
    expect(() => verifyOneTimeWrites(mutant)).toThrow(
      expect.objectContaining({ name: 'AssertionError' }),
    )
  })
  it.each(['create_event_type', 'update_event_type'])(
    'kills classifying %s as a booking action',
    (tool) => {
      verifyEventTypeConfigurationScopes(sourceCopyRegistry())
      expect(() =>
        verifyEventTypeConfigurationScopes(
          sourceCopyRegistry([`mcp('${tool}', 'other_write'`, `mcp('${tool}', 'booking_write'`]),
        ),
      ).toThrow(expect.objectContaining({ name: 'AssertionError' }))
    },
  )
  it('verifies the unmodified source copies', () => {
    verifyUnknownDenied(sourceCopyPolicy(undefined, sourceCopyRegistry()))
    verifyMinimalBookingReads(sourceCopyPolicy(undefined, sourceCopyRegistry()))
    verifyRequiredScope(sourceCopyRequirement())
    verifyFrozenScopes(sourceCopyRegistry())
    verifyNotificationWrites(sourceCopyPolicy(undefined, sourceCopyRegistry()))
  })
  it('kills removing the common throwing scope assertion', () => {
    const mutant = sourceCopyRequirement([
      'if (!apiKeyAllows(principal, operationId))',
      'if (false)',
    ])
    expect(() => verifyRequiredScope(mutant)).toThrow(
      expect.objectContaining({ name: 'AssertionError' }),
    )
    verifyRequiredScope(sourceCopyRequirement())
  })
  it('kills allowing mutation of the registry scope arrays', () => {
    const mutant = sourceCopyRegistry([
      "other_read: Object.freeze(['full', 'read'] as const)",
      "other_read: ['full', 'read'] as const",
    ])
    expect(() => verifyFrozenScopes(mutant)).toThrow(
      expect.objectContaining({ name: 'AssertionError' }),
    )
    verifyFrozenScopes(sourceCopyRegistry())
  })
  it('kills default-allow for an unclassified operation with a real denial assertion', () => {
    const mutant = sourceCopyPolicy(['?? false', '?? true'])
    expect(() => verifyUnknownDenied(mutant)).toThrow(
      expect.objectContaining({ name: 'AssertionError' }),
    )
    verifyUnknownDenied(sourceCopyPolicy())
  })
  it.each([
    [
      "rest('GET', '/api/v1/schedules', 'other_read', 'key')",
      "rest('GET', '/api/v1/schedules', 'booking_read', 'key')",
    ],
    [
      "mcp('list_calendar_connections', 'other_read'",
      "mcp('list_calendar_connections', 'booking_read'",
    ],
  ] as const)('kills broadened bookings reads: %s', (before, after) => {
    const mutant = sourceCopyPolicy(undefined, sourceCopyRegistry([before, after]))
    expect(() => verifyMinimalBookingReads(mutant)).toThrow(
      expect.objectContaining({ name: 'AssertionError' }),
    )
    verifyMinimalBookingReads(sourceCopyPolicy(undefined, sourceCopyRegistry()))
  })
  it.each([
    [
      "rest('PUT', '/api/v1/event-types/{id}/notifications', 'other_write', 'key')",
      "rest('PUT', '/api/v1/event-types/{id}/notifications', 'booking_write', 'key')",
    ],
    [
      "mcp('set_event_type_notifications', 'other_write'",
      "mcp('set_event_type_notifications', 'booking_write'",
    ],
    [
      "cli('set-event-notifications', 'set_event_type_notifications')",
      "cli('set-event-notifications', 'create_booking')",
    ],
  ] as const)('kills broadened notification writes: %s', (before, after) => {
    const mutant = sourceCopyPolicy(undefined, sourceCopyRegistry([before, after]))
    expect(() => verifyNotificationWrites(mutant)).toThrow(
      expect.objectContaining({ name: 'AssertionError' }),
    )
    verifyNotificationWrites(sourceCopyPolicy(undefined, sourceCopyRegistry()))
  })
})

describe('branding scope source-copy protections', () => {
  function verify(operation = apiKeyOperation) {
    for (const id of [
      'GET /api/v1/branding',
      'GET /api/v1/branding/logo/{hash}',
      'mcp:get_branding',
      'cli:branding get',
    ])
      expect(operation(id)?.allowedScopes).toEqual(['full', 'read'])
    for (const id of [
      'PATCH /api/v1/branding',
      'POST /api/v1/branding/logo',
      'mcp:set_branding',
      'cli:branding set',
    ])
      expect(operation(id)?.allowedScopes).toEqual(['full'])
  }
  it('keeps the accepted read/write scope matrix in source copies', () =>
    verify(sourceCopyRegistry()))
  it.each([
    [
      "rest('GET', '/api/v1/branding', 'other_read'",
      "rest('GET', '/api/v1/branding', 'booking_read'",
    ],
    [
      "rest('GET', '/api/v1/branding/logo/{hash}', 'other_read'",
      "rest('GET', '/api/v1/branding/logo/{hash}', 'booking_read'",
    ],
    [
      "rest('PATCH', '/api/v1/branding', 'other_write'",
      "rest('PATCH', '/api/v1/branding', 'booking_write'",
    ],
    [
      "rest('POST', '/api/v1/branding/logo', 'other_write'",
      "rest('POST', '/api/v1/branding/logo', 'booking_write'",
    ],
    ["mcp('get_branding', 'other_read'", "mcp('get_branding', 'booking_read'"],
    ["mcp('set_branding', 'other_write'", "mcp('set_branding', 'booking_write'"],
    ["cli('branding set', 'set_branding')", "cli('branding set', 'create_booking')"],
    ["cli('branding get', 'get_branding')", "cli('branding get', 'get_profile')"],
  ] as const)('kills broadened authority %s', (before, after) => {
    expect(() => verify(sourceCopyRegistry([before, after]))).toThrow(
      expect.objectContaining({ name: 'AssertionError' }),
    )
  })
})

describe('availability troubleshooting scope source-copy protections', () => {
  const ids = [
    'GET /api/v1/event-types/{id}/availability-troubleshooting',
    'mcp:troubleshoot_availability',
    'cli:troubleshoot-availability',
  ]
  function verify(allows: Allows) {
    for (const id of ids) {
      expect(allows({ kind: 'api_key', apiKeyScope: 'full' }, id), id).toBe(true)
      expect(allows({ kind: 'api_key', apiKeyScope: 'read' }, id), id).toBe(false)
      expect(allows({ kind: 'api_key', apiKeyScope: 'bookings' }, id), id).toBe(false)
    }
  }

  it('keeps read-only diagnostics full-scope only', () => verify(apiKeyAllows))

  it.each([
    [
      "rest('GET', '/api/v1/event-types/{id}/availability-troubleshooting', 'diagnostic_read', 'key')",
      "rest('GET', '/api/v1/event-types/{id}/availability-troubleshooting', 'other_read', 'key')",
    ],
    [
      "mcp('troubleshoot_availability', 'diagnostic_read'",
      "mcp('troubleshoot_availability', 'booking_read'",
    ],
    [
      "cli('troubleshoot-availability', 'troubleshoot_availability')",
      "cli('troubleshoot-availability', 'whoami')",
    ],
    [
      "  diagnostic_read: Object.freeze(['full'] as const),",
      "  diagnostic_read: Object.freeze(['full', 'read'] as const),",
    ],
  ] as const)('kills broadened diagnostics: %s', (before, after) => {
    const mutant = sourceCopyPolicy(undefined, sourceCopyRegistry([before, after]))
    expect(() => verify(mutant)).toThrow(expect.objectContaining({ name: 'AssertionError' }))
    verify(sourceCopyPolicy(undefined, sourceCopyRegistry()))
  })
})
