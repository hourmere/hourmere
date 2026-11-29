# Pseudo-localisation layout audit

The audit exercises the application's layout registry in Chrome in the light theme.
Each state is prepared through the existing fixture and then measured at 320, 390,
768 and 1280 CSS pixels in both `en-XA` and `ar-XB`. The first variant accents
English and expands the literal text by about 40%. The second displays that text
mirrored in an RTL document. Both mark catalogue copy with `[!! … !!]` and leave
interpolated values intact.

The disposable test databases include long event titles, host and attendee names,
email addresses and a meeting URL. The fixture mixes CJK, emoji and decomposed
accents with unbroken text. The normal web build and language picker exclude both
variants.

## Reproduce

Use a local PostgreSQL bootstrap URL with permission to create and drop test
databases. Run from the repository root with the installed Google Chrome. In Codex,
the audit command must use an escalated shell.

```sh
HOURMERE_E2E_PSEUDO=1 npm run build --workspace @hourmere/web -- \
  --mode e2e-pseudo --outDir "$PWD/temp/pseudo-layout-web"
(
  export HOURMERE_UI_REPORT_DIR="$(mktemp -d)"
  HOURMERE_E2E_BOOTSTRAP_URL=postgres://hourmere:hourmere@localhost:5432/hourmere \
    HOURMERE_E2E_WEB_DIST="$PWD/temp/pseudo-layout-web" HOURMERE_UI_FAIL_ON_EXIT=1 \
    node tools/e2e/run-audit.ts pseudo-layout --shard=1/4
  node tools/e2e/reports-summary.ts --suite=pseudo-layout --shard=1/4
) # Repeat for shards 2/4 through 4/4, each with a fresh report directory.
```

The optional **UI checks** workflow runs four 15-minute shards, one for each viewport.
Preparation, measurement and targeted regression failures fail the job. The terminal
summary checks the focused test inventory and every report expected for the selected shard.
The uploaded JSON retains page IDs, viewports, categories and selector hints.

## Overlap triage follow-up

- **Booking and routing details.** Both invitee forms share the bottom action
  dock. The keyboard can shrink the visual viewport enough to put the action
  inline. The original fallback dropped the scroll space needed to bring the
  focused field and confirmation button above the keyboard. The fallback now
  keeps that scroll space and reveals focus as the visual viewport resizes or
  the user tabs between controls. At regular heights, the dock stays available
  at the bottom and the form scrolls clear of it. At 320px and 390px, the
  browser test exercises a 220px layout height and 390px and 225px visual
  heights in both pseudo locales.
- **Navigation and time zones.** The desktop sidebar's account footer meets the
  navigation scrollport. Text outside the scrollport had contributed to
  intersections with the footer. The inline time-zone panel had the same issue
  where offscreen options intersected the slot placeholder and page footer.
  The scan now compares the parts of text inside nested scrollports and still
  reports intersections in the exposed area. The open account panel in this
  revision intentionally covers background content while its controls remain
  usable. We also tested the proposed mobile menu from PR #662 separately. Its
  compact disclosures expand in normal flow and pass the same checks.
- **Bookings CSV disclosure.** Closed `details` content can still have client
  rectangles. We compared the closed page with the nested controls explicitly
  hidden and reproduced the spurious intersections in both pseudo locales.
  The scanner now checks browser visibility before reading rectangles. The
  regression toggles the real disclosure at all four widths and inserts a
  painted intersection with the open download action to check the positive case.
- **Untranslated copy.** We manually reviewed short and non-Latin control labels
  and the candidates from the earlier matrix. Allow-listed `data-l10n-value` attributes
  mark the immediate text values for application names, dates, identifiers,
  provider brands and user-supplied content. In a mixed container, the labels
  and accessible attributes remain subject to the scan. Browser canaries check
  this ownership boundary and exercise short and non-Latin control copy.

The browser matrix uses 320×568, 390×844, 768×1024 and 1280×720 CSS pixels.
The keyboard check uses simulated visual viewport geometry in headless Chrome.

