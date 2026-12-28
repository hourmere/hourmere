---
title: Compare scheduling options
description: Compare Hourmere, Calendly, Cal.com and Cal.diy by deployment, agent access and current limitations.
lastVerified: '2026-12-27'
---

Hourmere Cloud is in an [invitation-only preview](/#faq) with sign-ups closed.
Hourmere has no stable release yet. Its
[self-hosting guide](/docs/self-hosting) requires a source build; no prebuilt public image is published.
This page describes the documented implementation and its current limitations.

The verification date above applies to the linked sources on this page. Follow them for
current availability, terms and plan requirements before choosing a service.

## Deployment and ownership

| Option | Deployment | Source and operating responsibility |
| --- | --- | --- |
| Hourmere | Build from source with Docker Compose: application and PostgreSQL; workers can run separately. See [self-hosting](/docs/self-hosting). | You operate the instance, backups, email delivery and calendar credentials; see the [configuration reference](/docs/configuration) and [backup guide](/docs/self-hosting#back-up-and-restore). |
| Calendly | Vendor-hosted scheduling and MCP service. See its [service terms](https://calendly.com/legal/customer-terms-conditions) and [MCP documentation](https://developer.calendly.com/docs/mcp/calendly-mcp-server). | Its [MCP documentation](https://developer.calendly.com/docs/mcp/calendly-mcp-server) explicitly excludes self-hosting or local deployment of that server. |
| Cal.com | Managed service or commercial enterprise self-hosting, as described in its [self-hosting guide](https://cal.com/blog/self-hosted-scheduling-platforms-benefits-and-challenges). | Cal.com's [self-hosting guide](https://cal.com/blog/self-hosted-scheduling-platforms-benefits-and-challenges) directs enterprise deployments through its team. |
| Cal.diy | Community edition installed on your infrastructure; see its [README](https://github.com/calcom/cal.diy/blob/main/README.md). | [MIT-licensed](https://github.com/calcom/cal.diy/blob/main/LICENSE). Its [self-hosting documentation](https://www.cal.diy/) recommends personal, non-production use and describes the operator's responsibilities. |

Cal.com and Cal.diy are different offerings. Cal.com's
[technical transition announcement](https://cal.com/blog/cal-diy-open-source-to-closed-source)
describes the separation of the commercial product and the MIT-licensed community
edition. Its [self-hosting guide](https://cal.com/blog/self-hosted-scheduling-platforms-benefits-and-challenges)
explains commercial enterprise self-hosting. The
[Cal.diy self-hosting documentation](https://www.cal.diy/)
describes its installation model and operating warning.

For Hourmere's actual setup and maintenance requirements, read the
[self-hosting guide](/docs/self-hosting), [configuration reference](/docs/configuration)
and [security policy](https://github.com/hourmere/hourmere/security/policy).

## Access for agents

Hourmere accepts organization-bound [API keys](/docs/api-keys) for
[REST](/docs/rest) and [MCP](/docs/mcp). Once a verified user creates a `bookings` or
`full` key, a script or agent can list visible event types, find slots and manage bookings
within that user's permissions without a browser authorization flow. A `read` key cannot
change bookings.

Hourmere's [MCP OAuth guide](/docs/mcp#connect-with-oauth) also describes opt-in browser
authorization, explicit organization approval and revocation through Connected apps.
The instance needs HTTPS outside loopback development; verify the intended hosted client
separately before relying on it. See the
[MCP protocol documentation](/docs/mcp)
for the current implementation and limits.

Calendly also has both a REST API and MCP support. Its
[REST API introduction](https://developer.calendly.com/docs/getting-started/introduction)
documents personal access tokens and OAuth. API access depends on the subscription
and user role. Its
[MCP authentication documentation](https://developer.calendly.com/docs/mcp/calendly-mcp-server)
requires OAuth Authorization Code with PKCE and dynamic client registration; personal
access tokens are not accepted by that MCP server. This is a transport-specific difference,
not a claim that Calendly has no API access for scripts.

Cal.com's [transition announcement](https://cal.com/blog/cal-diy-open-source-to-closed-source)
says Cal.diy retains API v2 alongside its booking engine. Check the particular edition's
API and authentication documentation for your integration; an API in one offering does
not establish compatible MCP support in another.

## Check the features you need

Hourmere documents [personal booking and availability](/docs/self-hosting),
[booking creation, rescheduling and cancellation](/docs/rest), and
[opt-in inline and popup widgets](/docs/embedding). With operator setup and user
authorization, Hourmere can [sync busy times from selected Google calendars and write
bookings to a calendar the user owns](/docs/google-calendar).

Hourmere also has configurable [email reminders and follow-ups](/docs/reminders-and-follow-ups)
in the event-type editor, REST, MCP and CLI. Delivery requires [SMTP](/docs/configuration).
The default is one 24-hour reminder to the
invitee, saved guests and assigned hosts, with no follow-ups. Choose up to five reminders
before the start and three follow-ups after the scheduled end, each from 5 minutes to 30
elapsed days away. Each rule selects invitee, guests and/or hosts. Self-hosted operators
can allow a plain-text host note in follow-ups. [Hourmere Cloud keeps notes off](/docs/configuration).

For [unpaid event types](/docs/payments#known-limitations), Hourmere's
[one-time booking links](/docs/one-time-links) permit one committed booking, with
creation, listing and revocation in the event-type editor, REST, MCP and CLI. The URL
is shown only on creation; metadata cannot recover it. Optional expiry and editable
invitee prefill are supported. Hidden event types only leave the public profile listing;
their ordinary direct address stays reusable. One-time links are a separate capability.

With SMTP configured, you can enable [booking waitlists](/docs/booking-waitlist) for
[unpaid](/docs/payments#known-limitations) one-on-one events with a single host, including
on self-hosted installations. Eligible invitees who confirm their email can be notified
when a matching time opens. Nothing is reserved and the first successful booking wins.

Check the documented limits when evaluating it:

- Reminders are skipped unless their send time is more than one hour after booking or
  rescheduling. Settings changes affect new bookings; reschedules retain their original
  settings and recalculate the times. Follow-ups use the scheduled end regardless of
  attendance, and a calendar decline does not cancel them. Shared mail limits can prevent
  delivery; see the [known limitations](/docs/reminders-and-follow-ups#known-limitations).
- One-time URLs cannot be embedded or recovered after dismissal; revoke a lost unused
  link and create another. Prefill does not verify the recipient. Cancellation and
  rescheduling never reactivate the link. Each personal owner/team has at most 1000
  active unexpired links, with a 200-link sub-limit for ordinary team members. See the
  [one-time link limits and privacy rules](/docs/one-time-links#limits-and-cleanup).
- Microsoft Calendar and Zoom require operator setup and user authorization. Both are
  disabled in the [Cloud preview](/privacy).
- [Microsoft calendar connections](/docs/microsoft-calendar) support busy-time checks on
  selected calendars and, with write access, private booking copies that follow reschedules
  and cancellations. Testing with a real Microsoft 365 tenant is still pending.
- [Zoom account connections](/docs/zoom-connections) are separate from sign-in and calendar
  connections. Identity-only authorization does not create or read meetings. Real-account
  testing covered meeting creation, rescheduling and cancellation with a development-mode app.

Cal.com's [transition announcement](https://cal.com/blog/cal-diy-open-source-to-closed-source)
and [Cal.diy documentation](https://www.cal.diy/) distinguish the community edition from
commercial Cal.com: Cal.diy excludes teams, organizations, workflows, SAML SSO and the
Insights dashboard. This does not exclude the analytics integrations listed in the Cal.diy
documentation. Check the edition's feature list rather than assuming identical features.

For any option, try the complete workflow with your intended client and provider: discover
availability, book, retry a request, reschedule, cancel, and check the resulting calendar and
email. Confirm permissions, recovery and data-retention needs against that product's
documentation.

## Product names and independence

Calendly is a trademark of Calendly, LLC; see its
[legal definitions](https://calendly.com/legal/definitions) and
[intellectual property terms](https://calendly.com/legal/customer-terms-conditions).
Cal.com is a trademark of Cal.com, Inc.; see its
[trademark notice](https://cal.com/shop). Cal.diy is a trademark of Cal.com, Inc.; see the
[Cal.diy trademark notice](https://www.cal.diy/). Other product names identify their respective
products; any associated trademarks belong to their respective owners.

Hourmere is not affiliated with or endorsed by Calendly, Cal.com or the Cal.diy project.

Calendly and Cal.com are trademarks of their respective owners; Hourmere is not affiliated with or endorsed by them.
