// Records as the API returns them, for the admin pages' tests.
import type { Booking, EventType, Schedule } from '../api/resources.ts'
import type { components } from '../api/schema.d.ts'
import { ME } from './fake-api.tsx'

const CREATED = '2026-10-01T09:00:00.000Z'

export const EVENT_TYPE_ID = 'e0000000-0000-7000-8000-000000000001'
export const SCHEDULE_ID = 'c0000000-0000-7000-8000-000000000001'
export const OTHER_SCHEDULE_ID = 'c0000000-0000-7000-8000-000000000002'
export const BOOKING_ID = 'b0000000-0000-7000-8000-000000000001'

type EventTypeFixture = Omit<Partial<EventType>, 'recurrence'> &
  Pick<components['schemas']['EventTypeInput'], 'recurrence'>

export function eventType({ recurrence, ...over }: EventTypeFixture = {}): EventType {
  return {
    id: EVENT_TYPE_ID,
    organizationId: ME.organization.id,
    ownerUserId: ME.user.id,
    slug: 'intro-call',
    title: 'Intro call',
    description: null,
    durationMinutes: 30,
    allowedDurationsMinutes: [over.durationMinutes ?? 30],
    slotStepMinutes: null,
    bufferBeforeMinutes: 0,
    bufferAfterMinutes: 0,
    minimumNoticeMinutes: 0,
    bookingWindowDays: null,
    maxBookingsPerDay: null,
    maxBookingsPerWeek: null,
    maxBookingsPerMonth: null,
    rescheduleCutoffMinutes: null,
    cancelCutoffMinutes: null,
    schedulingType: 'individual',
    bookingMode: 'individual',
    groupCapacity: null,
    roundRobinActive: false,
    conferenceOrganizer: null,
    hosts: [{ userId: ME.user.id }],
    locations: null,
    location: null,
    questions: [],
    ...(recurrence !== undefined && {
      recurrence: recurrence && { ...recurrence, maxOccurrences: recurrence.maxOccurrences ?? 12 },
    }),
    waitlist: { enabled: false },
    notifications: {
      reminders: [
        {
          id: 'default-24h',
          offsetMinutes: 1440,
          recipients: { invitee: true, guests: true, host: true },
        },
      ],
      followUps: [],
    },
    isActive: true,
    isHidden: false,
    smsRemindersEnabled: false,
    allowGuests: false,
    position: 0,
    scheduleId: null,
    createdAt: CREATED,
    updatedAt: CREATED,
    ...over,
  }
}

const nineToFive = [{ start: '09:00', end: '17:00' }]

export function schedule(over: Partial<Schedule> = {}): Schedule {
  return {
    id: SCHEDULE_ID,
    name: 'Working hours',
    timeZone: 'Europe/Berlin',
    weeklyHours: {
      monday: nineToFive,
      tuesday: nineToFive,
      wednesday: nineToFive,
      thursday: nineToFive,
      friday: nineToFive,
      saturday: [],
      sunday: [],
    },
    isDefault: true,
    createdAt: CREATED,
    updatedAt: CREATED,
    ...over,
  }
}

/** A booking with Grace (and a guest), in the future unless `start` says otherwise. */
export function booking(over: Partial<Booking> = {}): Booking {
  return {
    id: BOOKING_ID,
    series: null,
    eventTypeId: EVENT_TYPE_ID,
    status: 'confirmed',
    start: '2030-03-04T09:00:00.000Z',
    end: '2030-03-04T09:30:00.000Z',
    title: 'Intro call',
    location: { kind: 'phone', number: '+14155550123' },
    responses: {},
    attendees: [
      {
        name: 'Grace Hopper',
        email: 'grace@example.com',
        timeZone: 'America/New_York',
        locale: 'en',
        isBooker: true,
      },
      {
        name: 'Alan Turing',
        email: 'alan@example.com',
        timeZone: 'America/New_York',
        locale: null,
        isBooker: false,
      },
    ],
    rescheduledFromId: null,
    cancelledAt: null,
    cancelReason: null,
    source: 'web',
    createdAt: '2030-02-01T12:00:00.000Z',
    ...over,
  }
}