| State | 320px | 390px | 768px | 1280px |
| --- | ---: | ---: | ---: | ---: |
| Time-zone panel open | 6 → 0 | 5 → 0 | 2 → 0 | 0 → 0 |
| Event types, account menu closed | 0 → 0 | 0 → 0 | 0 → 0 | 2 → 0 |
| Account menu open | 6 → 6 | 6 → 6 | 3 → 3 | 4 → 2 |
| Bookings, CSV disclosure closed | 9 → 0 | 5 → 0 | L 5 → 0 / R 3 → 0 | 6 → 0 |

The table shows overlap findings per locale before and after the scanner change.
L and R denote `en-XA` and `ar-XB`. The remaining intersections in the open
account menu are between the disclosure and background content.

## Original findings by state

Each cell lists the number of reported findings in that viewport. **O** is
horizontal overflow, **C** is clipping, **X** is overlapping text and **U** is
unmarked English copy to triage. A shared value applies to both locales. When the
counts differ, **L** names `en-XA` and **R** names `ar-XB`. A dash indicates zero
findings. Findings are deduplicated by selector in the text scan.

The original **U** scan used a heuristic for visible Latin text and control labels. Native
language names, dates, branding and known user-content elements are filtered where
the markup identifies them. Mixed user-content containers, shorter strings and
non-Latin literals need manual review. **C** includes intentional ellipsis and
description clamps. **X** includes text behind open overlays and the mobile
booking action dock.

### Triage

- The 320px baseline reported horizontal overflow in sign-in, meeting polls,
  routing, workflows, availability, booking administration, settings and the
  event editor. Small-screen buttons now wrap, the question grid can shrink,
  and the poll roster, workflow controls and editor preview handle long labels.
- The space switcher and editor summaries use ellipsis. The public booking
  description has a collapsed preview, and the host index clamps event-card
  descriptions. These are represented in the clipping counts.
- The time-zone panel and expanded admin menus cover underlying text while open.
  The booking and routing confirmation buttons dock over scrollable content on
  small screens. The booking list returned overlap candidates in closed CSV
  controls. The desktop sidebar returned candidates involving the account
  footer and text outside the navigation scrollport. These counts describe
  text geometry from the scan.
- At wider viewports, the availability weekday labels and the API key
  replacement control also needed to wrap. The follow-up scan verified the
  changed pages at all four widths.
- Source checks of the unmarked candidates identified calendar/provider names,
  formatted dates, sample event names, OAuth app and organization names, booking
  handles and SCIM identifiers. These are data or identifiers rather than
  catalogue-backed labels. The scan can flag new hard-coded labels, as verified
  by the browser canary.

### Viewport matrix

Run on 2026-11-28 in headless Chrome 158.0.8127.38 on macOS 27.2.1.
The 282 registry states produced 2,256 measurements with zero scan errors.
The table includes the results of the targeted retest for the last two wrap fixes.

Ubuntu 26.04 CI found two additional narrow-screen overflows involving the API
key scope fieldset and the current time-zone label. At 1280px, it found overflow
in the API key table and the event list's booking-link cell. The scope tracks,
time-zone action, table headers and copy control now wrap as needed. Headless
Chromium on Ubuntu 26.04 reproduced the affected states after the fixes across
five batches at 320px and 1280px. All 200 measurements had zero horizontal
overflow or scan errors. The existing long booking-link test passed in Firefox
and Playwright WebKit.

| Width | Measurements | O | C | X | U |
| --- | ---: | ---: | ---: | ---: | ---: |
| 320px | 564 | 0 | 224 | 92 | 140 |
| 390px | 564 | 0 | 220 | 68 | 138 |
| 768px | 564 | 0 | 214 | 88 | 138 |
| 1280px | 564 | 0 | 200 | 942 | 138 |

