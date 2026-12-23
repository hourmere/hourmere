# Keycloak test fixture

The fixture runs the official Keycloak 26.8.2 container pinned to the multi-platform
image digest `sha256:7e66a96e4739239070aeaf72e4c5decf0f7f682cfc725b9f7ea2b336eaba38b3`
from `quay.io/keycloak/keycloak`. The pin supports Linux AMD64 and ARM64.

Install the repository dependencies, Docker and OpenSSL. Build the web app first. Before
running Playwright locally, connect it to the shared Chrome using the dispatch-provided
`PW_TEST_CONNECT_WS_ENDPOINT`. The required CI browser shards discover the Keycloak specs
for desktop and mobile. The fixture pulls the pinned image if Docker has not cached it.

```sh
npm run build --workspace @hourmere/web
test -n "$PW_TEST_CONNECT_WS_ENDPOINT" && \
HOURMERE_E2E_BOOTSTRAP_URL=postgres://hourmere:hourmere@localhost:5432/hourmere \
  npm run test --workspace @hourmere/e2e -- keycloak-oidc keycloak-saml sso-defaults --project=desktop
```

The PostgreSQL bootstrap connection creates and drops a disposable Hourmere database.
Each Playwright worker starts one Keycloak container on demand, with an in-memory
database, a TLS certificate and a loopback HTTPS port. On Linux the container shares
the host network and binds only to loopback because changes to bridge interfaces can
interrupt Chrome navigations. macOS publishes the HTTPS port on loopback.

For each test, the fixture uses a temporary admin service account to create a fresh
[synthetic realm](realm.json) with its own issuer, signing keys, user subjects, client
secret, password and exact callback. It deletes the realm at teardown and checks that
discovery returns 404. The worker removes its container when it exits.
Team personas use the reserved `company.example.com` domain to satisfy
the team SSO validator's public DNS syntax. The fixture seeds the verified domain in
PostgreSQL without a DNS query. Personal sign-in uses `example.test` and an in-memory mail
sink. For Google and Microsoft, an owned HTTPS listener on the same loopback IP checks
the generated authorization parameters and sends an HTTP redirect to the real Better
Auth callback on its separate HTTP origin. This follows the cross-scheme navigation
used by Keycloak and avoids a provisional-target assertion in Linux Playwright WebKit
1.65.1. The token exchange and user profile are synthetic.

The fixture starts Hourmere in process with production app composition. It leaves both
protocol settings unset for the positive cases. Both protocols are enabled by default. The
off cases use the same seeded realm and set the tested settings explicitly to `false`.
The browser spec checks that a changed state stops before the token exchange,
a changed nonce is refused after Keycloak issues a signed token, and a used code is
refused with both consumed and fresh state.

The defaults spec restarts the production server on the same origin and database with
both settings unset. It verifies that an existing team with no SSO configuration keeps
its session, event types and policy while gaining SSO navigation and provider-specific
sign-in options.

The linking and admission cases use Hourmere's own mailbox verification with an in-memory
mail sink. They cover explicit self-link, the generic mailbox verification flow for
unlinked subjects, and refusal to sign an existing account in based on the IdP email.
An eligible invitation allows admission with closed signup. The browser submits explicit
acceptance through the existing invitation endpoint after mailbox verification. JIT
admission requires instance signup eligibility and is refused with closed signup. With
OIDC off, the sign-in and member-link controls are hidden and the link and admission
requests are refused.

The OIDC directory-claim cases enable `SCIM_PROVISIONING_ENABLED` and use Team settings to bind and
clear a provider, renew an expired claim, and attach an intended User through mailbox
proof and a real OIDC callback. The rollback drill rebuilds the app on the same origin and
disposable database with SCIM and OIDC turned off independently. It checks that starts,
renewals and confirmations fail with either setting off and that pending and completed
attachments preserve their state. Ordinary OIDC linking leaves a matching claim pending,
and ordinary sign-in remains available with SCIM off. The SAML-binding case checks that
production offers attachment through the bound SAML provider. The cases
also check administrator read-only access and isolation in an unrelated team.

With the shared Chrome endpoint configured, set `HOURMERE_DIRECTORY_CLAIM_SCREENSHOTS`
to an output directory and select `keycloak-oidc-directory-claims.spec.ts` to capture both
languages in the desktop and mobile projects. The optional screenshot case intercepts
only the fixture team's binding read to capture loading, denial, error, empty and status
list presentations.

The SAML sign-in cases add a SAML client to the same realm and register the exact SP
entity ID and ACS URL. Keycloak 26.8.2 starts with **Sign documents** enabled and
**Sign assertions** disabled. Hourmere refuses that response. After the fixture enables
**Sign assertions**, Keycloak returns the issued RelayState and the browser completes
sign-in for the linked persona. A second Hourmere process shares the disposable database
and canonical SP URLs to check that changed RelayState, a damaged signature and a replayed
response are refused. The same seeded provider offers no SAML sign-in option with the
setting off.

