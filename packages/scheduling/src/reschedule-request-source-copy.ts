import * as Crypto from 'node:crypto'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import * as HourmereAuth from '@hourmere/auth'
import * as HourmereDb from '@hourmere/db'
import * as HourmereAudit from '@hourmere/db/audit'
import * as Entitlements from '@hourmere/db/entitlements'
import * as HourmereTeamWrite from '@hourmere/db/team-write'
import * as Kysely from 'kysely'
import * as PhoneNumbers from 'libphonenumber-js/max'
import { expect } from 'vitest'
import * as Zod from 'zod'
import * as Availability from './availability.ts'
import * as BookingBinding from './booking-binding.ts'
import * as BookingChain from './booking-chain.ts'
import * as BookingPage from './booking-page.ts'
import * as BookingPaymentDetails from './booking-payment-details.ts'
import * as CalendarReplyOrganizer from './calendar-reply-organizer.ts'
import * as ChangeDeadlines from './change-deadlines.ts'
import * as Conferences from './conferences.ts'
import * as Errors from './errors.ts'
import * as EventAdmission from './event-admission.ts'
import * as GroupSeatAdmission from './group-seat-admission.ts'
import * as Hosts from './hosts.ts'
import * as LocationOptions from './location-options.ts'
import * as MeetingPollOutcomes from './meeting-poll-outcomes.ts'
import * as MicrosoftTeams from './microsoft-teams.ts'
import * as NotificationSettings from './notification-settings.ts'
import * as OneTimeLinks from './one-time-links.ts'
import * as PaymentExpiry from './payment-expiry.ts'
import * as PaymentRefunds from './payment-refunds.ts'
import * as Questions from './questions.ts'
import * as RecurringCapabilities from './recurring-capabilities.ts'
import * as RecurringMembers from './recurring-members.ts'
import * as RecurringReads from './recurring-reads.ts'
import * as RoundRobin from './round-robin.ts'
import * as RoutingBooking from './routing-booking.ts'
import * as SuccessRedirect from './success-redirect.ts'
import * as TeamsMeetingLocations from './teams-meeting-locations.ts'
import * as Text from './text.ts'
import * as Waitlist from './waitlist.ts'
import * as WaitlistBooking from './waitlist-booking.ts'

export type BookingModule = Pick<
  typeof import('./bookings.ts'),
  | 'getHostBooking'
  | 'requestReschedule'
  | 'expireRescheduleRequest'
  | 'cancelManagedBooking'
  | 'rescheduleManagedBooking'
>
export type Change = readonly [string, string]
const dependencies: Record<string, object> = {
  'node:crypto': Crypto,
  kysely: Kysely,
  'libphonenumber-js/max': PhoneNumbers,
  zod: Zod,
  '@hourmere/auth': HourmereAuth,
  '@hourmere/db': HourmereDb,
  '@hourmere/db/entitlements': Entitlements,
  './event-admission.ts': EventAdmission,
  '@hourmere/db/audit': HourmereAudit,
  '@hourmere/db/team-write': HourmereTeamWrite,
  './availability.ts': Availability,
  './booking-binding.ts': BookingBinding,
  './booking-chain.ts': BookingChain,
  './booking-page.ts': BookingPage,
  './booking-payment-details.ts': BookingPaymentDetails,
  './calendar-reply-organizer.ts': CalendarReplyOrganizer,
  './change-deadlines.ts': ChangeDeadlines,
  './conferences.ts': Conferences,
  './errors.ts': Errors,
  './hosts.ts': Hosts,
  './location-options.ts': LocationOptions,
  './group-seat-admission.ts': GroupSeatAdmission,
  './meeting-poll-outcomes.ts': MeetingPollOutcomes,
  './microsoft-teams.ts': MicrosoftTeams,
  './notification-settings.ts': NotificationSettings,
  './one-time-links.ts': OneTimeLinks,
  './payment-expiry.ts': PaymentExpiry,
  './payment-refunds.ts': PaymentRefunds,
  './questions.ts': Questions,
  './recurring-capabilities.ts': RecurringCapabilities,
  './recurring-members.ts': RecurringMembers,
  './recurring-reads.ts': RecurringReads,
  './round-robin.ts': RoundRobin,
  './routing-booking.ts': RoutingBooking,
  './success-redirect.ts': SuccessRedirect,
  './teams-meeting-locations.ts': TeamsMeetingLocations,
  './text.ts': Text,
  './waitlist.ts': Waitlist,
  './waitlist-booking.ts': WaitlistBooking,
}

/** Only an in-memory source copy changes; dependencies remain the real service modules. */
export function sourceCopy(change?: Change, findSlots = Availability.findSlots): BookingModule {
  let source = readFileSync(new URL('./bookings.ts', import.meta.url), 'utf8')
  if (change) {
    expect(source.includes(change[0]), 'mutation must match source').toBe(true)
    source = source.replaceAll(...change)
  }
  source = stripTypeScriptTypes(source).replace(/^export \{[^}]*\} from '[^']+'\n/gm, '')
  const bindings: Record<string, unknown> = {}
  source = source.replace(
    /^import\s*\{([\s\S]*?)\}\s*from '([^']+)'\n/gm,
    (_, specifiers: string, specifier: string) => {
      const module = dependencies[specifier] as Record<string, unknown> | undefined
      if (!module) throw new Error(`Missing source-copy dependency: ${specifier}`)
      for (const item of specifiers.split(',')) {
        const [name, alias] = item.trim().split(/\s+as\s+/)
        if (!name) continue
        if (!(name in module)) throw new Error(`Missing source-copy binding: ${name}`)
        bindings[alias ?? name] = name === 'findSlots' ? findSlots : module[name]
      }
      return ''
    },
  )
  return new Function(
    ...Object.keys(bindings),
    `${source.replace(/\bexport /g, '')}; return { getHostBooking, requestReschedule, expireRescheduleRequest, cancelManagedBooking, rescheduleManagedBooking }`,
  )(...Object.values(bindings)) as BookingModule
}
