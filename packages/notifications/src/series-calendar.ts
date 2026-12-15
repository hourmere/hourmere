import {
  calendarSnapshotAttachment,
  calendarSummary,
  type IcsPerson,
  type IcsSnapshotEvent,
  icsAttachment,
  type SeriesEmailMember,
  seriesMemberDescription,
  seriesOccurrenceCancellationEmail,
} from '@hourmere/mail'
import { CALENDAR_UID_DOMAIN } from './index.ts'

export interface SeriesCalendarMember extends SeriesEmailMember {
  ordinal: number
  rootId: string
  depth: number
  organizer: IcsPerson
  hasProviderCopy: boolean
}

type SnapshotAction =
  | { kind: 'confirmed' }
  | { kind: 'cancelled'; previouslyDelivered: ReadonlySet<number> }
  | { kind: 'link_update'; previousReportAt: Date | null }

type CalendarRecipient = IcsPerson & { role: 'booker' | 'guest' | 'host'; locale: string | null }

function seriesCalendarEvent(
  member: SeriesCalendarMember,
  recipient: CalendarRecipient,
  eventName: string,
  otherName: string,
  stamp: Temporal.Instant,
  status: IcsSnapshotEvent['status'],
): IcsSnapshotEvent {
  const description = seriesMemberDescription(member, recipient.locale) || undefined
  return {
    uid: `${member.rootId}@${CALENDAR_UID_DOMAIN}`,
    sequence: member.depth + (status === 'CANCELLED' ? 1 : 0),
    stamp,
    start: member.start,
    end: member.end,
    status,
    summary: calendarSummary(eventName, otherName, recipient.locale),
    description,
    location:
      status === 'CONFIRMED' && member.conference?.state === 'ready' ? description : undefined,
    organizer: member.organizer,
    attendees: [{ name: recipient.name, email: recipient.email, rsvp: false }],
  }
}

/** The caller supplies current members, or the recipient's changed members for a link update. */
export function seriesCalendarSnapshot(
  action: SnapshotAction,
  members: readonly SeriesCalendarMember[],
  recipient: CalendarRecipient,
  eventName: string,
  inviteeName: string,
  now: Date,
) {
  const cancelled = action.kind === 'cancelled'
  const included = members.filter((member) => {
    if (member.hasProviderCopy) return false
    if (cancelled)
      return (
        member.state === 'cancelled' &&
        member.affected &&
        action.previouslyDelivered.has(member.ordinal)
      )
    return (
      member.state === 'confirmed' &&
      (action.kind === 'confirmed' || member.conference?.state === 'ready')
    )
  })
  if (!included.length) return { attachment: undefined, ordinals: [] }

  // iCalendar timestamps have one-second precision.
  const latestStamp = Math.floor(now.getTime() / 1000)
  const earliestUpdateStamp =
    action.kind === 'link_update' && action.previousReportAt
      ? Math.floor(action.previousReportAt.getTime() / 1000) + 1
      : latestStamp
  const stamp = Temporal.Instant.fromEpochMilliseconds(
    Math.max(latestStamp, earliestUpdateStamp) * 1000,
  )
  const attachment = calendarSnapshotAttachment(
    included.map((member) =>
      seriesCalendarEvent(
        member,
        recipient,
        eventName,
        recipient.role === 'host' ? inviteeName : member.organizer.name,
        stamp,
        cancelled ? 'CANCELLED' : 'CONFIRMED',
      ),
    ),
  )
  return { attachment, ordinals: included.map((member) => member.ordinal) }
}

/** Render iMIP CANCEL for a recipient and a single eligible cancelled occurrence. */
export function seriesCalendarCancellation(
  member: SeriesCalendarMember,
  recipient: CalendarRecipient & { timeZone: string },
  eventName: string,
  inviteeName: string,
  now: Date,
  senderEmail?: string,
) {
  const otherName = recipient.role === 'host' ? inviteeName : member.organizer.name
  const stamp = Temporal.Instant.fromEpochMilliseconds(now.getTime())
  const event = seriesCalendarEvent(member, recipient, eventName, otherName, stamp, 'CANCELLED')
  const sentBy =
    senderEmail && senderEmail.toLowerCase() !== event.organizer.email.toLowerCase()
      ? senderEmail
      : undefined
  return seriesOccurrenceCancellationEmail(
    eventName,
    otherName,
    member,
    recipient,
    icsAttachment({ ...event, organizer: { ...event.organizer, sentBy }, method: 'CANCEL' }),
  )
}
