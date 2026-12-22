---
title: Ask an invitee to choose another time
description: Request a new meeting time while keeping the original booking confirmed.
---

Select a future booking you host in **Bookings** to open its
[detail panel](/docs#review-bookings) (full-screen on phones), then choose
**Request reschedule**. A direct detail link still opens a full page. Add an optional note,
then send the request. The invitee receives an email with their private management link.
They can choose a new time from the usual availability picker or cancel the booking.
The same feature is available on self-hosted installations, REST, MCP and CLI.

## What happens to the original booking

The original time stays booked and blocks availability. Calendar entries, meeting links
and reminders remain in effect until the meeting is moved or cancelled. This preserves
the time both sides already agreed to while the invitee considers alternatives; no
alternative is reserved merely by opening the picker.

A request expires after 48 elapsed hours, when the original meeting starts, or at the
booking's [effective reschedule deadline](/docs/change-deadlines) (the earlier of the
reschedule and cancel deadline instants), whichever comes first. The
invitee answers through their management link, so once that deadline has passed a new
request is refused with 409 `booking_reschedule_deadline_passed`; move the booking yourself
instead. If a request expires, the original booking stays in place and the hosts receive an
email. A delayed worker may deliver that notice later. Sending another request replaces
the previous request. You can still move or cancel the booking yourself.

When the invitee picks a time, the normal rescheduling rules apply, including notice,
booking windows, buffers, booking limits, calendar conflicts and required hosts. The
usual calendar, conference and reminder updates run, and hosts receive the normal
reschedule confirmation. Collective and round-robin bookings keep their ordinary
invitee-reschedule host rules. The move releases the original time: it becomes bookable
again, its calendar entries and meeting link move to the new time, and its reminders stop.

## What the invitee sees

The buttons in the request email open the invitee's private booking page. While the
request is open, the page says that the host asked for a new time, and the buttons open
the picker or the cancellation form. Once that email's request can no longer be
answered, the page says why instead of opening them:

- the request expired;
- the host sent a newer request, which replaces it (an open newer request is still shown);
- the booking was already moved to a new time, by the invitee or a host;
- the booking was cancelled, or the meeting has started.

A confirmed future booking can still be moved or cancelled from the same page under the
ordinary rules. A page that stayed open while the request changed gets the same
explanation when its answer is refused, and then shows the booking as it is now.
If you reopen the link saved when you booked and it still shows the old time, the page
explains that the booking was moved and that the new booking has its own link.

## Notes and delivery

Notes are plain text, at most 2000 UTF-16 code units (some characters use two units).
Line breaks are allowed; tabs and unsupported controls are rejected. Line endings and
bidirectional formatting controls are normalized like follow-up notes. Self-hosted instances include
the note only in the email body, never its subject. Hourmere Cloud omits the note
from email, including replacements and retries. The private management link still works. Formatting, links and placeholders are not
generated from the note. Request emails are translated into English, Simplified Chinese,
German, French, Spanish and Brazilian Portuguese using the invitee's saved locale.

[Email budgets and retries](/docs/notifications) still apply. Saving a request does not
prove delivery; a message can be suppressed by the recipient or instance limit. No email
is sent to guests just to ask the booker for another time. Hosts receive the ordinary
pick confirmation, or the expiry notice if no replacement is chosen.

## API and agents

Send `POST /api/v1/bookings/{id}/request-reschedule` with a UUID `idempotencyKey` and optional
`note`. It returns the booking with `pendingReschedule` containing `id`, `expiresAt` and
`note`. A session write must supply the usual expected organization header. API keys need
`bookings` or `full` scope and must belong to an authorized host.

Booking responses include the optional `isGroupSeat: true` flag for group-seat bookings;
other bookings omit it. REST, MCP and CLI clients can use this flag to skip unsupported
reschedule requests for group seats. Its absence does not guarantee the action is allowed;
the other booking and authorization rules still apply.

MCP exposes `request_reschedule` with `bookingId`, `idempotencyKey` and optional `note`.
CLI exposes `request-reschedule`; use `--help` for the matching options. Keep the same key
and body when retrying a lost response. Changing the note with the same key fails;
use a fresh key for a deliberate replacement request.

Managed pick and cancellation accept `rescheduleRequestId`, the `pendingReschedule.id`
being answered. Keep it with the selected time when retrying. It prevents a stale tab from
answering a newer request and makes the same answer safe to replay. A replayed pick can
return `manageToken: null`; keep the existing emailed management link. Clients that omit
the request identity retain ordinary management semantics and should not automatically
retry a move. Responses are additive; ignore unknown fields and error codes.

Except for a replay of its saved pick, an answer to a request already resolved by a move,
or to a request that expired or was replaced, returns 409 `reschedule_request_changed`.
So does a pick after cancellation, while repeating cancellation returns the cancelled
booking and keeps the original
reason, even if the retry supplies a different reason. With the token from the
request email, `GET /api/v1/bookings/manage` reports what happened in the optional
`rescheduleRequest`: that request's `id` and its `state`, one of `pending`, `expired`,
`replaced`, `rescheduled` (moved since the email, by the invitee or a host) or
`cancelled`. Other manage tokens omit it. When a manage link still opens a booking
that was cancelled by a move, the same endpoint returns `wasRescheduled: true`.
MCP and CLI have no invitee read of a manage
token, so they see only the error code.

Webhook subscriptions can opt into `booking.reschedule_requested` and
`booking.reschedule_request_expired`. Both include a `requestId` and leave the booking's
status `confirmed`. Neither includes the note or private management link.

## Known limitations

- Imported bookings are read-only; request a change in their original system.
- Group-seat bookings do not support this action.
- Confirmed paid bookings with a bound Checkout Session keep the original duration
  and payment when moved. [Paid booking changes](/docs/payments#cancel-or-reschedule-a-paid-booking).
- The timeout is fixed at 48 hours, capped by the meeting start and the booking's
  effective reschedule deadline (including the cancel deadline); it is not configurable separately.
- Expiry keeps the original meeting. It does not cancel the meeting or free the slot.
- Only the request email's own link knows which request it answers. A page opened from
  another management link explains a refused answer from the booking as it is now.
- A request does not bypass the instance's invitee reschedule limit or unavailable hosts.
- Email delivery can be delayed or suppressed. Pending status is not a delivery receipt.