The SAML linking and admission cases enable assertion signing on that same fixture.
An existing member verifies their Hourmere mailbox and explicitly consents to linking
before the link can be used for sign-in. Unlinked subjects see the same browser outcome
whether or not an Hourmere account already exists for the asserted email. The cases cover
explicit invitation acceptance with closed signup, JIT admission with open signup, and
JIT refusal with closed signup. With the SAML setting off, the link and admission
entries are hidden and their requests are refused.

The SAML directory-claim spec uses production composition with SCIM and SAML enabled.
An owner binds the team's SCIM connection, then an independently
signed-in member proves their mailbox, returns from Keycloak with a signed assertion and
confirms the intended attachment in the original browser. The fixture checks database and
SCIM projections and rejects a copied attempt, an ordinary-link or OIDC completion for the
claim, and a duplicate ACS delivery to the peer process. The rollback drill clears and
restores the binding, turns SCIM and SAML off independently, and checks stale attempts,
renewal and completed attachments. Ordinary SAML self-link leaves a matching claim pending.

Docker Compose bridge changes on the LAN gate host can interrupt the shared Chrome's
loopback navigations during a Keycloak round trip. The gate runs its Docker job to
completion, including cleanup, before starting any e2e shard.

The OIDC enforcement cases compare a mailbox session and a Keycloak session for the same
owner. Binding a CLI and MCP lease requires a second Keycloak login with
`prompt=login` and `max_age=0`. An unbound or revoked key cannot read the team's
catalog. With an explicit OIDC opt-out, the seeded enforcement policy still blocks ordinary
team access and the sign-in page has no SSO option.

The enforcement and recovery cases wait for the exact Hourmere callback after submitting
the Keycloak form, then check the resulting browser and API state. Failure diagnostics
record the navigation stage and browser error code without callback parameters or cookies.

The OIDC recovery cases spend a fresh mailbox ceremony on each provider repair write and
exercise the existing operator command while the fixture IdP is down. Both outage
cases opt into a dedicated container that they can stop. The signing-key rotation
case also uses a dedicated container and adds a higher-priority RS256 key to its
realm. It verifies a new signing key and a fresh JWKS fetch after the verifier cooldown.
The outage case checks existing proof, new sign-in refusal and the ordinary mailbox boundary.

The SAML enforcement cases require `ForceAuthn="true"` and a fresh Keycloak login to
bind a CLI and MCP lease. With the SAML setting off, the seeded team still
requires SSO and the sign-in page offers no SAML entry. SAML break-glass repair uses
the browser's mailbox verification and the existing same-origin provider endpoints.
Each edit, test and activation spends a separate recovery grant, and recovery leaves
ordinary team access blocked. The rotation case exercises a real signer change and
tests a revision with both signing certificates before enabling it, then proves sign-in
with only the new certificate pinned. Keycloak logout
and user disable leave an issued Hourmere proof usable, and the disabled account
cannot authenticate again after the Hourmere session ends.

The browser context and Hourmere database are disposable for every test. Container
teardown removes the exact container it owns and its private temporary files. Each
container carries a unique `com.hourmere.e2e.keycloak-owner` label. The fixture uses the
exact name and label to recover ownership if Docker fails after creating a container.
Admin credentials stay in private fixture state and Docker logging is disabled.

## Outbound SCIM capture

The browserless SCIM spec uses the same Keycloak image, one container per worker and a
disposable realm per test. Install Node dependencies, Docker and OpenSSL, and start a
PostgreSQL instance whose bootstrap account can create and drop test databases. Run from
the repository root in an escalated shell under the repository's Playwright rules.

```sh
HOURMERE_E2E_BOOTSTRAP_URL=postgres://hourmere:hourmere@localhost:5432/hourmere \
  npm run test --workspace @hourmere/e2e -- --config=playwright.scim.config.ts
```

The opt-in spec runs outside the required browser shards. It downloads the versioned
JAR from its official release and verifies its SHA-256 before starting the container.
Linux uses the existing host network and Keycloak ports below the ephemeral range.
Docker Desktop on macOS reaches the loopback-only Hourmere listener through
`host.docker.internal`. Keycloak waits for discovery before the test creates its realm.
The plugin only allows requests to the local SCIM host. A per-realm file vault supplies
the random provisioning bearer. Teardown deletes the target and realm, then releases the
listener, database, worker container and its private files.

Each JSON line in the Playwright output shows a SCIM request and response. Consecutive
identical projections, such as rate-limit probes, are printed once. The capture
keeps the method, resource path, selected query fields, selected SCIM JSON fields and
status. It aliases generated IDs and includes only allowlisted fixture text. Headers,
origins, timestamps, raw errors and credentials are omitted. The observed provisioning
sequence and upstream capability are recorded in [docs/scim.md](../../../docs/scim.md#local-keycloak-harness).
