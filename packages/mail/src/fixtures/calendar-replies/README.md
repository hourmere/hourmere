# Synthetic calendar reply email fixtures

These `.eml` messages were written for tests using reserved example mail domains and
fabricated booking data. They model iTIP REPLY over MIME with wire-format CRLF line endings.
The negative examples deliberately vary the MIME type, identity or invitation revision.
See [RFC 5545 §3.1](https://www.rfc-editor.org/rfc/rfc5545.html#section-3.1),
[RFC 5546 §3.2.3](https://www.rfc-editor.org/rfc/rfc5546.html#section-3.2.3) and
[RFC 6047 §2.4](https://www.rfc-editor.org/rfc/rfc6047.html#section-2.4).

## Test setup

Seed a confirmed booking, its current issued REQUEST and a valid inbound route. Freeze
the receiver clock at 2026-01-13 10:20 UTC so the fixture timestamps represent past replies.

| Issued REQUEST field | Fixture value |
| --- | --- |
| UID | `014ecf79-181c-4993-b17a-64be4db45701@hourmere` |
| SEQUENCE | `2` |
| DTSTAMP | `20260113T094500Z` |
| DTSTART / DTEND | `20260114T150000Z` / `20260114T153000Z` |
| ORGANIZER and inbound route | `reply+synthetic-v2@rsvp.example` |
| Eligible attendee | `attendee@example.net` |

Supply the envelope recipient and sender verdict separately through a fake authenticated
ingress adapter. Use the issued route as the envelope recipient. For each fixture except
`synthetic-untrusted-auth-header.eml`, the fake supplies a trusted aligned pass for
the single From domain. The untrusted-header fixture has no passing trusted verdict.
The dummy route tag and message headers provide fixture data only. These files contain
no verification keys, real reply capabilities, or real client captures.

## Expected outcomes

| File | Case | Proposed outcome |
| --- | --- | --- |
| `synthetic-accepted.eml` | Top-level `text/calendar`, 7-bit | Record accepted. |
| `synthetic-declined.eml` | Base64 calendar attachment in `multipart/mixed` | Record declined. Booking stays confirmed. |
| `synthetic-tentative.eml` | Quoted-printable UTF-8, folded ATTENDEE, lower-case MIME method | Record tentative. Discard CN and COMMENT, including the sample markup. |
| `synthetic-stale-sequence.eml` | Reply to sequence 1 with a later DTSTAMP | Ignore stale revision. |
| `synthetic-unknown-attendee.eml` | Aligned From and matching ATTENDEE for a mailbox outside the issued REQUEST | Ignore unknown attendee. |
| `synthetic-wrong-organizer.eml` | Valid envelope route with a different ORGANIZER in the calendar | Ignore organizer mismatch. |
| `synthetic-from-mismatch.eml` | Aligned From domain with a different local part from the invited ATTENDEE | Ignore sender mismatch. |
| `synthetic-delegated.eml` | Another mailbox claims delegation from the invited attendee | Ignore unsupported delegation. |
| `synthetic-mismatched-method.eml` | MIME method CANCEL with calendar METHOD:REPLY | Ignore conflicting methods. |
| `synthetic-file-extension-only.eml` | `.ics` filename on an `application/octet-stream` attachment | Ignore unsupported media type. |
| `synthetic-untrusted-auth-header.eml` | Claims DMARC pass in message content | Ignore unauthenticated sender evidence. |

Use the three valid replies independently, or deliver accepted, declined and tentative
in that order. In the second case the state stays declined because tentative has an
earlier DTSTAMP. Deliver declined again to exercise idempotency. Reuse valid mail with
a wrong envelope recipient or a cancelled booking to exercise those gates without
changing its wire bytes.
