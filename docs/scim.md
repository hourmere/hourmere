# SCIM provisioning

The release registers SCIM 2.0 Users, Groups and authenticated discovery for team
organizations. Team mappings use explicit owner consent. All installations, including
self-hosted instances, have the same feature without a license or subscription.

`SCIM_PROVISIONING_ENABLED` defaults to on. An unset or empty value follows the default,
including when an upgrade reuses an earlier `.env.example` with an empty value.
`true`, `1` and `on` enable provisioning. `false`, `0` and `off` disable it, and an invalid value
stops startup. Owners can create and rotate provisioning tokens while enabled. Owners
and admins can list and revoke them in either state.

For setup, provider evidence and the disable-and-reenable procedure, see the
[operator guide](https://hourmere.com/docs/scim). The sections below describe the
protocol subset, lifecycle and historical rollout.

## Sources and interoperability boundaries

The dated observations here are deliberately separate from Hourmere's decisions.

| Official source | What it establishes |
|---|---|
| [RFC 7643](https://www.rfc-editor.org/rfc/rfc7643), sections 3–8 | Core User, Group, enterprise extension, metadata and discovery schemas. |
| [RFC 7644](https://www.rfc-editor.org/rfc/rfc7644), sections 3.2–3.12 | HTTP resource operations, filtering, pagination, PATCH, errors and optional capabilities. |
| [Okta SCIM 2.0 reference](https://developer.okta.com/docs/api/openapi/okta-scim/guides/scim-20/) | User matching uses `userName eq`; imports paginate with integer counters and consistent ordering. AIW user updates use PUT; OIN uses PUT except documented PATCH cases. Deactivation sets `active` false rather than deleting the user. |
| [Entra provisioning implementation](https://learn.microsoft.com/en-us/entra/identity/app-provisioning/use-scim-to-provision-users-and-groups) | Examples cover Users and Groups, PATCH, matching, deletion and schema discovery. Group retrieval can exclude members. Group provisioning is optional. |
| [Entra compliance issues](https://learn.microsoft.com/en-us/entra/identity/app-provisioning/application-provisioning-config-problem-scim-compatibility) | Documents legacy PATCH forms and `aadOptscim062020`, including string booleans and member removal values; the flag does not work with on-demand provisioning according to this page. Older customappsso behavior is not recommended. |

The provider examples establish protocol shapes. Google Workspace through a third-party
connector remains a future test target. Keycloak coverage is limited to the
[local outbound harness](#local-keycloak-harness) below.
The RFC Editor pages list later updates to these RFCs; this first implementation
explicitly targets the bounded RFC 7643/7644 subset below, not every newer extension.

SCIM controls membership lifecycle. SSO controls authentication proof. An instance can
use SCIM with verified mailbox proof and invitation acceptance alone. The two features
share admission tombstones. See the [SSO design](sso.md) for linking and admission.

## Protocol surface

Use `<PUBLIC_URL>/scim/v2/{organizationId}` as the organization base URL. The bearer
token selects one immutable organization and must match that exact URL organization;
no body, query parameter, cookie or alternate URL organization can override it.
An organization has one authoritative provisioning connection. Multiple credentials
share that connection. Rotation preserves resource IDs and ownership.

All discovery and resource requests require SCIM authentication. Use
`application/scim+json`, opaque non-reusable resource IDs, absolute `meta.location`,
server-owned `meta.created` and `meta.lastModified`. Never expose auth user IDs as
SCIM identifiers or enumerate another organization's resources.

| Surface | Supported subset |
|---|---|
| `GET /ServiceProviderConfig` | The registered resource operations determine the capability flags. PATCH and list filtering are supported, with up to 100 filter results per page. Bulk, sort, changePassword and etag are unsupported. Discovery advertises bearer authentication. |
| `GET /ResourceTypes`, `GET /ResourceTypes/{id}` | User and Group resource descriptors and supported schema extensions. |
| `GET /Schemas`, `GET /Schemas/{id}` | Exact implemented User/core enterprise fields and Group fields; no unsupported writable attributes advertised. |
| `GET /Users`, `GET /Users/{id}` | Scoped list/read, including inactive managed entries; never a global email lookup. |
| `POST /Users` | Create a managed provisioning entry; 201 with representation and Location; duplicate live scoped identity gets 409; retired entries do not conflict. |
| `PUT /Users/{id}` | Full replacement of writable mapped fields, preserving server identity and local authorization controls; necessary for Okta. |
| `PATCH /Users/{id}` | Atomic ordered add/replace/remove of supported fields and compatible forms below; return 200 with current representation. |
| `DELETE /Users/{id}` | Retire the scoped entry and deactivate its membership; 204; no account or personal-data deletion. |
| `GET /Groups`, `GET /Groups/{id}`, `POST /Groups`, `PUT /Groups/{id}`, `PATCH /Groups/{id}`, `DELETE /Groups/{id}` | Scoped to explicitly mapped teams. See the Group operations and authorization rules below. |
| `/Bulk`, `/.search`, sorting, passwords | Unsupported. |

List filters support a single quoted equality expression: Users `userName eq` and
`externalId eq`; Groups `displayName eq` and `externalId eq`. Attribute/operator casing
follows SCIM rules, while identifier value comparison follows each schema's
`caseExact`. Normalize userName consistently for uniqueness; externalId remains
case-sensitive. Parse escaped quoted strings, never interpolate filters into SQL.
Reject unsupported expressions with 400 `invalidFilter`, not an unfiltered list.
Entra must be configured to match `userName`, not its optional work-email query form.

Discovery follows RFC 7644 section 4. `/Schemas` and `/ResourceTypes` answer with a
`ListResponse`, and their IDs return the single resource (a schema URI may arrive with its
colons percent-encoded). Paging, sorting and projection parameters are ignored there; a
`filter` parameter is refused with 403, any method other than GET or HEAD with 501, and an
unknown resource type or schema ID with 404. Schemas lists the User schema, its enterprise
extension and the Group schema. It lists only mapped fields, leaving out `groups`, `roles`,
`entitlements` and `password` on Users. The common attributes `id`, `externalId` and `meta`
are represented separately from the schema fields. `userName` is required on Users and
`displayName` on Groups. Both fields are always returned. Derived `manager.displayName` is
read-only. ResourceTypes lists User with its optional enterprise extension, and Group.
Discovery representations carry `meta.resourceType` and an absolute `meta.location`,
without `created`, `lastModified` or `version`.

Use `ListResponse` with integer `totalResults`, `startIndex`, `itemsPerPage` and
`Resources`. Offset pagination starts at 1, defaults to 100, caps at 100, uses stable
resource-ID ordering, and reports the actual returned count. A count of zero returns
only totals and an empty resource list; out-of-range pages are empty. Negative count
is treated as zero and startIndex below 1 as 1. Pagination is not a cross-request
snapshot: concurrent additions/removals may affect later pages. Support
`excludedAttributes=members` on Groups and bounded `attributes`/`excludedAttributes`
projection for mapped attributes; standard attributes that are not mapped are never
returned. Never let projection hide mandatory identity fields.

One shared query parser implements this subset; its refusals are 400 SCIM Errors whose detail
is fixed text that never echoes the request. A filter is at most 4,096 UTF-16 code units and
exactly one comparison, `attribute eq "value"` with single spaces: names and the operator are
ASCII case-insensitive, a core attribute or `externalId` may carry the core schema URN, and
the value is a JSON string decoded exactly as RFC 7159 specifies, except that a lone
surrogate or U+0000 is refused because no stored identifier can hold it. Every other filter
(a longer one, `and`, `or`, `not`, grouping, value paths, `pr`, another operator, an
unquoted value, an unlisted attribute or a second `filter`) gets `invalidFilter`. An attribute list names at most 64
attributes in at most 4,096 UTF-16 code units, in standard attribute notation: extension
attributes must be fully qualified, the extension URN alone names its whole object, and the
common attributes `id`, `externalId` and `meta` may carry the core schema URN, because
RFC 7643 section 3.1 makes them part of every base resource schema. Projection always keeps
`schemas`, `id` and `userName`, omits a complex or multi-valued attribute left empty, and
names in `schemas` only the core schema and the extensions whose objects remain; only
top-level core attributes may be returned always, and a schema attribute returned other than
always or by default is refused when the schema loads. An attribute that RFC 7643 defines
for the resource but Hourmere does not map, such as `groups`, `phoneNumbers` or `addresses`,
is never returned: excluding it changes nothing and requesting it adds nothing. An unknown
name, a longer list, both lists at once or a repeated list gets `invalidValue`, the keyword
RFC 7644 assigns to GET. So does a `startIndex` or `count` that is not a decimal integer of
at most 32 characters, is repeated, or is a startIndex above 2^53 − 1. Parameter names are
case-sensitive: a known name in another case, such as `Filter`, is refused (with
`invalidFilter` for the filter) rather than ignored, so a filtered request never becomes an
unfiltered list.

User reads see only the live entries of the connection the token is bound to, in its own
organization, ordered by resource ID. Inactive entries are listed and read with
`active: false`. Retired entries, accounts, memberships and other organizations' entries are
never read, so an unknown, retired, account, membership or other-organization ID gets the
same 404 SCIM Error, and a filter naming any of them gets the same empty list as a name that
exists nowhere. A `userName` filter compares the trimmed, lower-cased name, as live
uniqueness does; `externalId` compares exactly. Resource IDs are case-exact, so only the
canonical lower-case form names an entry. Representations hold exactly the advertised
fields: `emails` carries the one work address as the primary `work` value, and `manager`
names only a live entry, with `displayName` derived from it; a retired manager is omitted.
The list counts and reads its page in one snapshot.

User creation records one live entry in the connection the token is bound to and answers 201
with the read representation and its location. Within the organization update lock that team
management takes, it rechecks that the token is unrevoked, then inserts the entry: a live
entry of the connection with the same trimmed, lower-cased `userName` or the same
`externalId` gets 409 `uniqueness`, while retired entries and other connections never
conflict. Read-only and server-owned attributes (`id`, `meta`, `groups`,
`manager.displayName`) are ignored, as are the RFC 7643 attributes Hourmere does not map,
`password` included, which is never stored or recorded; an unknown attribute or extension
gets 400 `invalidValue`, a nonempty `roles` or `entitlements` gets 403 `mutability`, and a
`manager` must name a live entry of the same connection. `active` defaults to true. An
inactive create stores the directory entry and its `scim_user.created` audit event without
starting a claim or sending an invitation. The work address is chosen from `emails` in this order:
the primary `work` email, the first `work` email, a primary email without `type`, then the
only email when it has no `type` (an empty `type` counts as none); a nonempty `emails` that
none of these selects, or that marks more than one address primary, gets 400 `invalidValue`
rather than losing the address.
When an active User has a work address, the same transaction records a pending claim and issues
its invitation through the existing invitation service, with the same address rules,
member role, pending cap and delivery queue as an invitation sent from the app. For
invitation authorization, the earliest current owner of the organization whose email
address is verified is the inviter (with no such owner the create gets 403, whatever the
address). A pending invitation of that owner to the same address is reused rather than sent
again. An invitation email issued by SCIM is queued only after commit and names the identity
provider acting on behalf of the team. The mail language follows the recorded owner's
language preference, with the ordinary invitation fallback to English.
Existing same-email accounts get the same claim flow: an address that already belongs to a
member of the organization,
that another administrator's, a legacy, a duplicated or a departed inviter's pending
invitation holds, or whose pending invitation another entry's claim already holds, gets the
same entry and a pending claim without an invitation, nothing is sent, and the answer is
the same 201 as any other create. Linking proceeds through the applicable proof described
below. Only a duplicate live identity of the connection gets 409. Exhausted admission limits get 429 with
`Retry-After`. Sign-up
policy is decided from the instance settings alone: a restricted instance (`SIGNUP` set to
`closed` or `first-user`) refuses a work address whose domain is not in
`SIGNUP_ALLOWED_DOMAINS` with 403, whether or not an account exists. No account, membership
or session is created, no address is marked verified and nothing is linked: admission waits
for the claim. The entry, its claim, the invitation and the `scim_user.created` and
`membership.invited` events commit or roll back together. The User creation event names the
provisioning token, and the invitation event names the SCIM connection. When the address's
pending invitation expires while the create waits for its delivery row, the mail budget or
another administrator's invitation, admission runs once more from its savepoint to retire
the expired invitation and issue a new one.

Claim completion rides on the existing acceptance of the invitation the create bound to the
claim (`/organization/accept-invitation`); it adds no operation. The person proves the mailbox
and their own current account exactly as acceptance requires: a signed-in account whose
verified address is the invitation's, rechecked after the acceptance's locks. An existing
same-email personal account accepts the same way, in its own session, and nothing else links
it; the create's answer and the invitation are the same whether or not that account exists.
After the organization and invitation locks, acceptance locks the claim and then its entry.
A live inactive entry pauses acceptance of its SCIM-issued invitation. Reactivation leaves
the original invitation usable until its normal expiration.
A retired entry or invalidated claim cannot admit the person through an invitation still
authorized by SCIM. Acceptance uses the same 403 `TEAM_MANAGEMENT_ACCESS_DENIED` refusal.
An invitation independently issued or renewed by an administrator can still admit the
person under ordinary invitation rules, with the entry left unlinked.
A SCIM-issued invitation never clears an admission blocker: while a live local or SCIM
suspension or removal names the accepting account or the proven mailbox, admission is refused
with the acceptance's uniform 403 `TEAM_MANAGEMENT_ACCESS_DENIED` and nothing is written.
Otherwise the native acceptance adds the ordinary member membership and, in the same
transaction, the entry is linked to the account and that membership, the claim is marked
completed and `scim_user.claimed` is recorded; all of it commits or rolls back together. No
address is marked verified, and neither the account's profile, address or sign-in methods nor
the entry's provisioned profile or timestamps change. A second or concurrent acceptance of the
invitation is refused as before, so a claim completes once. An expired invitation admits
nobody and completes nothing. A claim expires after 48 hours, as its invitation does, judged
at the same instant as the invitation's expiry, and an administrator's resend can extend or
replace that invitation: an expired claim is then never completed, while its still-valid
invitation admits the person as an ordinary acceptance, the administrator's resend being the
consent, and the entry stays unlinked. An account that
another live entry of the connection already links is admitted the same way, without a second
link. Claims without an invitation expire after 48 hours without renewal in current
production. The explicit retirement re-admission procedure below can complete eligible
returning-member claims. The [S6b design](#claim-completion-through-sso-linking) covers
completion and renewal of other claims without an invitation.

User profile replacement requires `userName` and replaces the mapped profile, including
`userName`, `externalId` and the work address, on a live User in the token's connection.
Omitted or null optional profile attributes and an empty `emails` array clear those fields.
The response is 200 with the current representation. The server preserves the resource
ID, scope, creation time and account and membership links. It ignores supplied read-only
attributes, including `id`, `meta`, `groups` and `manager.displayName`, and refuses
nonempty roles or entitlements. Omitted or null `active` preserves its current value. A
boolean sets the desired lifecycle state in the same transaction as the profile. Profile
fields belong to the directory entry. The linked account, email and role are managed through
ordinary team administration.

A different normalized work address, or clearing the address, invalidates any unfinished
claim atomically with the profile change. An invitation still authorized by SCIM is refused.
An invitation independently issued or renewed by an administrator remains usable under its
usual rules and cannot complete the invalidated claim.
Replacement issues no invitation, creates no claim, and preserves any completed claim and
its link. The organization lock serializes replacement with invitation acceptance. If
acceptance completes the claim first, replacement keeps that link and stores the new work
address as profile data only.

No ETags or `meta.version` in the first release; advertise `etag.supported=false`.
PUT rejects `If-Match`, `If-None-Match` and `If-Unmodified-Since` with 412. Serialize
writes under the resource lock; ordinary concurrent writes otherwise use commit order.
Repeating an identical profile replacement preserves `meta.lastModified` and writes no
additional audit event.
IdP retries must not duplicate memberships, notifications or revocation operations.

SCIM failures use `schemas: ["urn:ietf:params:scim:api:messages:2.0:Error"]`, a **string**
`status`, optional `scimType` and redacted `detail`. Use 400 `invalidSyntax`,
`invalidValue`, `invalidPath`, `noTarget` or `mutability` as appropriate; 409
`uniqueness` for duplicate identifiers; 401 for invalid credentials; 403 for forbidden
changes; 404 for unknown scoped IDs; 429 with Retry-After for throttling. Do not reuse
Hourmere's `/api/v1` error envelope on this surface. Errors must not echo bearer values,
raw requests, SQL, mailbox existence outside the connection or sensitive attribute values.

### PATCH compatibility

User PATCH applies one to 100 operations in order to the locked connection-local profile
and commits the result through the same replacement transaction as PUT. The request body
limit is 64 KiB and each path can contain up to 512 characters. PATCH uses the same
conditional-write refusal, claim invalidation and response projection as PUT. If a successful
PATCH leaves the mapped profile unchanged, it preserves `meta.lastModified` and adds no audit
event.

The User allowlist covers the mapped profile, including `externalId`, complex `name` and
enterprise `manager` updates, whole `emails` arrays and the work-email value filter below.
Complex add and replace preserve unspecified subattributes. For an add to `emails`, the
existing primary work address remains selected unless the new values designate a different
primary work address. A filtered replace or remove without a work
address returns `noTarget`. A filtered add can supply the missing address. Read-only
attributes and removal of required `userName` return 400 `mutability`.

PATCH accepts a boolean or the documented string boolean for `active`. The last assignment
sets the committed state. Any `active:false` operation on a current owner or admin returns
403 `mutability`, including when a later operation would restore the original value.
Removing `active` or assigning null also returns 403 `mutability`.

Implement RFC ordered, atomic `Operations` with add, replace and remove. Validate the
whole document before committing and roll back all operations on any failure. Support
pathless object updates, scalar paths, `name.givenName`, `name.familyName`,
`emails[type eq "work"].value`, colon-qualified enterprise paths, and Group
`members[value eq "<id>"]`. Members must resolve to Users in the same connection.
Read-only `id`, metadata, memberships-derived User `groups`, and authorization roles
cannot be made writable through PUT, dotted paths or pathless values.

Compatibility tests must cover the specific forms documented by Entra:

- Case-insensitive operation names such as `Replace`, `Add` and `Remove`.
- For the `active` field only, normalize the documented string boolean form
  `"False"` (and its true counterpart) to a boolean; never JavaScript truthiness.
- A pathless replacement object can contain dotted and colon-qualified attribute
  names; apply the same allowlist as explicit paths.
- `Remove` with path `members` and an array of `{value: id}` removes only those IDs;
  it must never accidentally clear the whole group. Also accept the standard filtered
  removal path without a value.

These are narrow compatibility decisions, not permission to accept arbitrary malformed
JSON or old dotted extension URIs. Record normalized operation type without attribute
values. Keep fixtures for both Entra flag modes and on-demand-shaped requests; do not
assume the tenant flag eliminates legacy requests. Okta fixtures cover pathless active
replacement, profile PUT, group member adds/removes and repeated identical requests.

## Identity, membership and trust

A `scim_users` row belongs to `(organization, connection)` with its own ID,
externalId, normalized userName, lifecycle status and nullable linked account/membership.
The mapping is not keyed solely by email. Persist uniqueness among nondeleted entries within the connection and
never recycle retired IDs. A provisioned entry can exist before the person claims an
account; SCIM `active` describes desired lifecycle state, not proof of login eligibility.

| SCIM field | Hourmere mapping decision |
|---|---|
| `id`, `externalId`, `userName` | Opaque server identity, IdP correlation ID and connection-local login name respectively; none changes an existing account identity. |
| `name.givenName`, `name.familyName`, `name.formatted`, `displayName`, `nickName` | Store in the organization-local provisioned profile; do not overwrite a shared personal profile. |
| `emails` | One primary work address used for the invitation/claim workflow; preserve mapped typed values locally. A claimed mailbox change requires new verification and does not relink an account. |
| `active` | Desired organization-membership state; false denies access immediately once linked. |
| `locale`, `timezone`, `title`, `userType` | Optional organization-local profile metadata, validated and bounded; no scheduling availability or global preference changes. |
| Enterprise `employeeNumber`, `costCenter`, `organization`, `division`, `department` | Optional local profile metadata, not authority or tenant selectors. |
| Enterprise `manager.value` | Optional same-connection SCIM User reference; no permission inheritance; unresolved references fail validation. `manager.displayName` is derived, not trusted. |
| `groups` | Unmapped on Users. The managed roster is exposed through Group `members`. |
| `roles`, `entitlements`, `password`, unsupported extension fields | No privilege mapping or password provisioning. Empty roles from provider fixtures may be ignored; nonempty role/entitlement writes are rejected, not silently escalated. |

Default admission is **invitation/claim**, not direct creation of a login-capable auth
account. POST creates the provisioning entry and a bounded, deduplicated invitation
intent, using the existing mail queue and admission policy. It does not set
`emailVerified=true`, create a sign-in session, or bypass restricted signup. An
invitation-bound claim completes through acceptance of the exact invitation with
Hourmere mailbox proof. An eligible invitation-free enrollment claim can complete
through explicit OIDC attachment by an existing member. Ordinary SSO self-linking
leaves pending claims and directory attachments unchanged. See
[Claim completion through SSO linking](#claim-completion-through-sso-linking).

Existing same-email personal accounts receive the same claim flow and require their own
current account proof. No email-only link, password reset, personal-profile overwrite
or new social-account link is allowed. Responses do not disclose whether a personal
account exists.

Direct membership requires an account already explicitly bound to the connection.
`active=true` still checks current admission and suspension state. Replaying provisioning
does not resend invitations indefinitely. SCIM is never a signup-domain authority.

### Deactivation, deletion and manual control

For `active:false`, lock the organization then membership/resource in the established
order. For a linked account, record a persistent SCIM suspension, remove effective team
access and revoke that organization's session authorization, API keys and MCP OAuth
grants/bindings in the same transaction. An unlinked entry pauses acceptance of the
invitation bound to its claim while inactive. Persist revocation work before success if
an existing integration needs an outbox. Every REST/MCP/native auth path must check
current membership and suspension before granting access to a token or cached proof.

Authorization uses the live SCIM suspension for the account and team. Existing team API
keys, SSO delegation and MCP OAuth tokens lose authorization for that team. REST and
MCP check the blocker when resolving the caller. A credential resolved before suspension
can finish a read. Team writes in SCIM-managed organizations take the team lock and
check suspension on the committing connection. SSO JIT admission checks live blockers
for the proven mailbox under the team lock. Authorization and credential revocation are
separate steps in the implementation plan below.

The shared suspension write locks the organization row `FOR UPDATE` first, before
locking or deleting sessions, browser proofs, API keys or OAuth grants. A concurrent
team write takes its organization lock before checking live authority on the writing
connection. If the write holds the lock first, it can commit before suspension. A write
that waits for suspension to commit must recheck and refuse the suspended member.

The suspension transaction records the blocker, deletes the account's sessions whose
active organization is that team and removes that team's browser proofs on surviving sessions.
Personal and other-team sessions stay usable, and team selection refuses the suspended
team. Rolling refresh only updates an existing session, so it cannot recreate a deleted
one. Team selection and proof issuance check the blocker under the same team lock.
The transaction also deletes the member's API keys assigned to the team and their team's
MCP OAuth grants, including the matching provider consents, token rows and delegation
bindings. Keys and grants in personal space and other teams, and those of other team
members, are retained. A session-bound OAuth access token still depends on its issuing
session. Clearing the blocker during later reactivation cannot restore deleted keys or
grants. The member must create a new key or authorize a new OAuth grant. Reactivation clears
only the SCIM suspension recorded for the linked User, and requires the linked account
to have a current membership and the account and verified mailbox to have no local blocker. Otherwise
it returns 403 `mutability`. An unchanged `active:true` echo updates only the directory profile
and preserves any local removal or suspension. On an unlinked User, `active:true` changes only
the directory entry. It does not make a new invitation or claim.

Deactivation preserves global social sign-in accounts, calendar connections, personal
bookings, historical bookings and attribution. It suspends eligibility for new team work.
Authorized admins manage any outstanding bookings through the existing departure rules.

DELETE performs the same team-scoped revocation, keeps the membership blocked, and
permanently tombstones the SCIM resource. Success returns 204 with an empty body.
Every subsequent operation on that ID, including repeated DELETE, returns 404
(RFC 7644 §3.6). DELETE on a live ID with `If-Match` returns 412 before the protected-role
check, matching PUT and PATCH. Retirement invalidates unfinished claims and cancels pending invitations
issued by SCIM for those claims. An invitation independently issued or renewed by a team
administrator remains available for ordinary acceptance. Retirement, credential revocation
and related audit events commit together. Account, membership, booking and authorship history
is retained.
Retired tombstones never participate in userName or externalId uniqueness conflicts.
A later POST with the same identifiers gets a fresh resource ID and requires explicit
re-admission. It starts unlinked and leaves existing blockers and revoked credentials
in place. For a retained ordinary member, an active POST that reuses the retired entry's
normalized `userName` or `externalId` creates a pending claim without an invitation.
The directory operator provides the new resource ID to the returning person, who signs in to
the same Hourmere account with the verified work address on the claim and confirms it with
`POST /api/auth/organization/complete-scim-readmission` using a browser session and JSON
fields `organizationId` and `scimUserId` (the new ID). Confirmation returns 204.

Under the organization lock, confirmation checks the current account, session, member
role and unexpired claim for the active, unlinked User. It clears only the original
account's SCIM suspension for the retired User of that connection, links the fresh
entry to the retained membership and records `scim_user.claimed` in the same transaction.
A live SCIM suspension, a local suspension or removal of the account or verified mailbox,
or a claim from a different account refuses confirmation. Ordinary invitations and SSO JIT
continue to check the same blockers. The person can select the team after confirmation
subject to its usual SSO requirements. Revoked credentials stay revoked.
Database retention and purge follow the eventual audited retention policy.
Retirement and confirmation are available while SCIM provisioning is enabled.

SCIM never grants owner or admin, and never deactivates, deletes or demotes a member
who currently has either role, even if other owners remain. This applies to User and
Group operations, including indirect removal of effective access through group changes.
New membership is member; optional group-to-role mapping is a separate future design.
Serialize the role check with native role/departure writes under the organization lock.
Reject each forbidden change atomically with HTTP 403 and a SCIM Error containing
`status: "403"`, `scimType: "mutability"` and safe detail explaining that privileged
membership must be changed through ordinary administration first. The same 403 error
applies to attempts to grant either role through any mapped field or PATCH form. A write of
an empty or unassigned role list on a linked owner or admin is also refused.
Ordinary administration retains its last-owner protection. Provisioning tokens are not
recovery credentials.

The IdP owns mapped profile attributes and managed group membership; manual writes to
those fields return a managed-resource conflict. Unmanaged memberships remain manual.
Local security suspension/removal wins over IdP reactivation; IdP suspension wins over
manual reactivation. Both controls must explicitly clear their own blocker before access
returns. Existing management interfaces must display the managed state and refuse bypasses
on the server, including native Better Auth routes. SSO JIT cannot recreate a suspended
SCIM membership; SSO enforcement still requires a valid team proof after provisioning.

When SCIM resources are enabled, the display name cannot be changed through a manual profile
write while acting in the team where the account has a live SCIM-managed membership. The check
uses the account link and does not infer management from the provisioned email address. Personal settings
and edits in other teams continue to affect only the global account profile. Existing
team administration can change local roles and remove a managed member subject to its
ordinary owner and administrator rules. Removal and departure record a local decision for
the account and its mailbox even when OIDC is off. Invitation issuance, renewal and
cancellation retain their ordinary rules. Accepting an invitation or adding a member
checks live admission blockers under the organization lock. A newer ordinary invitation
can clear local removal. SCIM suspension and local suspension each require clearance by
the authority that recorded them. SSO JIT uses the same blockers for the proven mailbox.

With SCIM provisioning enabled, **Settings → Team members** labels directory-managed
memberships and shows any active directory suspension, local suspension or local removal.
Owners and admins can see these labels for the requested team rows. Other members can see
them on their own row. A directory-suspended member cannot be promoted to admin until the
directory restores the membership. The display-name form directs a member to their identity
provider if a name change in the acting team returns a managed-resource conflict. When the
member readiness check is unavailable, the page continues to show neutral check feedback.

The storage foundation retains local and SCIM blockers, including cleared history,
after account deletion. `scim_membership_blocks.user_id` becomes null through its FK;
the account-deletion trigger first captures the account's normalized mailbox in
`identity_email`, on that account's rows only. This is the team-local admission tombstone
shared with the SSO design, not an additional SSO-only tombstone store. It identifies a
removal decision, never an account link or authentication proof. Captured mailbox identity
is immutable and cannot be redirected or attached to another account; explicit reinstatement
clears the appropriate blocker rather than deleting or rewriting its identity. The database
also freezes the captured decision itself: its authority, kind, resource reference and
creation time cannot change, `cleared_at` moves from null to a timestamp exactly once, the
row cannot be deleted while its organization exists (whole-organization deletion still
cascades), and the account reference may only become null once that account no longer
exists. One live tombstone exists per organization, normalized mailbox, authority and
kind, mirroring the per-account rule for live blockers.

The shared SSO/SCIM admission checks look up live blockers by both current
account ID and proven normalized mailbox under the organization lock. A newly registered
account with the same proven mailbox must therefore still encounter the retained local
removal decision. It cannot gain access merely by claiming a fresh SCIM resource or
receiving `active:true`. A new current invitation can explicitly clear local removal as
specified by SSO; SCIM suspension still needs its own authority's reactivation. Mailbox
matching happens only after independent proof and cannot auto-link accounts. The retained
mailbox is organization-local personal data, limited to 320 characters, not exposed through
SCIM resources or logged; whole-organization deletion removes it, and any later purge
requires the audited retention policy.

Retired resource rows are immutable, including their profile and timestamps. Native
account/member deletion may only clear their nullable links; it cannot relink a retired
resource. Stored userName and claim mailbox values are bounded before trimming as well
as checked for nonblank normalized values. Referencing-column indexes cover cleanup and
FK checks over live rows and history.

Migration 0073 takes transaction-scoped table locks before it reads anything, in the
[documented lock order](data-model.md#team-membership-and-host-lock-order): first
`auth."user"` and then `auth.organization` in `SHARE ROW EXCLUSIVE` mode (reads and
`FOR UPDATE`/`FOR SHARE` row locks continue; inserts, updates and deletes wait), then
`auth.member` and `auth.invitation` in `ACCESS EXCLUSIVE` mode, then
`scim_provisioning_tokens` in `ACCESS EXCLUSIVE` mode. Each lock is taken directly in the
mode the migration's DDL needs, never upgraded, and held to commit. The connection
backfill runs before the organization foreign key is added, so the migration takes no
organization row locks; a team-administration transaction that holds its organization
row `FOR UPDATE` only delays the migration through the member lock it takes next, and
then completes. A concurrent token therefore belongs either to the backfill snapshot or
to the installed trigger, closing the new-organization token creation window.

This lock set serializes the following writers, each of which commits before the
migration or starts after it: token administration (a writer that already counted
tokens, one holding the user, organization and member locks, one caught between its
organization and member locks, and the first token of an organization), team creation,
sign-up, personal-organization creation and invitation creation. It does not serialize
every team write. Two mechanisms still form a deadlock with the migration. A writer that
locks member rows and then writes the organization row: the team-settings update
(`/organization/update` locks the user, organization and member rows, then updates the
organization row while the migration holds the organization table lock and waits for the
member lock). And a writer that reads an invitation row before its member access, while
the migration holds the member lock and waits for the invitation lock: invitation
acceptance (a plain invitation read, then the organization and invitation row locks and
member reads) and invitation cancellation from the team page
(`/organization/cancel-invitation` from a session reads the invitation to find its
organization, then takes the user, organization and member locks; the REST route takes
those locks first and serializes). PostgreSQL resolves such a cycle after
`deadlock_timeout` by aborting one side with `40P01`: either that request fails, or the
migration rolls back whole, is not recorded, and is reapplied on the next start.

Migration 0073 is therefore meant to run with the application stopped, which the
documented Compose upgrade does (`docker compose stop app`, or `app worker`, before the
new version starts with `AUTO_MIGRATE=true`). The migration also bounds every lock wait
with `SET LOCAL lock_timeout = '5s'`: while it waits for the member, invitation or token
lock it already holds the account and organization table locks, so sign-up, email
verification and team writes would otherwise stall behind it for as long as the blocking
transaction lives. After the timeout the migration fails with `55P03`, records nothing,
and the process start fails; the restarted process retries it. The regression tests drive
the serialized writer shapes against the migration and against each weakened lock order,
and hold a conflicting lock on each table the migration locks (derived from the migration
source) against the bounded wait and its retry.

### Claim completion through SSO linking

S6b covers new-enrollment claims created without an invitation and their interaction
with ordinary invitation acceptance. Implicit SCIM claim completion through ordinary
OIDC self-link must be hard-off in production before any deployment.
[Disable implicit SCIM claims during OIDC self-link](https://github.com/hourmere/hourmere/pull/582)
has merged. The production composition supplies only the invitation handler to the
legacy claim interface. S6b leaves the implicit hook unwired and adds a separate,
explicit directory claim intent to the existing SSO linking ceremony. Existing SCIM attachments,
invitation-based completion and
[retained-member re-admission](#deactivation-deletion-and-manual-control) keep their
existing authority. SSO unlinking or provider retirement does not undo a completed SCIM
attachment.

**Connection binding.** A current owner explicitly selects one enabled SSO provider for
the team's SCIM connection. Store the exact same-organization connection and provider
IDs and advance the binding revision on each change, including clearing and restoring
the same provider. Existing connections start unbound. Matching domain, email,
`userName` or `externalId`, or having only one provider, confers no authority. Token
rotation preserves the connection. Provider disablement, retirement or a failed or
expired domain verification makes the binding unusable. Provider replacement needs
a new owner decision. Recheck the selected provider and its verified domain with a
positive latest recheck using the [SSO linking rules](sso.md#identity-linking-and-admission).

**Own-account proof and consent.** The person signs in through an independent existing
Hourmere method, opens the team's account settings and explicitly chooses to attach their
membership to directory management while linking their sign-in. The `linkSsoAccount`
request carries `claimIntent: "scim_enrollment"` and may carry `scimUserId`.
A request omitting both fields is ordinary self-link. A User ID without claim intent is
refused. The claim intent requires a browser session in the expected active team, exact
Origin, no `Authorization` header, a current membership whose role is exactly `member`,
and fresh independent Hourmere mailbox proof bound to this operation.
Owner, admin and legacy compound roles are ineligible.
Explain before confirmation that the directory can suspend or retire the team
membership. A new validated IdP result from this ceremony can reuse
an existing live link only for the same provider, issuer or entity ID, subject, account and proven
mailbox. A different proven mailbox follows the existing SSO mailbox-change rules
before starting a new claim ceremony.

The OIDC callback and the SAML ACS stage the verified identity for their respective
same-origin completion POSTs. A signed SAML assertion must bind the exact provider,
entity ID, request and immutable subject. The ACS consumes the assertion and stages the
claim for confirmation in the original browser. An attempt is valid only through the
protocol and provider with which it started. The asserted address, independently
proven address, verified address on the signed-in account and claim mailbox must all
normalize to the same value. OIDC `email_verified` and a SAML email attribute cannot
supply independent mailbox proof. The stored session sign-in source must positively
identify an independent method. OIDC and SAML sessions both remain ineligible after
unlink, SCIM suspension or domain deletion removes their browser proofs. An older session
with an unknown sign-in source also needs a fresh independent sign-in. The ceremony
binds the original browser, account, session, membership, exact claim and User IDs,
organization, connection, User admission revision, binding revision, provider revision, `trustGeneration`,
verified domain claim and generation, and the ID and generation of any existing link
to be reused. Recheck those bindings when staging and confirming, including concurrent
unlink or link retirement. Use the validated issuer/entity ID and immutable subject from
the [SSO identity contract](sso.md#identity-linking-and-admission). An existing binding of
that subject to another account, or a conflicting subject on the same account, follows
existing SSO conflict and recovery rules. A same-email personal account must prove its
own session. An unlinked SSO sign-in keeps its generic outcome before mailbox proof.
For an eligible signed-in actor, use their verified account mailbox to snapshot the
candidate at initiation, then require proof of that mailbox before using the match.
The member can omit `scimUserId` when the proven mailbox identifies exactly one eligible
claim in the bound connection. Require the ID only to disambiguate the intended entry.
A supplied ID must match an otherwise eligible entry and cannot override the mailbox,
binding or competing-claim checks. A missing or ambiguous candidate at initiation requires a new
ceremony even if the eligible set changes during proof. Give the same mailbox challenge
whether the claim is eligible, missing, expired, ambiguous or for another mailbox.
Look up no other account. After proof, use the existing generic SSO completion refusal
for an ineligible claim, without identifying an account, invitation or competing claim.
The new flow adds no disclosure to SCIM responses. The claim branch creates no account,
session, browser proof or membership.
Ordinary invitation acceptance or separately configured SSO JIT can establish
membership through their existing rules before the person starts the claim ceremony.
In invitation-only mode a claim itself grants no admission.

#### Occupied work addresses

An otherwise valid active `POST /Users` that creates a distinct live identity still
returns `201`, the User representation and `Location`. When a current local condition
below occupies the address, POST records an invitation-free pending claim on the new
User and one token-attributed `scim_user.created` event. It leaves existing invitations
and claims as they are and queues no mail. If only expired, retired or out-of-scope
claims exist, apply the usual create and invitation rules, including an existing
invitation's own validity and binding. `GET /Users/{id}` and list reads keep the
same scoped projection.
`active` is the directory's desired state. Claim state, local roles, membership and
invitation IDs, conflict reasons and account existence are private. A live duplicate
`userName` or `externalId` still returns `409 uniqueness` without writes. Other normal
SCIM validation, eligibility and throttling errors still apply. This contract assumes
no particular IdP retry or reconciliation behavior.

The admin states below appear in team provisioning settings, for current owners and
admins of the expected team in a browser session. Show the scoped SCIM User ID, claim
state, expiry and a next step. Use the existing Team members and Invitations views for
local records the viewer is entitled to see. Derive state from current rows, including
the database clock, and show loading, forbidden and read failures distinctly from an
empty list. The audit column describes events beyond the common create event. Reads,
passive expiry and refused actions produce no SCIM lifecycle event.

| Address held by | Outcome and who acts | Directory response or status | Admin UI | Audit and refusals |
|---|---|---|---|---|
| **a. Current member** | The person proves their own current account and mailbox and explicitly attaches through the bound SSO provider. Preserve the same `member` role and membership ID. If they already belong to the team through ordinary admission, no invitation is needed. | Common `201` and scoped `200` reads. Completion leaves the wire representation and `meta.lastModified` as provisioned. | **Awaiting member confirmation**, or **Role ineligible** for an owner, admin or compound role. Existing management and suspension labels remain available. | Successful attachment writes `scim_user.claimed` and, for a new SSO link, `sso_link.linked`. Refuse a protected role, a live admission blocker or an account already linked to another live User of the connection. No automatic attach, role change or account merge. |
| **b. Pending invitation from another admin** | The recipient accepts that exact, independently authorized invitation under the ordinary rules, then starts explicit SSO linking as a current ordinary member. A current owner/admin uses the existing invitation UI if the invitation needs attention. | Common `201` and scoped `200` reads. Accepting the independent invitation leaves this SCIM User pending. | **Awaiting invitation acceptance**, with a link to Invitations. Keep the existing inviter, delivery status and ordinary actions there. | Ordinary `membership.accepted`, followed separately by the attachment events in (a) if completed. Refuse to reissue, rebind or implicitly choose the invitation for this claim. Accepting an independent invitation by itself writes no `scim_user.claimed` for the new User. |
| **c. Duplicate invitations or two creates after retirement** | An authorized manager resolves duplicate current invitation rows with ordinary cancellation and, if needed, a fresh `member` invitation. A recipient may accept an independently valid invitation by its exact ID. An eligible invitation already bound to a claim can complete only that claim. After retirement, a fresh create can issue an invitation only through the ordinary creation rules. A second distinct live User for the mailbox gets an invitation-free claim while the first live claim competes. A retry with the first live identity fails uniqueness. | Distinct Users get `201` and their own IDs. Repeating live identifiers gets `409 uniqueness`. The retired ID remains `404`. Directory operators correct or retire the erroneous User using existing writes. | **Resolve duplicate invitations** or **Competing directory entries**, as applicable. Show the related live IDs from this connection only. Keep expiry and retirement distinct. | Existing cancellation, issuance and acceptance events apply only to real ordinary writes. Exact bound acceptance can emit one `scim_user.claimed` for its original User. No duplicate mail, shared invite binding, second membership or special precedence from a retired ID. Preserve the exact retained-member re-admission exception. |
| **d. Outdated role or departed inviter** | A current owner/admin cancels the old pending row and sends a fresh `member` invitation in their own name if the person still needs admission. The person then accepts normally and uses explicit SSO linking. An inviter's demotion alone leaves a valid invitation usable while they remain a member. | Common `201` and scoped `200` reads. Replacement or acceptance of an independent invitation does not change the resource projection. | **Replace invitation** for a role other than `member`. Reuse **No longer valid** (`invalidReason: "inviter_left"`) in Invitations for a departed inviter, with cancellation and fresh invite guidance. | Ordinary cancellation, fresh issuance and acceptance retain their existing audits. Native acceptance of a non-`member` role refuses with `403 TEAM_MANAGEMENT_ACCESS_DENIED`. For a departed inviter, native lookup and acceptance return `400 INVITER_IS_NO_LONGER_A_MEMBER_OF_THE_ORGANIZATION`, and resend or expired-row replacement returns `409` with that code. S6b inherits no authority from the old row. |
| **e. Mailbox held by another pending claim** | A distinct User gets its own invitation-free claim. A claim on a different live User competes if unfinished, uninvalidated and unexpired, including while that User is inactive or has an invitation. The directory operator corrects the mistaken address or retires the mistaken User, or the person waits for the competing claim to expire and starts a new ceremony. | Common `201` and scoped `200` reads. `PATCH` or `PUT` correcting an address returns `200` and can invalidate the old claim. `DELETE` returns `204` and subsequent reads of that ID return `404`. | **Competing directory entries** while the conflict is live. A stale claim displays its own **Expired**, **Invalidated** or **Retired** status, as applicable. | Directory correction and retirement retain the existing events. Refuse explicit SSO attachment and renewal while any competitor is live. The supplied ID never breaks a tie. An expired, invalidated, completed or retired claim does not reserve the mailbox. A live account link still prevents a second attachment even after its claim has finished. |

The organization lock serializes creation, exact-invitation binding and competing-claim
checks. Case (e) checks the normalized work address in the current organization and
connection even when no pending invitation exists. One organization has one authoritative
connection. Rotated or overlapping credentials share it. A claim on another organization's
connection is outside scope and has no effect on local creation, renewal or completion.
An inconsistent organization/connection reference fails closed. An address or ID supplied
to an SSO attempt cannot select a different connection or break a local conflict.
An expired claim releases the mailbox conflict, while its exact invitation ID remains
unavailable to other claims. Cancellation and replacement never transfer that binding.
Waiting helps only while the intended claim remains current. Otherwise the owner
renews it after the conflict clears and the member starts a new ceremony.
If ordinary issuance races SCIM creation, the transaction that enters second observes
the committed invitation. An ordinary create by the same inviter can reuse the row
with its existing delivery generation. A different inviter's ordinary create gets the
existing `409 INVITATION_ALREADY_PENDING`. A SCIM create can bind an eligible row only
if the inviter matches and no claim already holds it. Otherwise it records its own
invitation-free claim. Explicit ordinary resend keeps its existing delivery-generation rules.

Ordinary invitation acceptance still uses its exact locked invitation ID. Its claim hook
can complete only the live claim bound to that ID. Enforce the verified recipient, role,
original inviter membership, capacity, current SSO policy and existing admission rules.
An independent invitation can grant admission under its own rules, with any invitation-free
claim left pending. If a previously bound invitation has independent administrator authority
and the existing acceptance policy permits admission after the claim expires or is
invalidated, that acceptance leaves the User unlinked. In particular a live inactive User
still pauses its bound invitation, and a bound invitation never clears a blocker. An
unrelated duplicate row or a matching mailbox cannot redirect the hook. Separately configured
JIT may establish an ordinary membership for a later explicit linking ceremony. JIT and
the existing narrow retained-member re-admission procedure confer no S6b claim authority.
Invitation validity checks the original inviter's current membership. If they later
rejoin, an invitation that is still pending and otherwise valid can be used under the
existing rules. Cancellation or expiry still ends that invitation.

#### Expiry and renewal

Keep the original 48-hour lifetime and use the database clock after lock waits.
At `now >= expires_at` the claim is ineligible. The server records the original purpose
at issuance and the database makes it immutable. A claim issued with an invitation uses
the invitation purpose. Without an invitation, a claim for a verified ordinary member
with a matching same-account, same-connection SCIM suspension on a retired identifier
uses the retained-member re-admission purpose. Other invitation-free claims use the
SSO enrollment purpose. Explicit SSO linking and renewal select only the SSO enrollment
purpose. Invitation acceptance selects the invitation purpose and exact invitation ID.
Retained-member re-admission eligibility is decided at claim issuance. A later change
that makes the account or directory identifiers eligible cannot convert a classified
SSO enrollment claim to retained-member re-admission. Support recovery is to retire
the still-unlinked SCIM User and reprovision it with the eligible identity to issue a
new claim. Confirmation then rechecks the existing same-account, same-connection SCIM
tombstone and retired identifier rules. Deleting an invitation can null its foreign key
and never changes its purpose.

Migration `0207_scim_claim_purpose.sql` leaves existing claims unclassified. Those rows
can still use exact bound invitation acceptance or the existing guarded retained-member
path where applicable. They stay outside S6b linking and renewal. An operator can retire
and reprovision a still-unlinked historical entry to start enrollment again, using a new
resource ID and leaving any independent invitation under its normal rules.

Only a current owner can issue a fresh successor to the latest expired, unfinished,
uninvalidated invitation-free claim on the same active, unlinked User with the same
work mailbox. Require a usable binding, instance address eligibility, no competing
live claim or mailbox admission block, and fresh administration proof bound to the
team, entry, exact predecessor claim, User admission revision and binding revision.
A verified admin without the owner role can see the state and direct the owner to it.
The person can ask the owner
to renew through existing channels and can start a new ceremony once renewed.
Directory re-push, ordinary invitation resend, self-link, profile writes and switch
changes never renew a claim. A distinct `POST` can create a fresh User subject to normal
lifecycle and tombstone rules. A repeated create with live identifiers returns
`409 uniqueness`.

Under the organization lock, compare the predecessor ID and both revisions from the
request, close the predecessor and create one new claim ID in the same transaction as
proof consumption and `scim_user.claim_renewed`. The successor expires 48 hours from
the database clock and requires a new linking ceremony. An unexpired or superseded
predecessor, a stale revision or a replay cannot renew the claim. Concurrent requests
can issue only one successor. This enforces at most one successful renewal per User
per 48 hours. Limit browser renewal requests to 30 per source per minute per server
process, using the existing provisioning-admin limiter pattern. Return `429` and
`Retry-After` when the request budget is exhausted. Show **Expired** and enable renewal
only for an authorized owner when the current state permits it.

Neither occupied-address creation nor renewal queues mail or spends invitation budget.
A member-requested mailbox proof or a separately requested owner proof uses the existing
SSO proof mail path. It shares the normal per-source limits, 60-second resend cooldown,
recipient proof budget and instance SMTP budget. The mail goes only to the frozen
proof mailbox. Ordinary invitation issuance and resend keep their own budgets below.

Directory deactivation pauses completion and renewal while `active: false`. The
claim clock keeps running, the directory sees the ordinary `200` with `active: false`,
and the admin sees **Directory inactive**. Reactivation can make a still-current
claim eligible again, with a fresh S6b ceremony. It creates no successor. New and
existing Users start with admission revision 1. The database advances it once per
write that changes the active state, normalized work mailbox or retirement state, in
the same transaction. Capture the database `admission_revision` at ceremony start and
compare it under lock at staging, confirmation and renewal. The persisted revision
fences changes that a JavaScript-normalized mailbox comparison can miss, including
an off/on cycle. Deletion returns the existing `204`,
permanently retires the ID, invalidates unfinished claims and removes eligibility for
their invitation or SSO completion. The admin sees **Retired** and may inspect the
existing retirement audit. Existing independently authorized invitations retain their
ordinary authority. Reprovisioning after deletion creates a different User and requires
fresh proof. A normalized address change invalidates the old claim. The former address,
old claim ID and old attempt do not transfer to a replacement.

#### Completion transaction

Use the [team membership and host lock order](data-model.md#team-membership-and-host-lock-order).
For explicit SSO completion and owner renewal, take the verified `auth.user` share
lock, the organization update lock, the actor's member lock, then the actor's session
lock before provider, domain, proof or claim locks. Take the organization update
lock directly. Lock claim rows in ID order before their SCIM User rows. Native
invitation acceptance retains its existing user, organization, session, invitation,
claim and SCIM User order. There is no recipient member row to lock for a new admission.
Directory writes take the organization first and keep their existing lifecycle order.
The shared organization update lock serializes the writers before they take any
invitation, claim or SCIM User row, even when a directory write already holds the User
before invalidating a claim.

Under those locks reread the session, role, binding, provider and domain, proofs and
deadlines, current mailbox, exact claim and User, competing claims, and existing links.
Require the User to be active, unretired and unlinked and the claim to be unexpired,
uncompleted and uninvalidated for completion. Check live account and normalized-mailbox
blocks in `scim_membership_blocks`, including mailbox tombstones after account deletion,
and any applicable SSO subject block. Explicit attachment clears neither local nor SCIM
blocks. Independent ordinary admission can clear local removal only under its existing
rule for a newer unbound invitation. Local suspension and SCIM suspension require
clearance by their respective authorities. Retained-member re-admission keeps its
existing, separately proven authority over the exact prior SCIM suspension.

Spend the pending completion once, write or reuse the exact SSO identity link, attach
the SCIM User to the proven account and existing membership, mark the claim complete,
and write the audit records in one transaction. A conflict or failed commit leaves no
partial attachment or newly created identity link. Expired, stale, replayed and
wrong-browser attempts cannot attach an entry or fall back to a different claim or
ordinary self-link. Invitation acceptance, renewal, profile change, removal, retirement
and competing link attempts serialize on the team lock. Read the database clock after
the relevant waits to decide expiry. A retired User ID stays terminal even when SCIM
identifiers are reused on a new entry.

**Child-team rosters.** Attachment creates no child membership and writes no child journal
entry. An existing IdP assignment to a mapped Group takes effect in Hourmere on the next
authorized Group write that includes the User and satisfies the
[Group membership rules](#existing-teams-and-group-writes). That write records
`scim_membership.added` in the child journal in the same transaction as the roster addition.
Child owners can see the child membership ID and the `system` actor named `scim` in the
journal. Event details are empty.

**Audit and interfaces.** `scim_user.claimed` targets the SCIM User and attributes the
action to the claimant's browser session, with empty details. Record `sso_link.linked`
only for a newly written SSO link, using the existing SSO event. Journal binding changes
and renewal in their own transactions with the owner's session and the opaque connection
or SCIM User target, respectively. Refusals create no SCIM lifecycle events. Existing
SSO auditing retains its existing allowlisted correlation, redaction and limits. Keep
mailbox values, IdP subjects, proofs, invitation IDs, bearer credentials and attempt
material out of new audit details and logs.

Existing invitation acceptance and browser-session-only `linkSsoAccount` with its
existing protocol completion POSTs are the only S6b completion paths.

#### Directory claim controls

When SCIM and the claim protocol are enabled, switch to the team and open **Settings → Directory claims**.
An owner with an existing SCIM connection can choose an enabled provider with current domain
verification under **SSO connection**, or choose
**No SSO connection selected** to clear it. Select **Save binding** and complete the
fresh verification in the same browser. An administrator can view the binding and
claim status. Only an owner can change the binding or choose **Renew claim** for an
eligible expired entry. Renewal requires separate fresh verification and gives the
same User a new 48-hour claim. Ask the member to start the attachment again after
renewal. Review invitations and membership in their existing team settings sections.
OIDC is available today. The SAML option is reserved for the local acceptance fixture
until release approval. After release, it also requires the SAML setting to be on.

Members first sign in through an independent Hourmere method and switch to the
intended team. Under **Settings → Your team sign-in**, choose **Attach directory account**.
The control is hidden if the member already has a live directory attachment or sign-in
link to the bound provider.
Use the directory User ID supplied by the owner, or leave it blank to use the verified
Hourmere email. Choose **Verify and continue**, prove the Hourmere mailbox and continue
to the identity provider. Review the intended attachment in the original browser and
choose **Confirm directory attachment** to allow the directory to manage this team
membership, including suspension or removal. An unavailable attachment returns a generic
refusal. The original SAML browser sees this consent on the SAML completion page.
If the sign-in source is unknown, start a new independent session before trying again.

SCIM 和认领所用协议均启用时，切换到目标团队，打开**设置 → 目录认领**。若团队已有 SCIM 连接，
团队所有者可以选择已启用且域名验证有效的提供方，或选择**未选择单点登录连接**来清除绑定。选择**保存绑定**，
然后在同一浏览器中重新验证身份。管理员可以查看绑定和认领状态。只有团队所有者可以修改绑定，
或为符合条件的过期条目选择**续期认领**。每次续期都需要单独验证身份，并为同一目录用户创建有效期
为 48 小时的新认领。续期后请成员重新开始关联。团队邀请和成员信息仍可在原有设置中查看。
目前支持 OIDC。SAML 目录认领在获准发布前仅供本地验收，发布后也须开启 SAML。

成员先用独立的 Hourmere 登录方式登录，再切换到目标团队。在**设置 → 你的团队登录方式**中，
选择**关联目录账号**。如果成员已关联有效的目录账号或已有绑定提供方的登录关联，设置中会隐藏此选项。
请输入团队所有者提供的目录用户 ID，或留空以使用已验证的 Hourmere 邮箱。
选择**验证并继续**，验证 Hourmere 邮箱，然后前往身份提供方。在原浏览器中核对关联，选择
**确认关联目录**，授权目录管理此团队成员资格，包括暂停或移除访问权限。SAML 用户在原浏览器的 SAML 确认页面同意关联。
关联不可用时会显示通用提示。
如果当前会话的登录来源未知，请先用独立的 Hourmere 登录方式开启新会话，再重新尝试。

When claim settings are available, the binding read includes `claims` with at most 25 latest invitation-free
SSO enrollment claims in SCIM User ID order. Send the opaque `nextCursor` as `cursor`
on the next read for the same team. Each row contains a scoped User ID, derived state,
expiry and at most two related same-connection User IDs per conflict. Only an authorized
owner with an eligible claim sees its predecessor claim ID and User admission revision.
Use the binding's current revision with those fields. The read derives status using the
database clock. The renewal write authorizes the caller and rechecks eligibility and revisions.

Renewal uses the owner-only POST at
`/api/v1/organizations/{organizationId}/provisioning/users/{scimUserId}/renew-claim`.
The existing resend action requires an invitation and authorizes admission mail.
SCIM profile writes authenticate the directory, and the self-link route authenticates
the consenting member. None can express the owner's separately proven decision to
extend an expired invitation-free claim. Send `predecessorClaimId`,
`expectedAdmissionRevision` and `expectedBindingRevision` in the JSON body. On
`403 sso_reauthentication_required`, finish the requested proof in the same browser
and retry the same request with the returned ID as `proofAttemptId`.
The endpoint returns `204` on success, `409 scim_claim_renewal_unavailable` for a scoped
stale or ineligible claim and `403 team_management_access_denied` for wrong-team or
unauthorized requests. It requires an owner browser session, exact Origin,
`X-Expected-Organization-Id` and fresh administration proof. This identity-trust write
is session-only and exempt from interface parity. Renewal requires SCIM and the enabled
protocol of a usable owner-selected binding. The SAML claim flow stays hard-off
through its acceptance.
MCP, CLI, API-key and OAuth clients cannot act as the consenting browser or owner.
`/scim/v2` gains no action, field, error or discovery capability. The settings controls
use the generated client and support English and Simplified Chinese.

中文：仅当前团队所有者可通过同源浏览器会话续期已过期的无邀请申领。重试必须使用同一浏览器、
同一目录条目、原申领 ID 和原版本，并提供新鲜管理证明。续期要求启用 SCIM 和所绑定提供方的协议，并使用所有者设置的有效绑定，成功后生成
有效期为 48 小时的新申领，不发送邀请邮件。

#### Switches and rollback

The explicit claim flow is hard-off in production through
the preparatory rows. The OIDC release row enables the flow in production with
`SCIM_PROVISIONING_ENABLED`, the effective OIDC capability, and the owner's current
binding to an eligible provider. The SAML path is enabled only in fixtures through
row 8 acceptance, including on installations with SAML sign-in enabled. After separate
release approval, it requires SCIM on, SAML on and a usable owner binding to that SAML provider.
Turning SCIM off refuses claim start, renewal and completion without doing an ordinary self-link.
Ordinary SSO continues under its own policy. Turning the
bound SSO protocol off refuses claim start, renewal and completion with
`404 sso_disabled`, even if SCIM and the other protocol are on. Those requests follow
the SSO [setting-off rules](sso.md#rollout-gating) for operations that add trust.
Native invitation completion and retained-member
re-admission keep their existing SCIM gates. An owner can clear the binding under
the SSO trust-reducing rules and their normal proof requirements. An enforced team
without step-up uses existing SSO recovery. Clearing advances the binding revision.
Rebinding the same provider requires a new claim attempt. Clearing and either instance
switch preserve completed attachments, links, memberships, enforcement and admission
blocks. Pending claims stay pending or expire on their original schedule. After the
instance setting resumes, an unspent attempt can complete only before its original
deadlines and after passing every current check. Expired or consumed proofs remain
unusable. Follow the [directory attachment rollback drill](https://hourmere.com/docs/scim#drill-directory-attachment-separately).

中文：清除团队绑定时，原认领尝试因绑定版本变化而失效，恢复同一提供方也须重新开始。实例层面可单独关闭
SCIM 或绑定提供方的协议，以暂停目录认领的发起、续期和确认。关闭 SCIM 时，普通 SSO 仍按团队策略运行。关闭 OIDC 或 SAML 时，
SCIM 仍可独立运行。清除绑定、关闭 SCIM、关闭所用协议均保留已完成的目录关联、登录关联、成员资格和入组阻止记录，待处理认领按原期限到期。
恢复实例开关后，之前未使用的尝试只有在原期限内且仍通过当前检查时才能完成。

#### S6b implementation acceptance

Run the matrix on real PostgreSQL through the SCIM HTTP handlers, the native and
trusted invitation entry points, and the existing SSO browser completion with local
IdP and fake mail. For races, use separate connections and explicit lock barriers.
Assert both commit orders where both are legal, one winner when they are exclusive,
and committed rows, audit events, mail reservations and outbox jobs after each case.
Reuse pools and close them after each fixture or suite.

| Scenario | Required assertions |
|---|---|
| Current member and same-email personal account | Compare POST and GET projections for occupied and otherwise comparable addresses. Prove the existing account through the original browser, accept the exact invitation first if membership is needed, then attach once as `member`. Wrong account, unverified or changed mailbox, alleged IdP proof alone, protected roles, an existing other-User link and unlinked SSO sign-in fail to attach. |
| Another admin's invitation and duplicates | Keep the existing invitation, inviter, delivery generation and budget. Accept only a valid exact ID. Race ordinary issuance with SCIM POST, two identical POSTs, and distinct POSTs for one mailbox after retirement. Assert one invitation binding/mail generation at most per resolution, live-key `409`, retired-ID `404`, a single membership, and no claim transfer. |
| Old role and departed inviter | Assert the native refusals in case (d), including resend and expired-row replacement. Race departure with acceptance. Verify demotion while still a member preserves a valid invitation and a fresh ordinary invite has its new author's authority only. |
| Pending and stale competitors | Include an inactive User and an invitation-bound claim as competitors. Test a stale expired row, profile-change invalidation, a same-address User in a second organization, token rotation, an explicit ID and a candidate that changes between start, staging and completion. Check fresh attempts after conflict resolution, along with the admin and SCIM projections. |
| Expiry, renewal and directory lifecycle | Seed deadlines relative to the database clock and exercise a lock wait crossing the 48-hour boundary. Race two owner renewals and renewal against deactivation/reactivation, retirement, address change and binding revision change. Replay the old proof and attempt against the successor. Assert one new ID and deadline, an audit event exactly once, zero renewal mail, unchanged invitation budgets, ordinary request throttling, and no renewal by admins, members or directory re-push. Check deactivation/reactivation with both unexpired and expired claims. |
| Tombstones, atomicity and replay | Check local removal, local suspension, SCIM suspension and deleted-account mailbox tombstones as well as SSO subject blocks. Verify a known S6b claim cannot use retained-member re-admission even with an otherwise matching tombstone. Race removal and both invitation/link completions. Race two link confirmations, unlink, and existing-link reuse. Force the final attachment or audit write to fail and verify the identity link, claim and membership changes roll back together where applicable. Replay with a copied attempt ID, wrong browser, session or provider. |
| Rollout and admin visibility | Run production composition with SCIM and each SSO protocol on and off and with a missing, stale and current owner binding. Ordinary OIDC self-link with a matching claim stays an ordinary link in all release states. Test same-team owner/admin status, wrong-team/credential refusal, bounded pagination, neutral unavailable states and en/zh-CN labels. Verify attachment alone creates no child roster entry and a later authorized Group write records its own event. |

The OIDC implementation targets three source-copy mutations. Remove the explicit-intent
dispatch guard and require the ordinary self-link test to catch an attachment. Remove
the live account/mailbox blocker check and require the deleted-account tombstone case to
fail. Remove the exact claim/attempt generation recheck and require the replay or
concurrent-winner assertion to fail. Restore each source copy and rerun the affected tests.

For SAML, run the existing-account pilot with Keycloak's signed assertion. Verify that
ordinary linking leaves the claim pending and that the explicit enrollment retains the
existing membership and role. Refuse another subject, a different provider, cross-protocol
attempts, a copied attempt, a replayed assertion and confirmation in a different browser.
Use the same eligibility and rollback checks as OIDC, including independent SCIM-off and
SAML-off exercises. Four source-copy mutations cover the SAML-off check, protocol mismatch,
subject binding and the independent-session requirement. Restore each source copy and
rerun the affected tests.

#### Decisions

- Every new claim records its immutable purpose at issuance. Existing claims stay
  unclassified and keep the exact invitation acceptance and guarded retained-member
  re-admission rules. They are ineligible for S6b linking and renewal. Retire and
  reprovision when a fresh enrollment is needed.
- Only current owners can renew, with one successor after each expiry. Renewal is
  explicit and queues no invitation mail.
- Each organization keeps one SCIM connection. Multiple connections require a separate design.

## Invitation delivery and limits

SCIM invitation email admissions have a separate budget of 60 per organization in a rolling
hour and 240 in a rolling 24 hours. All credentials for the organization share it. The mail
budget is smaller than the SCIM transport request budgets, which also cover reads and updates.
App invitations and explicit resends use the existing `INVITATION_INVITER_*` and
`INVITATION_TEAM_*` limits. An administrator who explicitly resends a SCIM invitation
starts a new generation under their own invitation budget and name.

For SCIM, the recipient limit counts all invitation requests for that address within the
organization, using `MAIL_RECIPIENT_MAX_PER_HOUR` and `MAIL_RECIPIENT_MAX_PER_DAY`
(5 and 20 by default). Scoping the normal cap to the organization lets a team provision
an address that another team has invited. `INVITATION_GLOBAL_RECIPIENT_MULTIPLIER`
sets the instance-wide ceiling as a multiple of each configured recipient limit. It
counts invitations from all teams and both sources. The multiplier is a whole number
from 1 to 2,147,483,647 and defaults to 4 (20 per hour and 80 per day with the default
recipient limits). App invitations count app requests from all teams and SCIM requests
from their own team against the recipient cap.
Both sources share the 100 pending-invitation cap per team and the instance-wide SMTP
attempt budget.

A SCIM create that would queue invitation email returns 429 with `Retry-After: 3600`
when admission is limited. Honor the retry interval and stagger a larger initial sync.
Pending capacity returns as invitations are accepted, canceled or expire after 48 hours.
If a pending invitation expires during both the initial create attempt and its one internal
retry, the server rolls back the request and returns SCIM 503 with `Retry-After: 1`.

### Upgrade maintenance window

Migration `0192_scim_invitation_attribution.sql` adds validated `CHECK` constraints on
`public.audit_events`. PostgreSQL scans the existing audit rows while holding an
`ACCESS EXCLUSIVE` lock that blocks reads and writes to the table until the migration
transaction commits. For a large audit table, schedule a low-traffic maintenance window,
stop existing app and worker processes before running migrations, and allow time for
the scans before restarting them.

## Known limitations

- Account deletion is the privacy path and is never refused by admission storage. A
  blocker whose mailbox cannot be stored as a tombstone (empty, or longer than 320
  characters after lower-casing and trimming) is dropped with the account instead of being
  captured, so that removal decision is not retained. The same applies to a blocker whose
  decision is already recorded as a live tombstone for the same organization, mailbox,
  authority and kind; the existing tombstone remains. Sign-up and sign-in do not yet cap
  account mailbox length; invitations cap it at 254 characters.
- User creation records an existing member's address, or one that another pending
  invitation or another entry's claim already holds, as an entry with a pending claim and no
  invitation, and sends nothing. These claims expire after 48 hours. The dedicated
  retained-member re-admission confirmation serves eligible returning members.
  [Explicit directory attachment](#claim-completion-through-sso-linking) serves eligible
  ordinary members with an invitation-free enrollment claim and a current owner binding.
- A claim also lasts 48 hours when it has an invitation. An administrator who resends or
  replaces that invitation gives it a new lifetime but not the claim: once the claim has
  expired, accepting the invitation admits the person as an ordinary member and leaves the
  entry unlinked.
- While the admission limits are exhausted, only a create whose invitation would queue an
  email (a new invitation, or a first delivery for a legacy pending one) gets 429; one that
  reuses a pending invitation's delivery or records a claim without an invitation still gets
  201. A token holder can therefore tell, while the limits are exhausted, whether an address
  needs a new invitation in the organization. Only admissions that would queue invitation
  email wait for the shared mail-budget lock.
- When creation reuses the inviting owner's pending invitation, that invitation keeps its
  delivery state; if its email already failed, an administrator resends it from the team's
  pending invitations.


## Groups to teams hierarchy authorization

### Decisions

- The hierarchy has one level of child teams. Each team remains a separate
  `auth.organization` with its own members, data and administration. Permissions never inherit.
- One explicit mapping authorizes a parent's SCIM connection to manage a child's name and
  directory-managed roster. Both teams' current owners approve each ordinary link or unlink
  using fresh proof for their own team.
- Local owners and admins retain their own roles and recovery paths. An instance operator
  can stop directory authority for one mapping offline and detach it when departure is safe.
- Existing manual memberships stay manual. Group retirement and unlink preserve the teams
  and their history. Team deletion requires all affected links to be detached first.

### Scope and topology

A parent can link multiple children. A child has at most one live parent and one live Group
mapping, including while the mapping awaits Group creation. The link and mapping have the
same lifetime and bind the immutable parent and child organization IDs to the parent's stable
provisioning connection. Reject a personal organization on either side, a self-link, a cycle,
a child acting as a parent, and a parent with live children becoming a child. The maximum
depth is one edge. A child already linked to any parent or connection, including the requested
one, cannot take another mapping. Reparenting requires a completed unlink and a new link
with new consent and a new mapping ID. Reject topology conflicts atomically.

Each team authorizes access using its own current membership, role, session or credential,
and applicable SSO proof. A parent role grants no access to child team data, bookings, member
lists, audit history, settings or administrative actions. The same holds from child to parent
and between siblings. A hierarchy link changes neither billing nor membership eligibility.
The only cross-team authority is the mapped connection's SCIM Group authority over the
approved child name and managed roster. The bearer still authenticates to the exact parent URL.
It cannot use the child's SCIM URL or manage its credentials, SSO policy, invitations, roles,
bookings or other team settings. A credential rotated on the same connection retains that
connection's live mappings. Child admins continue to administer their own team subject to the
managed membership guards.

### Linking and unlinking

Each ordinary change requires an explicit approval from a current verified owner of each
team. A single person who owns both approves separately in each team. A browser-only
approval consumes that owner's [fresh administration proof](sso.md#fresh-proof) with the
existing Origin and session checks and records consent on the server. Without enforcement,
require mailbox proof. Mapping-only mailbox proof follows the SCIM resource gate even
when both SSO protocols are off. Under enforcement, require that team's own SSO step-up
with the documented mailbox fallback. Admins, SCIM tokens, delegated clients and SSO
recovery authority cannot approve either side.

Both owners approve one intent bound to the exact action, direction, organization IDs and
connection. A link intent includes the reserved Group `externalId`, authority for the
connection to retire the Group and detach its managed roster, the expected absence
of a live mapping and the child's current link generation. Each link or unlink advances
that generation. An unlink intent includes the exact live mapping ID. Each consent is
bound to the approving owner, their current membership and browser session, and has the
same deadline as the fresh proof that produced it. At commit, recheck both deadlines,
roles, sessions, blockers and applicable team proof and policy. An approved input change
or loss of owner authority invalidates consent.

One of the two approving owners finalizes through mapping administration. REST, MCP and
CLI use the same server-side consent records and consume both once in the mutation
transaction. MCP and CLI also require ordinary write scope and, for an enforced team, a
live delegation for the submitting owner's team. They never receive the original browser
proofs. Stale consent requires new approval. A replay cannot apply a second change.

Mapping reads expose only safe link metadata to current owners and admins authorized in their
own team. Before consent, do not expose a candidate team's private metadata or roster. Use a
uniform denial for an unauthorized or unknown target and report topology conflicts only to
authorized parties. Record `scim_mapping.linked` or `scim_mapping.unlinked` in each team's
[audit journal](audit-log.md) on the same opaque mapping ID. Attribute an ordinary change to
that team's approving owner and identify the action and time. Keep foreign user, credential
and session IDs, mailboxes, proof values and request bodies out of the events and notices.
Queue a notice to each side's current owners at their verified mailboxes in the same
transaction, using the existing notification worker and locale fallback. Rollback and
no-op retries produce no duplicate event or notice.

### Existing teams and Group writes

Owners can choose an existing eligible team or create one through ordinary team creation,
which establishes its local owner before any mapping. Each exact, case-sensitive
`externalId` has at most one live reservation per connection, including pending and
suspended mappings. Retired reservations release the identifier. Group POST can activate
only the unused mapping that reserves that identifier. The selector stays fixed for the life of
the mapping. Group POST cannot create an organization, grant an owner role or adopt a
team by display name. An absent or unavailable reservation gets a generic 409 that reveals
no unrelated team or name. Once created, the Group has its own non-reusable resource ID.
Group reads and writes stay within live mappings of that connection that still allow
directory authority. Ordinary team name constraints apply to the mapped child. Reject
Group-as-member references and all indirect or transitive membership.

Group list and read return only activated mappings that still have directory authority.
Pending, suspended, retired and out-of-scope mappings do not appear in lists, and a read
by Group ID returns the same 404 as an unknown ID. Lists use stable Group ID ordering
and the same pagination and projection rules as Users. `displayName eq` compares
case-insensitively and can match multiple Groups. Team names can repeat. The child is
selected solely by its approved `externalId` reservation, and its public address stays
the same when the Group is created. The required display name is trimmed and must be a
nonempty single line of at most 200 UTF-16 code units.

Group POST returns 201, a Group representation and an absolute Location. It changes the
approved child's name and assigns a distinct Group ID, and can add an initial list of
ordinary members. Each member names a SCIM User by ID. If supplied, its `$ref` must
match the User's location or `/Users/{id}`. An absent, used or unavailable reservation
returns the same 409 `uniqueness`. A nested Group request returns 400 `invalidValue`. The activation, child
name, initial roster and parent journal's `scim_group.created` event commit together.
The event identifies the token and opaque Group ID without recording request attributes.

`PUT /Groups/{id}` replaces the Group's non-member fields
and requires `displayName`. `PATCH /Groups/{id}` applies name and member operations in
order and commits them together. The mapping's exact, case-sensitive `externalId` is retained
when omitted or echoed. Changing or removing it returns 400 `mutability`. PUT and PATCH
apply the same name constraints as POST. The name is trimmed and must be a nonempty single
line of at most 200 UTF-16 code units. Teams can share a name regardless of how they are
managed. While directory authority is active, conflicting manual edits to the mapped
child's name are refused.

PUT accepts an omitted `members` field or an exact echo of the current mapped roster.
A different roster in PUT, or an attempted role assignment in either method, returns 403
`mutability` for the entire request.

PATCH changes the mapped roster with these forms. Attribute names and operation names are
case-insensitive, and `members` can carry the Group schema URN prefix.

| Operation | Effect |
|---|---|
| `add` with path `members`, or a pathless `add` naming `members` | Adds the listed Users. The value is a list of members or one member object. |
| `replace` with path `members`, or a pathless `replace` naming `members` | Makes the listed Users the whole mapped roster. An empty list removes every mapped member. |
| `remove` with path `members` and a value listing `{ "value": id }` entries (Entra) | Removes only the listed Users. An empty list removes nobody; a null value returns 400 `invalidValue`. |
| `remove` with path `members[value eq "<id>"]` and no value | Removes that User. |
| `remove` with path `members` and no value member at all | Removes every mapped member (RFC 7644). |

The operations apply in order to the roster read under the team locks, and only the
difference between the first and final roster is written. A request that leaves the name
and roster unchanged is a successful no-op, so a repeated add or removal returns the same
Group with the same `meta.lastModified` and no audit event. Removing a User that is not
on the roster is such a no-op. A filter other than `value eq` on a User ID, a filter with
a sub-attribute, and `add` or `replace` through a filter return 400 (`invalidPath`, or
`invalidFilter` for a value that is not a User ID).

An added member must be an active, linked User of the same connection, otherwise the
request returns 400 `invalidValue`. The child's admission blockers, existing manual
memberships and member limit apply as in POST. A removal ends only the membership this
mapping sourced, through the ordinary departure checks: a current owner or admin of the
child returns 403 `mutability`, and a member who still hosts event types or has unfinished
bookings in the child returns 409 until an administrator of the child reassigns them. A
removal revokes the member's sessions, API keys and MCP grants for the child and writes no
admission blocker, so the User can be added again. Any refusal rolls back the whole request.

The source User's lifecycle follows its managed memberships on mappings with directory
authority. `active:false` keeps the child memberships and suspends them, and revokes the
child credentials. The suspension is stored on the membership's provenance row
(`scim_team_managed_memberships.suspended_at`). Persisted suspensions continue to
deny access when provisioning is switched off. The web process and background workers
use the configured SCIM setting for operations that require directory authority.

A successful reactivation lifts the suspension. A parent-local blocker or missing
parent membership refuses reactivation with 403 `mutability` and rolls back the entire
request. The User still reads as `active:false`, its managed child memberships stay
suspended, and the refusal adds no audit event. Once an administrator clears the blocker
or restores the parent membership, the IdP still reads `active:false` and can retry
`active:true`. Only that successful write resumes access. A subsequent `active:false`
suspends the memberships again. `DELETE /Users/{id}` removes those child memberships through the
same departure checks as a Group removal, and advances `meta.lastModified` of every
Group whose roster listed the User. If a child owner promotes a managed member to
admin, parent-directory deactivation and DELETE of the source User both return 403
`mutability` for the whole request. The parent User and all managed child memberships
keep their previous state. Resolve the protected role in the child through ordinary team
administration before retrying. The same protection applies to child owners. A retirement
that would strand hosted event types or unfinished bookings returns 409 without changing
either team. A
mapping whose directory authority was stopped keeps its memberships and suspensions
unchanged. User PUT, PATCH and DELETE lock the parent and those child teams in ascending
ID order before reading the User, and restart if a Group write added another child in
between.
Both methods return 200 with the projected Group and return 412 for unsupported write
preconditions. A name or roster change records `scim_group.updated` in the parent journal in the
same transaction. The event identifies the token and Group ID and omits request attributes.
A no-op preserves `meta.lastModified` and adds no audit event.

Roster additions, removals, suspensions, reactivations and team credential revocation
record child-local `scim_membership.*` events in the same transaction. Authorized mapping
unlink and offline detachment also record roster removals and related revocation.
Mapping suspension keeps the roster and records a mapping-level event. A roster or
lifecycle retry with no state change adds no child membership event. Each event
identifies the child membership and a `system` actor named `scim`, with empty details.
The journal omits the parent's token ID, SCIM User ID, profile attributes and secrets.
See the [audit log](audit-log.md) for the action names.

`DELETE /Groups/{id}` retires the Group. Under the same
locks as the other Group writes (both teams in ascending ID order, then the token, then
the mapping and its Group), it removes every child membership the mapping sourced through
the departure checks above, retires the mapping and with it the hierarchy link, and
returns 204 with an empty body. A current owner or admin of the child on the roster
returns 403 `mutability`, and a member who still hosts event types or has unfinished
bookings returns 409; either refusal changes nothing. A removed member's sessions, API
keys and MCP grants for the child are revoked. The child team, its other members and
blockers, its current name, and its bookings and audit history are kept, and the name
returns to manual control. The parent journal records `scim_group.deleted` and
`scim_mapping.unlinked` with the token actor. The child journal records
`scim_mapping.unlinked` with the `system` actor and the affected membership events. The owners of both
teams are sent the unlink notice. All of it commits together or not at all. Afterwards
every operation on that Group ID, a repeated DELETE included, returns the same 404 as an
unknown ID, and the ID is never assigned again. A live Group returns 412 for an
unsupported write precondition before any other check. A Group outside the token's
connection, or one whose directory authority an operator stopped, returns 404. The
retired reservation takes no part in `externalId` uniqueness: once both owners approve
a new mapping, the same `externalId` can be activated again and gets a new Group ID
with an empty roster. Without that approval a POST still returns 409 `uniqueness`.

`DELETE /Groups/{id}` 停用该群组：在与其他群组写入相同的锁顺序下，移除该映射带来的全部子团队成员资格，
停用映射并解除层级关联，成功返回 204 且无响应体。名单中有子团队当前的所有者或管理员时返回 403 `mutability`，
仍主持活动类型或有未完成预约的成员返回 409，任一拒绝都不产生任何变化。被移除成员在子团队的会话、API 密钥和 MCP 授权同时撤销。
子团队本身、其余成员与拦截记录、当前名称、预约和审计历史全部保留，名称恢复为手动管理。
父团队审计日志记录 `scim_group.deleted` 和 `scim_mapping.unlinked`（令牌为操作者），子团队记录 `scim_mapping.unlinked` 及成员变更和团队凭证撤销事件（系统操作者，不含令牌 ID），
并向两个团队的所有者发送解除关联通知，以上全部在同一事务提交。此后对该群组 ID 的任何操作（包括再次 DELETE）都返回 404，该 ID 不会再被分配。
已停用的预留不再参与 `externalId` 唯一性判断：双方所有者重新批准映射后，可用相同的 `externalId` 再次创建群组，并获得新的群组 ID。

`PUT /Groups/{id}` 完整替换非成员字段，必须提供 `displayName`。
`PATCH /Groups/{id}` 按顺序应用名称和成员操作，全部成功后才提交。省略或原样传回 `externalId`
会保留映射中区分大小写的原值，修改或移除该字段会返回 400 `mutability`。PUT 和 PATCH 与 POST 使用相同的名称规则。
名称去除首尾空白后必须为非空单行，最多 200 个 UTF-16 代码单元。团队可以同名，名称由目录管理或手动管理均可。
目录管理权限有效期间，系统拒绝手动修改映射子团队的名称。PUT 可省略 `members`，或原样传回当前映射成员列表。
PUT 尝试更改成员，或任一方法试图分配角色时，整次请求返回 403 `mutability`。
PATCH 可用 `add`、`replace` 和 `remove` 更改映射成员：`remove` 可带 `{ "value": id }` 列表（Entra），
也可用 `members[value eq "<id>"]` 路径，只移除列出的用户。重复的添加或移除不产生变化，也不写审计事件。
新成员必须是同一连接中已关联且启用的用户，否则返回 400 `invalidValue`。子团队当前的所有者或管理员不能被移除，
返回 403 `mutability`。仍主持活动类型或有未完成预约的成员返回 409，需由子团队管理员先行交接。
如果子团队所有者将受管成员提升为管理员，父目录对该用户的停用或删除会整体返回 403，
父团队用户和所有受管子团队成员资格均无变化。
来源用户停用时，其受管子团队成员资格保留并暂停，重新启用后恢复，删除来源用户会移除这些成员资格并更新相关群组的 `meta.lastModified`。
父团队的本地拦截或缺少父团队成员资格会以 403 `mutability` 拒绝重新启用，并回滚整个请求。
用户仍显示为 `active:false`，受管子团队成员资格仍暂停，审计日志不新增记录。
管理员清除拦截或恢复父团队成员资格后，IdP 仍会读到 `active:false`，可重试 `active:true`。
访问权限在重试成功后恢复，随后发送的 `active:false` 仍会暂停访问。
成功返回 200 及按请求投影的群组，不支持的写入前置条件返回 412。名称变更与父团队审计事件
`scim_group.updated` 在同一事务提交（成员变更同样记录），事件仅记录令牌和群组 ID 等审计元数据。
原样重试保留 `meta.lastModified`，也不增加审计事件。

Activation makes the child name directory-managed. Existing manual members, owners and
admins keep their membership and roles. Group `members` contains only the memberships
created by that mapping. Resolve additions to an active User in the same connection whose
account link was independently proven. If the account already has a manual membership or a
membership from another source in the child, refuse the entire Group write with 409. A
child membership has one source and cannot be adopted or converted by a directory write.
Full replacement and removal operate only on the mapped roster, and responses never
disclose manual membership details. Refuse conflicting manual changes to the mapped name
or roster while directory authority is active. Child-side role management,
authorized local suspension and removal continue through ordinary administration.

New Group membership grants only the child member role. Check the child's current admission
blockers for the linked account and its verified mailbox. Local suspension or removal in the
child wins over directory writes. Applying a parent-local blocker directly restricts
parent access. SCIM reactivation of the source User also requires the parent checks above.
On a mapping with directory authority, deactivating its source User suspends that User's
retained managed child memberships. Retiring the User removes those memberships through
the managed departure checks below. Revoke the affected child credentials in either case.
The directory suspension follows the retained membership source and ends if the source
is removed. Reactivation lifts only this source's suspension on retained memberships.
A child's own blockers still deny access there and do not decide access in the parent or
siblings. Reactivation does not recreate removed memberships or revoked credentials.
Following User retirement, a new explicitly claimed User needs a new Group member add
for child access. No membership change clears local blockers or blockers from another source.
The Group membership step applies the child lifecycle checks atomically with the source
User write. Refuse the entire SCIM write with 403 `mutability` if it would grant a
privileged role or suspend, delete or demote a current owner or admin on either side.

### Recovery and retirement

Both teams keep their own last-owner protection. The last owner cannot depart, be removed
or be demoted through a link, managed lifecycle operation or ordinary membership change.
Each enforced team also keeps its own last accepted recovery owner under the
[SSO recovery rules](sso.md#recovery). A counterpart or parent owner has no recovery
authority in the affected team. Owners recover through that team's existing owner and SSO
flows, then resume ordinary administration. If the IdP or recovery mailbox is unavailable,
an instance operator can use the [SSO recovery runbook](sso.md#operator-recovery-runbook)
for the affected team. Turning off its enforcement gives no membership or mapping authority.

When consent is unavailable, an instance operator can target the exact mapping ID and
both organization IDs offline against the instance database. The operator can stop
directory authority on the mapping while preserving existing membership and suspension
state. This blocks Group reads and writes and any directory User changes to that child's
managed access, even while booking or privileged-role guards prevent detachment. The
child's administrators regain manual control of its name immediately and can still use
ordinary local security and departure controls. Managed membership guards still apply.
Record `scim_mapping.suspended` as a `system` action in both journals and queue owner
notices in the same transaction. Directory authority can return only after detachment and
a new link with both owners' approval.

The operator can also detach the mapping offline using the normal unlink transaction and
its privileged-member and departure guards. If a guard refuses, the affected team's
authorized administrators resolve the departure impact through ordinary administration
before retrying. Record the unlink as a `system` action in both journals and queue owner
notices. Repeating an already applied offline action is a no-op. Offline authority permits
only suspension and detachment of the identified mapping. It grants no product permissions,
owner appointments, new links or clearance of admission blockers.

Group DELETE and authorized unlink both retire the mapping, end its hierarchy link and
retire any live Group resource ID. Group DELETE requires the scoped credential and a live
mapping with directory authority. Both owners authorize Group retirement as part of the
original link consent. Record the Group deletion and mapping unlink with the token actor
in the parent journal. Record the mapping unlink with the `system` actor in the child
journal, with no foreign token ID. Queue the same owner notices as for manual unlink.
The retirement transaction removes only the mapping's managed child memberships, using the
existing privileged-role and safe-departure checks for current host assignments and
unfinished bookings. Refuse the whole operation if a guard fails. Revoke credentials whose
child authority ends. Keep the child team, its local memberships and blockers, its current name
under manual control, and all booking and audit history. Retired Group IDs return the scoped
404 and cannot be reused. A new mapping needs new owner consent even if it uses the same
`externalId`. Ordinary team deletion, if available, is refused while either side has a live
link. There is no cascade removal of the other team, its memberships or its history.

### Transaction order

Follow the [team membership and host lock order](data-model.md#team-membership-and-host-lock-order).
Acquire every affected organization row `FOR UPDATE` in ascending organization ID order
before locking credentials, consent, hierarchy, Group, membership or booking rows. Any
existing actor identity share locks keep their place in the order. Re-read topology, roles,
blocking decisions, connection authority, approvals and departure impact under the locks
before committing. Pre-read the affected IDs for a write that spans more than one child.
If a recheck finds another affected team, restart with the new sorted set. Never acquire
an additional organization lock after locking a dependent row. Link, unlink, retirement and
native team changes must serialize on these organization locks, including role changes,
local suspension, mapping edits, team deletion and owner departure.
For bulk credential revocation, acquire the existing per-account SCIM revocation advisory
locks in ascending account ID order, after the organization rows and before the credential
rows they protect.

## Credential foundation and security

Provisioning tokens are independent bearer credentials with the `scim_` prefix.
Generate cryptographically random secrets, display the complete value only in the
successful create/rotate response, and use the API-key SHA-256/base64url hashing approach for storage.
Store only current/previous digests plus safe ID/name, organization, creation, overlap
expiry, revocation and last-used metadata, plus the creating user ID/creation timestamp
and most recent rotating user ID/rotation timestamp. Actor references become null on
account deletion while timestamps remain. The current credential has no lifetime expiry. Never store plaintext or reversible ciphertext;
never include secrets in list responses, logs, audit events, URLs, exception messages,
analytics, localStorage or sessionStorage. Secret-bearing responses use no-store.
A lost response requires a new token, not a retrieve-secret endpoint.

Token write requests require `X-Expected-Organization-Id` matching the route and active
session organization. Only current owner browser sessions in a nonpersonal organization
can create or rotate tokens, because both operations disclose a new plaintext secret.
Current owners and admins can list metadata and revoke tokens, including while
`SCIM_PROVISIONING_ENABLED=false`; only create and rotate require the switch. Bind requests to the expected organization and recheck
role/scope inside writes. A user's loss of the required role cannot be worked around through
a stale session. Credentials belong to the organization rather than the issuing person's
future role; administrators must revoke a compromised organizational credential explicitly.

Cap each organization at 10 active token rows, checked atomically with creation. One
authoritative connection needs few credentials; ten allows staged IdP transitions and
recovery without unbounded live credential growth. Revoke unused rows before creating
more. List uses `limit` (default 20, maximum 100) and an optional `after` UUID cursor,
with stable ID ordering and `nextCursor`; revoked history remains paginated.

Rotation replaces the current digest on the same stable credential row, retaining one
previous digest until an explicit overlap deadline (default 3,600 seconds; 0–86,400
seconds). The current token has no expiry; the previous token stops at its grace cutoff.
Persist both changes atomically and use database time after waiting for locks. Rotation
while an earlier overlap remains active returns 409, rather than extending or silently
discarding an in-flight migration. Zero overlap makes the preceding secret invalid
immediately. Revocation is terminal, idempotent and removes both usable digests;
rotating a revoked row cannot resurrect it. Concurrent rotates/revokes serialize on the
same row, and revocation wins over any replacement committed before it. Last-used is an
authentication timestamp, not proof that a provisioning operation succeeded; invalid
credentials must not update it.

The SCIM authentication helper accepts tokens only at exact `/scim/v2/{organizationId}`
or a path beneath that organization base. Reject lookalike paths, API keys, MCP OAuth tokens and session cookies there.
Reject SCIM tokens on `/api/v1`, `/mcp`, `/api/auth` and every other authentication surface;
do not fall back to a cookie when an Authorization header is present. Keep SCIM and API
key stores/verifiers separate even though they share a hash primitive.

The SCIM transport limits each source to 120 requests per minute, including failed
authentication. Authenticated requests also share a 90-per-minute budget per credential
and a 120-per-minute budget per organization across all sources and credentials. Both
generations of a rotating token count against the same credential budget. Reaching a limit
returns SCIM 429 with `Retry-After`. These fixed windows are process-local, so each replica
has its own budgets. Apply optional IP allow-listing at the reverse proxy and trust
forwarded addresses only through configured trusted proxies.

Ordinary access logs retain method, route and response status for token administration,
never bearer values, bodies or secret-bearing responses.

The [audit journal](audit-log.md) records token administration as `scim_token.created`,
`scim_token.rotated` and `scim_token.revoked`: the token ID and the session that made the
change, never the name, secret or digest. User creation records `scim_user.created` on the
new resource ID, with the provisioning token as actor (`scim_token`, credential `none`) and
empty details. The invitation it issues records `membership.invited` with the SCIM connection
as actor (`scim_connection`, credential `none`) and empty details. Cancellation of a pending
invitation when SCIM retires its claim uses the same connection attribution. Claim
completion records `scim_user.claimed` on the resource ID with empty details, attributed to the
accepting person's session like the `membership.accepted` event beside it, in the acceptance
transaction. Profile replacement records `scim_user.updated` on the resource ID with the
same token attribution as creation, in the profile transaction. PUT leaves details empty.
PATCH records only the ordered operation types, normalized to lowercase.
The shared suspension write records `scim_user.credentials_revoked`. Each active state
transition records `scim_user.deactivated` or `scim_user.reactivated`. These events have
empty details and identify the SCIM resource and the provisioning token actor. The profile,
active state, blocker, credential deletions and corresponding audit rows commit or roll back
together. Repeating a write with the same state adds no lifecycle audit row.
Authentication failures, rate-limit responses and refused resource writes do not create
lifecycle journal events.

## REST, MCP, CLI and browser classification

`scripts/interface-parity.ts` inventories only paths equal to `/api/v1` or beginning
`/api/v1/`. `/scim/v2` is an independently authenticated protocol surface outside that
inventory, not a new exception or frozen gap. SCIM clients use the protocol directly;
there are no MCP/CLI wrappers for SCIM resource operations.

Native API-key administration currently lives under `/api/auth/api-key/*`, requires the
owner session, and refuses Authorization headers even with a cookie. Follow that trust
boundary, but put new token administration in documented `/api/v1` routes so the web app
uses its generated API client. Every write gets an explicit browser-session-only mapping,
a nonempty reason, and OpenAPI security **exactly `[{session: []}]`**, as the parity
script verifies. Runtime authorization must match it. No API-key, OAuth, SCIM bearer,
MCP tool or CLI command may mint or administer these secrets.

| Current token route | Operation | Interface classification |
|---|---|---|
| `GET /api/v1/organizations/{organizationId}/provisioning-tokens` | List safe metadata | Browser session, owner/admin, even while disabled; no MCP/CLI |
| `POST /api/v1/organizations/{organizationId}/provisioning-tokens` | Create and show once | Owner browser session; credential administration exemption |
| `POST /api/v1/organizations/{organizationId}/provisioning-tokens/{id}/rotate` | Rotate with overlap and show once | Owner browser session; same exemption |
| `DELETE /api/v1/organizations/{organizationId}/provisioning-tokens/{id}` | Revoke | Owner/admin browser session, even while disabled; same exemption |

The SCIM-to-SSO binding is a connection-wide identity-trust setting. Read or change it at
`/api/v1/organizations/{organizationId}/provisioning/sso-binding` using the session in
the path team. Both methods reject an `Authorization` header, even alongside a valid
cookie. The browser-session-only exemption for interactive identity-trust writes
applies to the PUT. Both operations declare `[{session: []}]` security and have no MCP
or CLI equivalent.

| Method | Access | Operation |
|---|---|---|
| `GET` | Verified current owner or admin | Returns `{connectionId, providerId, revision}` with `Cache-Control: private, no-store`. The three fields are `null` if the team has no connection. When claim settings are available, the response includes the current page of `claims`. `claims.samlProviderSelection: true` means the owner can select a SAML provider. |
| `PUT` | Verified current owner with fresh administration proof | Sets `{providerId, expectedRevision, proofAttemptId?}` and returns the updated metadata. Use `providerId: null` to clear the binding. |

Send the exact same-origin `Origin` and `X-Expected-Organization-Id` on PUT. If the
server requests reauthentication, complete the returned proof methods and retry
the same input with `proofAttemptId` in the original browser. A stale revision
returns `409`. Choosing the current provider or clearing an already empty binding
still requires proof and leaves the revision unchanged. A change advances the
revision and records a session-attributed audit event for the connection.

A new or upgraded connection starts unbound at revision 1. Token rotation preserves
the binding. Select an enabled provider in this team whose protocol is enabled and
whose verified domain is current with a positive latest recheck. Provider disablement
or loss of domain verification makes the binding unusable. Provider retirement clears
it and advances the revision, which fences earlier attempts along with rebinds and
explicit clears. Owners can set or clear a binding while SCIM provisioning is off, and
authorized owners and admins can still read it. These operations keep their usual
authorization and proof requirements. Setting the binding stores configuration only.
Through SAML claim acceptance, selecting a SAML provider returns `404 sso_disabled`.
Owners can still clear a stored SAML binding.
In production, explicit OIDC directory attachment requires SCIM and OIDC to be on and the
selected OIDC provider to have a usable owner binding. SAML directory attachment stays
hard-off through acceptance. After release it requires SCIM and SAML to be on and a
usable owner binding for the selected SAML provider.

**简体中文**

仅当前团队中邮箱已验证的所有者或管理员可通过浏览器会话读取 SCIM 与 SSO 的绑定。
设置和清除绑定仅限所有者，须提交同源请求、预期团队、绑定版本和新鲜管理证明。
带有 `Authorization` 的请求会被拒绝。MCP、CLI 和 SCIM 令牌均不可访问该设置。
升级后的连接默认未绑定。轮换预配令牌会保留绑定，更换或清除绑定以及退役已绑定的提供者
都会更新版本。关闭 SCIM 预配时，仍可按原权限读取、设置和清除绑定。验收期间选择 SAML 提供方会返回
`404 sso_disabled`，所有者仍可清除已保存的 SAML 绑定。生产环境中的显式 OIDC 目录认领要求
SCIM 和 OIDC 均已启用，并使用所有者设置的有效绑定。SAML 目录认领在验收期间保持关闭，发布后要求
启用 SCIM 和 SAML，并使用所有者设置的有效 SAML 绑定。

Regenerate `apps/web/src/api/schema.d.ts`; response objects remain additive/open per
[API conventions](api-conventions.md). Admin UI ships English and Simplified Chinese,
clears the one-time secret when dismissed or when organization changes, and distinguishes
loading/forbidden/error from an empty token list. Public invitee strings are not added by
this foundation. No UI calls `/scim/v2` or bypasses the generated `/api/v1` client.

## Ordered implementation plan

Each row is approximately one working day and owns only the listed interfaces. Dependencies
name earlier rows or explicit external PRs; no row silently depends on a later UI or
management route. Split further if acceptance cannot fit a day. Audit integration depends
on accepted [PR #246](https://github.com/hourmere/hourmere/pull/246); admission and
suspension integration depend on accepted [SSO design PR #247](https://github.com/hourmere/hourmere/pull/247)
and its implemented linking contract.

The table describes each step's release boundary. Through Local lifecycle acceptance,
the **resource test flag** injected handlers and authorization dependencies only into
the in-process harness. Production registered no Users, Groups or discovery handlers
at those revisions, even when `SCIM_PROVISIONING_ENABLED=true` allowed credential
creation and rotation. No environment or build setting could activate the test injection.

The final release registers the complete User, Group and discovery paths together. Its
production-path checks exercise the switch in both states. While off, all SCIM paths
return the same 404 before authentication. While on, authenticated requests reach the
registered handlers. `.env.example` leaves the setting empty and Compose passes
`${SCIM_PROVISIONING_ENABLED:-}`, so an earlier template picks up the new default without
editing `.env`.

| Step | Earlier / external dependencies | Owned endpoints / tools / commands | Flag state | Acceptance checks |
|---|---|---|---|---|
| Token foundation | None | Four `/api/v1/organizations/{organizationId}/provisioning-tokens` routes above; SCIM unavailable handler; no MCP/CLI | Create/rotate switch off by default; list/revoke available; resources hard-off | Owner-only mint/rotate, owner/admin list/revoke while off, hash-only, one-time display, attribution, cap/pagination, scope isolation, races, migration, en/zh-CN UI, source-copy mutations |
| Connection identity and User schema | Token foundation | No new endpoint/tool/command; connection/resource/claim/tombstone storage | Resources hard-off | Predecessor migration, live identity uniqueness, retired identifiers reusable with fresh IDs, cross-org references rejected, rotation retains connection |
| Discovery representations | Connection identity and User schema | GET ServiceProviderConfig, ResourceTypes and Schemas (collections and IDs); no MCP/CLI | Resource test flag only | Exact schemas, truthful capabilities, organization scope, other-token refusal |
| Query parser | Discovery representations | Shared filter/projection/pagination parser; no new endpoint/tool/command | Resource test flag only | Bounded quoted equality and escaped strings, projections, count/startIndex edge cases, SCIM errors |
| User reads | Query parser | GET Users and Users/{id}; no MCP/CLI | Resource test flag only | Filtered/unfiltered pagination, inactive entries, scoped not-found, no personal-account enumeration |
| User creation and claim intent | User reads; audit log PR #246 | POST Users; existing invitation issuance service; no MCP/CLI | Resource test flag only; no automatic admission | Duplicate/replay race, deduplicated notification, signup policy, pending claim, audit atomicity, no verified-email mutation |
| Claim completion through invitation acceptance | User creation and claim intent | Existing invitation acceptance; no new operation/tool/command | Resource test flag only | Mailbox and own-account proof through acceptance, same-email account without disclosure, expired invitation, expired claim with a resent invitation, local/SCIM tombstones, claim replay, claims without an invitation untouched |
| User profile replacement | Claim completion through invitation acceptance | PUT Users/{id}; no MCP/CLI | Resource test flag only | Okta replacement fixtures, server-owned fields protected, no global profile/email takeover |
| User PATCH normalization | User profile replacement | PATCH Users/{id} profile operations; active changes refused; no MCP/CLI | Resource test flag only | Ordered atomic patch, Entra forms, invalid-path rollback, bounded input, mutation assertions |
| Suspension checks on authorization | User PATCH normalization; SSO design PR #247 and accepted linking implementation | Shared REST/MCP/native membership authorization; no new interface | Resource test flag only | Every credential/cached proof refuses suspended team, personal/other-team preservation, native selection and JIT cannot bypass |
| Session authorization revocation | Suspension checks on authorization | Shared session and team-proof revocation; no new interface | Resource test flag only | Active-team sessions revoked, other sessions cannot reselect suspended team, transaction/lock races, bounded pools |
| API-key and OAuth revocation | Session authorization revocation; audit log PR #246 | Organization API-key and MCP grant/binding revocation; no new interface | Resource test flag only | Both credential types revoked atomically or durable outbox persisted before success, other-team credentials preserved, audit atomicity |
| User lifecycle: suspension and reactivation | API-key and OAuth revocation; audit log PR #246 | Enable active writes on POST/PUT/PATCH; no MCP/CLI | Resource test flag only | Deactivation records a suspension for the linked account, or pauses claim-bound invitation acceptance while an unlinked entry is inactive. Every owner/admin deactivation or demotion and role grant returns 403 mutability, role-change races serialize, no key/grant resurrection, local blockers win, audit atomicity |
| User lifecycle: retirement and re-admission | User lifecycle: suspension and reactivation | DELETE Users/{id}; native POST /organization/complete-scim-readmission; no MCP/CLI | Resource test flag only | Retirement records or retains the linked account's suspension and cancels pending invitations still authorized by SCIM for unfinished claims. Unsupported If-Match returns 412, owner/admin deletion returns 403 mutability, retired IDs return 404, the original account can claim a fresh entry, live SCIM and local blockers deny re-admission, history retained, audit atomicity |
| Managed membership server guards | User lifecycle: retirement; SSO design PR #247 and accepted linking implementation | Existing member/invitation/role management REST and native Better Auth writes and shared MCP services; no new operation/tool/command | Resource test flag only | Manual profile/membership changes cannot bypass management, local suspension wins, native/JIT and concurrent reactivation checks, protected owner/admin authority |
| Managed membership UI | Managed membership server guards | Existing member-management UI; no new endpoint/tool/command | Resource test flag only | en/zh-CN managed status and blockers, forbidden manual actions explained, unknown readiness stays neutral, generated-client errors handled |
| [Hierarchy authorization design](#groups-to-teams-hierarchy-authorization) | Managed membership UI | No runtime interface; parent/child permission contract | Resources hard-off | Lead accepts scope, owner/admin recovery, explicit linking and existing-team conflicts |
| Hierarchy storage and guards | Hierarchy authorization design | Parent/child/mapping tables and guards; no new public interface | Resource test flag only | Predecessor preservation, cycle/cross-parent prevention, no sibling authority, privileged-member races |
| Mapping administration | Hierarchy storage and guards; audit log PR #246 | GET/POST `/api/v1/scim/team-mappings`, DELETE `/api/v1/scim/team-mappings/{id}`; MCP `create_scim_team_mapping`, `delete_scim_team_mapping`; CLI `scim-team-mappings create`, `scim-team-mappings delete`; browser consent and offline operator recovery | Resource test flag only | REST/MCP/CLI parity, independent owner approvals, safe metadata, en/zh-CN generated-client UI, audited suspension and detachment |
| Group reads and creation | Mapping administration | GET Groups, GET Groups/{id}, POST Groups; discovery adds Group; no SCIM MCP/CLI | Resource test flag only | Managed child only, name collisions, externalId matching, members projection, no nested groups |
| Group name and replacement | Group reads and creation; audit log PR #246 | PUT Groups/{id}, PATCH Groups/{id} nonmember fields; no MCP/CLI | Resource test flag only | Manual conflicts, replacement, any owner/admin demotion/removal or role grant returns 403 mutability, transactional audit |
| Group membership changes | Group name and replacement | PATCH Groups/{id} member operations; no MCP/CLI | Resource test flag only | Entra removal forms, same-connection Users, replay, blockers, concurrent replacement, source User lifecycle checks across managed memberships, owner/admin access cannot be removed |
| Group retirement | Group membership changes | DELETE Groups/{id}; no MCP/CLI | Resource test flag only | Managed access removed, team history retained, privileged-member and booking checks, subsequent operations 404, retired uniqueness excluded |
| RFC and provider corpus | Group retirement | No new endpoint/tool/command | Resources hard-off | RFC errors/filters/PATCH, Okta PUT/Entra variants, source-copy controls, bounded Postgres pools |
| [Local Keycloak harness](#local-keycloak-harness) | RFC and provider corpus | Pinned local image/plugin fixture and synthetic identities; no new interface | Resources hard-off | Document actual SCIM capability, deterministic startup/cleanup, no live third-party calls, reproducible protocol capture without secrets |
| [Local lifecycle acceptance](#local-lifecycle-acceptance) | Local Keycloak harness; audit log PR #246; SSO design PR #247 and accepted linking implementation | Local fixture scenarios; no new interface | Resources hard-off | Create/rename/deactivate/reactivate/delete/groups, owner/admin refusal, credential rotation/revocation, recovery, rate limits and audit acceptance |
| Release documentation and registration | Local lifecycle acceptance | Operator/provider docs and production resource registration; no new protocol operation | Enable only after all prior acceptance; same feature for self-hosters | Tested-provider matrix, limitations, rollback drill documented, any intermediate release hard-off proven; complete Users/Groups/conformance before registering handlers; default of `SCIM_PROVISIONING_ENABLED` changed to on, and an install whose `.env` was copied from an earlier `.env.example` (empty value) is on after upgrade without editing `.env` |
| Claim purpose and migration | Release documentation and registration, Claim completion through invitation acceptance, User lifecycle: retirement and re-admission | `0207_scim_claim_purpose.sql` persists original claim purpose and the User admission revision with constraint coverage. | Explicit SSO claim flow hard-off | Populated predecessor, fresh install and no-op rerun; invitation deletion never converts purpose, unclassified claims stay excluded, invitation acceptance and retained-member re-admission still work |
| SCIM-to-SSO provider binding | Claim purpose and migration, SSO Provider activation and Fresh proof | Same-team binding storage, owner/admin GET, owner-only PUT with revision-checked set and clear | Explicit SSO claim flow hard-off | No automatic association on upgrade, cross-team and mixed-credential refusal, stale proof or revision refusal, rotation keeps connection, rebind and retirement invalidate old attempts |
| Explicit OIDC claim attachment | SCIM-to-SSO provider binding, OIDC self-link and Keycloak OIDC linking | Extend `linkSsoAccount` and OIDC completion with the explicit intent, mailbox selection and atomic attachment (about one day) | Explicit SSO claim flow hard-off, fixture only | Unique mailbox match without an ID, wrong account/provider/connection/ID and protected roles refused, expiry, atomic link/claim/audit, existing link reuse, attachment alone writes no child roster or journal entry |
| OIDC claim conflict and replay acceptance | Explicit OIDC claim attachment | Enforce competing-claim rules at create and completion, tombstone checks and admission revision fencing (about one day) | Explicit SSO claim flow hard-off, fixture only | Five occupied-address cases, both live-account and deleted-account tombstones, supplied ID never decides a race, candidate changes and replay refused, later authorized Group addition writes its child roster and journal together |
| Invitation-free claim renewal | OIDC claim conflict and replay acceptance | Owner POST renewal on the same entry, existing interactive administration proof | Explicit SSO claim flow hard-off, fixture only | Expired claim gets a new ID and 48-hour window, stale proof and concurrent retry fail, no mail, no budget spend, no change to invitations or blockers |
| Directory claim browser controls | Invitation-free claim renewal, SSO Member UI | Bounded claim status on the binding read. Connection selection, renewal and member consent in settings using the generated client. | Explicit SSO claim flow hard-off, fixture only | Independent sign-in and explicit consent for the intended resource, en and zh-CN, generic refusals, no controls in production or for the wrong role/team |
| OIDC directory claim release | Directory claim browser controls, Keycloak OIDC acceptance | Production wiring, public docs, provider fixture and rollback drill, no protocol changes | OIDC claim flow requires SCIM on, OIDC on and explicit owner binding, SAML claim flow hard-off | Full pilot with an existing account, no implicit attachments, independent SCIM-off and OIDC-off checks, current signup and invitation-only rules preserved, no SAML claim via fixture switch in production. Before release, persist the session sign-in source independently of browser proofs or revoke affected SSO sign-in sessions when unlinking, SCIM suspension or domain deletion removes their proofs. Verify that these sessions cannot attach a directory claim. |
| SAML directory claim release | OIDC directory claim release, SAML self-link, SAML UI, Keycloak SAML linking and acceptance, SAML setting | Reuse the claim transaction with the SAML ACS and completion POST, public docs and SAML fixture | SAML claim flow hard-off through this row's acceptance, then requires SCIM on, SAML on and explicit owner binding | Bound SAML subject, original browser confirmation and replay, cross-protocol and provider mismatch, same refusal and rollback checks as OIDC |

Mapping administration is ordinary product configuration, not credential minting, so it
ships MCP and CLI parity rather than borrowing the browser-only exemption. Additional
writes discovered during implementation need their own row and interfaces before coding.

## Mapping administration

Open **Settings → SCIM team mappings** from the team you administer. Owners and admins
can see that team's live mappings. To link an existing team, the child owner privately
shares the child Team ID and current link generation with the parent owner. The parent
owner prepares the request using their team's provisioning connection and the directory's
exact Group `externalId`. The request authorizes the directory to retire the Group and
detach its managed roster. To unlink, prepare a request from an existing mapping instead.

Share the exact request privately with the other owner's team. Each owner opens and
reviews it in their own team's Settings and approves it with fresh proof. Both approvals
are required even when one person owns both teams. Either approving owner then applies the
request before both approvals expire. Prepare and approve a fresh request if it expires or
the selected teams, mapping, Group identifier or generation change.

REST exposes the acting team's live links at `GET /api/v1/scim/team-mappings`. To apply
an approved request, send `{ "intentId": "…" }` to `POST /api/v1/scim/team-mappings` or
`DELETE /api/v1/scim/team-mappings/{id}`. Browser sessions bind the request to their
current team with `X-Expected-Organization-Id`. The matching MCP tools are
`create_scim_team_mapping` and `delete_scim_team_mapping`. The latter takes `id` and
`intentId`. The CLI exposes `scim-team-mappings create` and
`scim-team-mappings delete` with the same JSON inputs as MCP. Machine writes require
the normal write scope and live delegation for an enforced team.

### Offline mapping recovery runbook

Confirm the instance, mapping UUID and both team UUIDs. Run the command in the
Hourmere app container. Both commands work with SCIM provisioning on or off, including
during rollback. They require current application and job schemas and use the existing
queue without running migrations.

```sh
docker compose exec app node apps/server/src/scim-team-mapping-recovery-cli.ts suspend MAPPING_UUID PARENT_UUID CHILD_UUID
docker compose exec app node apps/server/src/scim-team-mapping-recovery-cli.ts detach MAPPING_UUID PARENT_UUID CHILD_UUID
```

1. Suspend the mapping to stop its directory authority immediately. Existing membership
   and suspension state stays in place. The mapping keeps its reserved external ID until
   detachment. A successful suspension records `scim_mapping.suspended` in both journals.
2. Detach when the managed roster can depart safely. If the command reports a conflict,
   have the child team's authorized administrators resolve privileged roles, host
   assignments and unfinished bookings through normal administration, then retry with
   the same UUIDs. Detachment records `scim_mapping.unlinked` and releases the external
   ID. A team with live links must detach them before any future supported team deletion.
3. Both actions record a `system` actor and queue notices for verified current owners in
   the same transaction. A retry of an applied action reports no changes. An incorrect
   UUID combination is refused. Check the worker's delivery status after a successful
   command. Owner notices use their saved language with the usual fallback.

普通关联和解除关联可在团队的「设置 → SCIM 团队映射」中办理。关联前，子团队所有者应私下
提供本团队 ID 和当前关联代次，父团队所有者再用本团队的配置连接及群组 `externalId` 准备
请求。解除关联时，从已有映射准备请求。双方所有者在各自团队内核对并验证同一份请求，
然后由任一批准人提交。即使同一人拥有两个团队，也要分别批准。批准过期后，须重新准备请求。

关闭 SCIM 后仍可执行离线恢复。先核对实例和三个 UUID，再用上述 `suspend` 命令暂停目录管理。现有
成员关系和暂停状态会保留。若要解除映射，请运行 `detach`。如存在受保护的角色、主持安排或
尚未结束的预约，请由子团队的授权管理员先通过常规管理流程处理，再重试。成功后，双方团队
都会在审计日志中看到系统操作，后台任务会向当前所有者的已验证邮箱发送通知。

## Self-hosting and provider testing

Use HTTPS with a stable PUBLIC_URL and a proxy that forwards `/scim/v2` unchanged.
Do not put tokens in query strings, shell history, request logging or telemetry. Store
the one-time value in the IdP's protected credential configuration. Keep overlapping
credentials only long enough to switch the provider; test the replacement and let the
previous digest expire at its fixed overlap deadline. Revoking the stable token row
revokes both generations, including the replacement; there is no separate predecessor
revocation operation. If either generation is compromised, revoke that row and create
a fresh credential. Backups contain only hashes, so operators cannot recover lost tokens.
Revocation after a restored backup needs explicit review because restoring old state can
restore a formerly valid credential; revoke/rotate restored credentials before reopening
provisioning ingress.

### Rollback

Pause the IdP's scheduled provisioning before changing its assignments. Set
`SCIM_PROVISIONING_ENABLED=false` and recreate every app and worker with the same setting.
Probe ServiceProviderConfig, ResourceTypes, Schemas, Users and Groups to confirm uniform
404, including with a previously valid bearer. Check that the organization can still list or revoke tokens and
that a previously suspended member cannot regain access, including in mapped child teams.
Use the [offline mapping recovery runbook](#offline-mapping-recovery-runbook) to suspend
or detach a mapping while provisioning is off.

Turning off the switch preserves Users, Groups, mappings, memberships and audit history.
Stored suspensions and mailbox admission blockers keep applying. Deleted sessions, API
keys and grants stay revoked. Invitations that would complete a live directory claim wait
until provisioning resumes. Ordinary invitations can still admit members. Cancel those
invitations first if the drill requires all new admissions to stop. Directory-only editing
restrictions can pause while provisioning is off. Unrevoked credentials become usable again when the switch is
enabled, subject to the original rotation deadlines. Revoke obsolete tokens before
re-enabling and verify a representative pilot before resuming scheduled synchronization.
The [public rollback drill](https://hourmere.com/docs/scim#rollback-drill) includes
the Compose command and the checks to run in the IdP and Hourmere.

### Provider matrix

| Provider | Evidence |
|---|---|
| Keycloak 26.8.2 with Shebang Labs outbound SCIM plugin v0.1.1 | Local container and synthetic realm. The lifecycle matrix below distinguishes plugin traffic from direct Hourmere requests. |
| Okta | Synthetic User GET and full PUT fixtures. Live tenant untested. |
| Microsoft Entra ID | Synthetic scheduled and legacy on-demand User PATCH and Group member-removal fixtures. Live tenant untested. Set the connector to match on `userName`. |
| Google Workspace and other connectors | Untested. |

The HTTP corpus covers the supported RFC 7643/7644 schema, error, filter and PATCH
behavior and replays synthetic Okta PUT and Entra PATCH fixtures against a throwaway
Postgres database. It exercises both Entra scheduled shapes and the on-demand legacy
shape. The fixtures run without external provider calls.

### Local Keycloak harness

Keycloak 26.8.2's built-in SCIM API receives provisioning requests into a Keycloak realm.
The harness uses the Apache-2.0 Shebang Labs outbound plugin v0.1.1 to send requests to
Hourmere. The project published v0.1.0 and v0.1.1 in October and November 2026 and lists
Keycloak 26.8.x support. The fixture reuses the OIDC image digest and verifies the
official JAR against SHA-256
`eeadffe79790cfc38bdd7accccf1270bc7843ddd9ff4332b78b5ad1b786a52d9` before mounting it.
[Keycloak release notes](https://www.keycloak.org/2026/10/keycloak-2680-released.html),
[plugin release](https://github.com/shebang-labs/scim-outbound-for-keycloak/releases/tag/v0.1.1).

### Local lifecycle acceptance

The opt-in Playwright suite shares one Keycloak container across eight scenarios.
Each scenario owns a synthetic realm, a PostgreSQL database and an in-process
Hourmere listener. The suite validates the pre-release lifecycle through the in-process
resource harness. The final release separately tests the production registration and
the authenticated credential and organization budgets.

| Capability | Driver and observed result |
|---|---|
| Discover and create a User | The Keycloak plugin reads `ServiceProviderConfig`, looks up the User with a `userName eq` filter, and sends `POST /Users`. Hourmere returns 201 with the Keycloak user ID as `externalId`. |
| Rename, deactivate and reactivate a User | In `AUTO` mode the plugin sends PATCH with mapped profile fields and a boolean `active`. Hourmere returns 200. Deactivation revokes the linked account's team session and preserves its personal session. Reactivation permits fresh team access while the revoked session remains unusable. |
| Replace and retire a User | With `userUpdateMode: PUT`, the plugin reads the existing representation and sends a merged PUT that changes the username and mapped name on the same ID. With `deprovision: DELETE`, deleting the Keycloak user sends SCIM DELETE. Hourmere returns 204, cancels the pending SCIM invitation and returns 404 on the retired ID. |
| Create, rename and change a Group roster | The fixture first reserves the Keycloak group ID as the mapping's `externalId`. The plugin looks up the Group by display name, creates it with POST and renames it with PATCH. Keycloak join and leave events send PATCH `add` and `remove` operations on `members`, with arrays of User IDs in both cases. |
| Replace and retire a Group | The plugin picks PATCH for Group updates when discovery advertises it. The fixture sends Group PUT directly with the provisioning bearer and verifies that renaming preserves the roster. Deleting the Keycloak group sends DELETE. Hourmere retires the mapping, removes the managed roster, preserves the child team and local memberships, and returns 404 on the retired ID. |
| Preserve owner and admin access | Plugin User deactivation and DELETE, Group member removal and Group deletion exercise refusal with 403 `mutability` for protected members. The fixture sends User and Group role writes and Group PUT roster changes directly with the provisioning bearer because the plugin has no corresponding configuration. The successful state and journal stay unchanged after refused writes. |
| Rotate and revoke the provisioning credential | An owner session calls the existing token API. With zero overlap, the old bearer immediately returns 401 in direct SCIM requests and a subsequent plugin sync. The replacement keeps the same connection, and a cross-team request returns 401. With overlap both generations work. Updating the fixture vault lets the plugin sync with the replacement. Revocation immediately refuses both generations, including the plugin’s next request. |
| Recover a retained User | Keycloak deletes and reprovisions the User with the same username. The new ID starts unlinked. The original verified account confirms readmission through the existing native session endpoint, which clears the retired User's SCIM suspension without restoring the revoked session. Another account and replay are refused. The initial retained account link is fixture setup. |
| Recover a team mapping | Keycloak provisions the Group and its roster. The fixture calls the offline mapping recovery service with both exact team IDs, exercises idempotent suspension and detachment, and checks both journals and the fake owner-notice queue. Group requests return 404 after suspension, and subsequent parent User suspension leaves the child access intact until detachment. Offline detachment also refuses to remove a protected child admin. |
| Rate limits | Direct SCIM requests exercise 429 and `Retry-After` at the per-source and authenticated organization ceilings. Two credentials and different fixture client addresses share the organization budget. Another organization can still use its own credential. |
| Audit and privacy | The suite checks action names, target IDs, actor and credential attribution, and allowlisted details. User retirement records `scim_user.retired`. Changes to a Group's name or roster record `scim_group.updated`. Group retirement records `scim_group.deleted` plus `scim_mapping.unlinked` on both teams, with a system actor on the child. Token, invitation, claim, suspension, reactivation and recovery journals are checked along their respective paths. Fixture secrets and digests are absent from the journals and sanitized protocol capture. |

The plugin's automatic User fallback to PUT depends on the advertised capability or a
400 from User PATCH. This suite uses its explicit PUT mode for the replacement path.
See the [tagged plugin configuration guide](https://github.com/shebang-labs/scim-outbound-for-keycloak/blob/v0.1.1/docs/configuration.md)
and [fixture commands and capture fields](../tools/e2e/keycloak/README.md#outbound-scim-capture).

本地验收用固定版本的 Keycloak 和插件覆盖用户及群组生命周期。矩阵列明哪些请求由插件发送，
以及哪些检查直接调用现有 SCIM、凭证或认领接口，或使用离线映射恢复服务。审计检查包括操作、
来源和许可字段，协议记录仅保留经过筛选的测试值。该套件需显式运行，正式发布另有测试验证生产入口和请求限额。