| Audit state | 320px | 390px | 768px | 1280px |
| --- | --- | --- | --- | --- |
| `poll-unavailable` | — | — | — | — |
| `poll-enroll` | — | — | — | — |
| `poll-check-email` | — | — | — | — |
| `poll-verify` | — | — | — | — |
| `poll-ballot` | — | — | — | — |
| `poll-saved` | — | — | — | — |
| `poll-withdrawn` | — | — | — | — |
| `poll-closed` | — | — | — | — |
| `poll-recover` | — | — | — | — |
| `poll-opt-out` | — | — | — | — |
| `poll-opted-out` | — | — | — | — |
| `host-poll-create` | — | — | — | X2 |
| `host-poll-create-team` | C1 | C1 | C1 | C1 X2 |
| `host-poll-create-loading` | — | — | — | X2 |
| `host-poll-create-empty` | — | — | — | X2 |
| `host-poll-create-error` | — | — | — | X2 |
| `host-poll-create-forbidden` | C1 | C1 | C1 | C1 |
| `host-poll-create-no-address` | — | — | — | X2 |
| `host-poll-create-times-loading` | — | — | — | X2 |
| `host-poll-create-unavailable` | — | — | — | X2 |
| `host-poll-create-times-error` | — | — | — | X2 |
| `host-poll-create-deadline` | — | — | — | X2 |
| `host-poll-create-repeated-deadline` | — | — | — | X2 |
| `host-poll-create-stale` | — | — | — | X2 |
| `host-poll-create-stale-times` | — | — | — | X2 |
| `host-poll-create-retry` | — | — | — | X2 |
| `host-poll-create-recovered` | — | — | — | X2 |
| `host-poll-create-invited` | — | — | — | X2 |
| `host-poll-create-link` | — | — | — | X2 |
| `host-poll-list` | — | — | — | X2 |
| `host-poll-list-empty` | — | — | — | X2 |
| `host-poll-list-loading` | — | — | — | X2 |
| `host-poll-list-forbidden` | — | — | — | X2 |
| `host-poll-list-error` | — | — | — | X2 |
| `host-poll-results` | — | — | — | X2 |
| `host-poll-results-loading` | — | — | — | X2 |
| `host-poll-results-forbidden` | — | — | — | X2 |
| `host-poll-results-error` | — | — | — | X2 |
| `host-poll-results-missing` | — | — | — | X2 |
| `host-poll-other-space` | — | — | — | X2 |
| `host-poll-no-available-times` | — | — | — | X2 |
| `host-poll-conditional` | — | — | — | X2 |
| `host-poll-stale` | — | — | — | X2 |
| `host-poll-retry` | — | — | — | X2 |
| `host-poll-close-confirm` | — | — | — | X2 |
| `host-poll-cancel-confirm` | — | — | — | X2 |
| `host-poll-delete-confirm` | — | — | — | X2 |
| `host-poll-closed` | — | — | — | X2 |
| `host-poll-canceled` | — | — | — | X2 |
| `host-poll-scheduled` | — | — | — | X2 |
| `host-poll-roster-empty` | — | — | — | X2 |
| `host-poll-roster-invite` | — | — | — | X2 |
| `host-poll-roster-queued` | — | — | — | X2 |
| `host-poll-roster-full` | — | — | — | X2 |
| `host-poll-roster-limited` | — | — | — | X2 |
| `host-poll-roster-stale` | — | — | — | X2 |
| `host-poll-roster-retry` | — | — | — | X2 |
| `host-poll-roster-remove` | — | — | — | X2 |
| `host-poll-roster-remove-unverified` | — | — | — | X2 |
| `host-poll-roster-rotate` | — | — | — | X2 |
| `host-poll-roster-link` | — | — | — | X2 |
| `host-poll-roster-rotated` | — | — | — | X2 |
| `routing-form` | — | — | — | — |
| `team-routing-form` | — | — | — | — |
| `routing-form-loading` | — | — | — | — |
| `routing-form-unavailable` | — | — | — | — |
| `routing-form-load-error` | — | — | — | — |
| `routing-form-invalid` | — | — | — | — |
| `routing-form-changed` | — | — | — | — |
| `routing-form-submitting` | — | — | — | — |
| `routing-form-submit-error` | — | — | — | — |
| `routing-form-message` | — | — | — | — |
| `routing-continuation-loading` | — | — | — | — |
| `routing-continuation-unavailable` | — | — | — | — |
| `routing-continuation-load-error` | — | — | — | — |
| `routing-continuation` | C1 | C1 | C1 | — |
| `routing-continuation-slots-loading` | C1 | C1 | C1 | — |
| `routing-continuation-slots-empty` | C1 | C1 | C1 | — |
| `routing-continuation-slots-error` | C1 | C1 | C1 | — |
| `routing-continuation-slots` | C1 | C1 | C1 | — |
| `routing-continuation-details` | C1 X2 | L C1 X2 / R C1 | C1 | — |
| `routing-continuation-invalid` | C1 X2 | L C1 / R C1 X2 | C1 | — |
| `routing-continuation-booking` | C1 X2 | L C1 X2 / R C1 | C1 | — |
| `routing-continuation-booking-error` | C1 X2 | C1 X2 | C1 | — |
| `routing-continuation-confirmation` | — | — | — | — |
| `routing-manager-off` | — | — | — | — |
| `routing-manager-list` | — | — | — | X2 |
| `routing-manager-team-list` | C1 | C1 | C1 | C1 X2 |
| `routing-manager-list-empty` | — | — | — | X2 |
| `routing-manager-list-loading` | — | — | — | X2 |
| `routing-manager-list-denied` | — | — | — | X2 |
| `routing-manager-list-error` | — | — | — | X2 |
| `routing-manager-new` | — | — | — | X2 |
| `routing-manager-creation-retry` | — | — | — | X2 |
| `routing-manager-edit` | — | — | — | X2 |
| `routing-manager-edit-loading` | — | — | — | X2 |
| `routing-manager-edit-denied` | — | — | — | X2 |
| `routing-manager-edit-error` | — | — | — | X2 |
| `routing-manager-edit-missing` | — | — | — | X2 |
| `routing-manager-context-changed` | — | — | — | X2 |
| `routing-manager-invalid` | — | — | — | X2 |
| `routing-manager-saving` | — | — | — | X2 |
| `routing-manager-saved` | — | — | — | X2 |
| `routing-manager-save-error` | — | — | — | X2 |
| `routing-manager-stale` | — | — | — | X2 |
| `routing-manager-archive-confirm` | — | — | — | X2 |
| `routing-manager-archiving` | — | — | — | X2 |
| `routing-manager-archive-error` | — | — | — | X2 |
| `routing-manager-rules` | C1 | C1 | C1 | C1 X2 |
| `routing-manager-rules-targets-loading` | C1 | C1 | C1 | C1 X2 |
| `routing-manager-rules-targets-denied` | C1 | C1 | C1 | C1 X2 |
| `routing-manager-rules-targets-error` | C1 | C1 | C1 | C1 X2 |
| `routing-manager-rules-targets-empty` | C1 | C1 | C1 | C1 X2 |
| `routing-manager-rules-fields-loading` | C1 | C1 | C1 | C1 X2 |
| `routing-manager-rules-fields-denied` | C1 | C1 | C1 | C1 X2 |
| `routing-manager-rules-fields-error` | C1 | C1 | C1 | C1 X2 |
| `routing-manager-rules-invalid-mapping` | C1 | C1 | C1 | C1 X2 |
| `routing-manager-publication-review` | C1 | C1 | C1 | C1 X2 |
| `routing-manager-publication-pending` | C1 | C1 | C1 | C1 X2 |
| `routing-manager-publication-published` | C1 | C1 | C1 | C1 X2 |
| `routing-manager-publication-disable` | C1 | C1 | C1 | C1 X2 |
| `routing-manager-publication-disabled` | C1 | C1 | C1 | C1 X2 |
| `routing-manager-publication-repair` | C1 | C1 | C1 | C1 X2 |
| `routing-manager-publication-conflict` | C1 | C1 | C1 | C1 X2 |
| `routing-manager-publication-denied` | C1 | C1 | C1 | C1 X2 |
| `routing-manager-publication-error` | C1 | C1 | C1 | C1 X2 |
| `workflows` | — | — | — | X2 |
| `team-workflows` | C1 | C1 | C1 | C1 X2 |
| `workflows-empty` | — | — | — | X2 |
| `workflows-loading` | — | — | — | X2 |
| `workflows-forbidden` | — | — | — | X2 |
| `workflows-error` | — | — | — | X2 |
| `workflows-enable-confirm` | — | — | — | X2 |
| `workflows-disable-confirm` | — | — | — | X2 |
| `workflows-delete-confirm` | — | — | — | X2 |
| `workflows-updating` | — | — | — | X2 |
| `workflows-enabled` | — | — | — | X2 |
| `workflows-disabled` | — | — | — | X2 |
| `workflows-deleted` | — | — | — | X2 |
| `workflows-stale` | — | — | — | X2 |
| `workflows-context-changed` | — | — | — | X2 |
| `workflows-unavailable` | — | — | — | X2 |
| `workflows-update-error` | — | — | — | X2 |
| `workflow-create` | — | — | — | X2 |
| `team-workflow-edit` | C1 | C1 | C1 | C1 X2 |
| `workflow-edit-built-in` | — | — | — | X2 |
| `workflow-edit-loading` | — | — | — | X2 |
| `workflow-edit-forbidden` | — | — | — | X2 |
| `workflow-edit-error` | — | — | — | X2 |
| `workflow-webhooks-loading` | — | — | — | X2 |
| `workflow-webhooks-empty` | — | — | — | X2 |
| `workflow-webhooks-forbidden` | — | — | — | X2 |
| `workflow-webhooks-error` | — | — | — | X2 |
| `workflow-preview-loading` | — | — | — | X2 |
| `workflow-preview` | — | — | — | X2 |
| `workflow-preview-fallback` | — | — | — | X2 |
| `workflow-preview-scope-mismatch` | — | — | — | X2 |
| `workflow-preview-condition-false` | — | — | — | X2 |
| `workflow-preview-error` | — | — | — | X2 |
| `workflow-save-pending` | — | — | — | X2 |
| `workflow-save-stale` | — | — | — | X2 |
| `workflow-save-context-changed` | — | — | — | X2 |
| `workflow-save-error` | — | — | — | X2 |
| `workflow-run-history` | — | — | — | X2 |
| `team-workflow-run-history` | C1 | C1 | C1 | C1 X2 |
| `workflow-run-history-empty` | — | — | — | X2 |
| `workflow-run-history-loading` | — | — | — | X2 |
| `workflow-run-history-error` | — | — | — | X2 |
| `workflow-run-history-forbidden` | — | — | — | X2 |
| `sso-providers` | C1 | C1 | C1 | C1 X2 |
| `sso-providers-empty` | C1 | C1 | C1 | C1 X2 |
| `sso-provider-create` | C1 | C1 | C1 | C1 X2 |
| `sso-provider-replace-secret` | C1 | C1 | C1 | C1 X2 |
| `sso-provider-retire` | C1 | C1 | C1 | C1 X2 |
| `sso-domains` | C1 | C1 | C1 | C1 X2 |
| `sso-domain-challenge` | C1 | C1 | C1 | C1 X2 |
| `sso-domain-retire` | C1 | C1 | C1 | C1 X2 |
| `sso-setup-loading` | C1 | C1 | C1 | C1 X2 |
| `sso-setup-forbidden` | C1 | C1 | C1 | C1 X2 |
| `sso-setup-error` | C1 | C1 | C1 | C1 X2 |
| `sso-setup-conflict` | C1 | C1 | C1 | C1 X2 |
| `sso-provider-enable` | C1 | C1 | C1 | C1 X2 |
| `sso-enforcement-recovery-required` | C1 | C1 | C1 | C1 X2 |
| `sso-enforcement-admission` | C1 | C1 | C1 | C1 X2 |
| `sso-enforcement-forbidden` | C1 | C1 | C1 | C1 X2 |
| `sso-enforcement-error` | C1 | C1 | C1 | C1 X2 |
| `sso-identity-retire` | C1 | C1 | C1 | C1 X2 |
| `sso-identity-retire-forbidden` | C1 | C1 | C1 | C1 X2 |
| `sso-identity-unavailable` | C1 | C1 | C1 | C1 X2 |
| `sso-proof-mailbox` | C1 | C1 | C1 | C1 X2 |
| `sso-proof-step-up` | C1 | C1 | C1 | C1 X2 |
| `sso-delegation-active` | C1 U3 | C1 U3 | C1 U3 | C1 X2 U3 |
| `sso-delegation-api-key` | C1 | C1 | C1 | C1 X2 |
| `sso-delegation-revoke` | C1 U3 | C1 U3 | C1 U3 | C1 X2 U3 |
| `sso-delegation-step-up` | C1 U3 | C1 U3 | C1 U3 | C1 X2 U3 |
| `sso-delegation-forbidden` | C1 U3 | C1 U3 | C1 U3 | C1 X2 U3 |
| `sso-sign-in` | — | — | — | — |
| `sso-mailbox-send` | — | — | — | — |
| `sso-mailbox-link` | — | — | — | — |
| `sso-mailbox-confirm` | — | — | — | — |
| `sso-mailbox-confirmed` | — | — | — | — |
| `sso-mailbox-paste-fallback` | — | — | — | — |
| `sso-mailbox-proven` | — | — | — | — |
| `sso-mailbox-outcome` | — | — | — | — |
| `sso-mailbox-stale` | — | — | — | — |
| `sso-member-settings` | C1 U1 | C1 U1 | C1 U1 | C1 X2 U1 |
| `sso-member-link` | C1 U1 | C1 U1 | C1 U1 | C1 X2 U1 |
| `sso-member-unlink` | C1 U1 | C1 U1 | C1 U1 | C1 X2 U1 |
| `sso-member-proof` | C1 U1 | C1 U1 | C1 U1 | C1 X2 U1 |
| `sso-member-authorization` | C1 U1 | C1 U1 | C1 U1 | C1 X2 U1 |
| `sso-member-confirm` | C1 U1 | C1 U1 | C1 U1 | C1 X2 U1 |
| `sso-member-stale` | C1 U1 | C1 U1 | C1 U1 | C1 X2 U1 |
| `sso-member-unavailable` | C1 U1 | C1 U1 | C1 U1 | C1 X2 U1 |
| `sso-member-loading` | C1 U1 | C1 U1 | C1 U1 | C1 X2 U1 |
| `sso-member-error` | C1 U1 | C1 U1 | C1 U1 | C1 X2 U1 |
| `sso-recovery-start` | C1 | C1 | C1 | C1 X2 |
| `sso-recovery-loading` | C1 | C1 | C1 | C1 X2 |
| `sso-recovery-forbidden` | C1 | C1 | C1 | C1 X2 |
| `sso-recovery-error` | C1 | C1 | C1 | C1 X2 |
| `sso-recovery-mailbox` | C1 | C1 | C1 | C1 X2 |
| `sso-recovery-repair` | C1 | C1 | C1 | C1 X2 |
| `sso-recovery-edit` | C1 | C1 | C1 | C1 X2 |
| `sso-recovery-test` | C1 | C1 | C1 | C1 X2 |
| `sso-recovery-nominate` | C1 U1 | C1 U1 | C1 U1 | C1 X2 U1 |
| `sso-recovery-nominated` | C1 U1 | C1 U1 | C1 U1 | C1 X2 U1 |
| `sso-recovery-accept` | C1 U1 | C1 U1 | C1 U1 | C1 X2 U1 |
| `sso-recovery-accepted` | C1 U1 | C1 U1 | C1 U1 | C1 X2 U1 |
| `sso-recovery-nomination-unavailable` | C1 U1 | C1 U1 | C1 U1 | C1 X2 U1 |
| `scim-mapping-loading` | C1 U1 | C1 U1 | C1 U1 | C1 X2 U1 |
| `scim-mapping-unavailable` | C1 U1 | C1 U1 | C1 U1 | C1 X2 U1 |
| `scim-mapping-load-error` | C1 U1 | C1 U1 | C1 U1 | C1 X2 U1 |
| `scim-mapping-empty` | C1 U2 | C1 U1 | C1 U1 | C1 X2 U1 |
| `scim-mapping-list` | C1 U2 | C1 U2 | C1 U2 | C1 X2 U2 |
| `scim-mapping-link-form` | C1 U1 | C1 U1 | C1 U1 | C1 X2 U1 |
| `scim-mapping-shared` | C1 U1 | C1 U1 | C1 U1 | C1 X2 U1 |
| `scim-mapping-link-review` | C1 U2 | C1 U2 | C1 U2 | C1 X2 U2 |
| `scim-mapping-unlink-review` | C1 U2 | C1 U2 | C1 U2 | C1 X2 U2 |
| `scim-mapping-mailbox-proof` | C1 U2 | C1 U2 | C1 U2 | C1 X2 U2 |
| `scim-mapping-sso-proof` | C1 U2 | C1 U2 | C1 U2 | C1 X2 U2 |
| `scim-mapping-approval` | C1 U2 | C1 U2 | C1 U2 | C1 X2 U2 |
| `scim-mapping-denial` | C1 U2 | C1 U2 | C1 U2 | C1 X2 U2 |
| `scim-mapping-applied` | C1 U2 | C1 U2 | C1 U2 | C1 X2 U2 |
| `webhooks-list` | C1 U1 | C1 U1 | C1 U1 | C1 X2 U1 |
| `webhooks-create` | U1 | U1 | U1 | X2 U1 |
| `webhooks-edit` | U1 | U1 | U1 | U1 |
| `webhooks-rotate-confirm` | U1 | U1 | U1 | U1 |
| `webhooks-delete-confirm` | U1 | U1 | U1 | U1 |
| `webhooks-secret` | U1 | U1 | U1 | U1 |
| `webhook-delivery-history` | U1 | U1 | U1 | U1 |
| `webhook-delivery-history-empty` | U1 | U1 | U1 | U1 |
| `webhook-delivery-history-invalid-cursor` | U1 | U1 | U1 | U1 |
| `host` | C1 U1 | C1 U1 | C1 U1 | C1 U1 |
| `booking` | C1 | C1 | C1 | — |
| `booking-form` | C1 X2 U1 | C1 U1 | C1 U1 | U1 |
| `booking-confirmation` | — | — | — | — |
| `booking-time-zone` | C1 X6 | C1 X5 | C1 X2 | — |
| `embedded-booking` | C1 | C1 | C1 | — |
| `team-booking` | C1 | C1 | C1 | — |
| `manage` | — | — | — | — |
| `manage-routing-answers` | — | — | — | — |
| `manage-reschedule` | — | — | — | — |
| `sign-in` | — | — | — | — |
| `oauth-consent` | U2 | U2 | U2 | U2 |
| `event-types` | C1 | C1 | — | C2 X2 |
| `admin-account-menu` | C1 X6 | C1 X6 | X3 | C2 X4 |
| `event-type-editor` | C2 | C1 | X2 | C2 X4 |
| `event-type-editor-expanded` | C2 | C1 | X2 | C2 X4 |
| `availability-editor` | — | — | — | X2 |
| `bookings` | X9 | X5 | L X5 / R X3 | X6 |
| `bookings-routing-export` | — | — | — | X2 |
| `booking-detail` | — | — | — | X2 |
| `booking-detail-routing-answers` | — | — | — | X2 |
| `team-bookings` | C1 X12 | C1 X10 | C1 X7 | C1 X11 |
| `team-booking-detail` | C1 | C1 | C2 X20 | L C1 X19 / R C1 X21 |
| `analytics` | — | — | — | X2 |
| `calendars` | U4 | U4 | U4 | X2 U4 |
| `conferences` | — | — | — | X2 |
| `api-keys` | U1 | U1 | U1 | X2 U1 |
| `admin-integrations` | X3 U1 | X3 U1 | X4 U1 | X2 U1 |
| `connected-apps` | — | — | — | X2 |
| `settings` | U1 | U1 | U1 | X2 U1 |
| `not-found` | — | — | — | — |
