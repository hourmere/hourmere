import type { FeatureKey } from '@hourmere/core/entitlements'
import type { Db } from '@hourmere/db'
import { EntitlementDenied, planAdmission, readPlanAdmission } from '@hourmere/db/entitlements'
import type { PublicEventTypeRecord } from './availability.ts'
import { automaticMeet, automaticZoom } from './conferences.ts'
import { microsoftTeamsLocation } from './microsoft-teams.ts'

/** Use only the persisted owner, including for a caller authenticated in another space. */
export async function publicAdmission(
  db: Db,
  organizationId: string,
  lock: boolean,
  ...features: FeatureKey[]
) {
  try {
    return await (lock ? planAdmission : readPlanAdmission)(db, organizationId, ...features)
  } catch (error) {
    if (error instanceof EntitlementDenied) return false
    throw error
  }
}

/** Static Zoom and Meet labels do not request provider work. */
export function eventFeatures(
  schedulingType: string,
  bookingMode: string | undefined,
  locations: unknown,
) {
  const keys: FeatureKey[] = []
  if (schedulingType === 'round_robin') keys.push('team.roundRobin')
  if (schedulingType === 'collective') keys.push('team.collective')
  if (bookingMode === 'group') keys.push('booking.group')
  if (Array.isArray(locations)) {
    if (locations.some(automaticZoom)) keys.push('meetings.zoom')
    if (locations.some(automaticMeet)) keys.push('meetings.googleMeet')
    if (locations.some(microsoftTeamsLocation)) keys.push('meetings.microsoftTeams')
  }
  return keys
}

/** Optional waitlist and series settings never prevent an ordinary booking. */
export async function publicEventAdmission(
  db: Db,
  event: PublicEventTypeRecord,
  lock: boolean,
  ...required: FeatureKey[]
) {
  const policy = await publicAdmission(
    db,
    event.organizationId,
    lock,
    ...required,
    ...eventFeatures(event.schedulingType, event.bookingMode, event.locations),
  )
  if (policy === false) return undefined
  if (!policy) return event
  return {
    ...event,
    waitlistEnabled: event.waitlistEnabled && policy.features['booking.waitlist'],
    recurrence: policy.features['booking.recurring'] ? event.recurrence : null,
  }
}
