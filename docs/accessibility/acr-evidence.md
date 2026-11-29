# Hourmere accessibility conformance evidence

**DRAFT — NOT PUBLISHED.** Evidence snapshot dated November 28, 2026. See the [draft accessibility statement][statement].

The scope is Hourmere's admin web app, public booking pages, inline and popup booking widget, and website and documentation. The target is [WCAG 2.2 Level AA][wcag]. The table follows the three-column structure of [ITI's VPAT 2.5 WCAG edition][vpat]. It is a working evidence inventory for owner review. Product-wide conformance remains undetermined.

## Evidence and rating rules

- **Supports** requires sufficient evidence that the criterion is met across the applicable scope. **Partially Supports** records a specific failure alongside evidence of support elsewhere. **Does Not Support** requires evidence that most applicable functionality fails. **Not Applicable** requires evidence that the criterion does not apply. **Not Evaluated** means the available evidence is insufficient to rate the criterion across the scope. This draft uses that last status at Levels A and AA to keep incomplete assessments visible.
- The checked-in tests are from `main` at `67480c675742e1a185a061ab0270539edcb45c38`. An earlier main UI checks run at `6207cf0b7651a8c68791efbf50f4c3686c0a00a1` recorded 2,172 axe scans and 17,376 layout reports, with zero blocking findings. Axe recorded `color-contrast` and `label-content-name-mismatch` as incomplete in sampled states. Counts are scans and measurements of test states. The scanner runs axe rules tagged for WCAG 2.0 and 2.1 A/AA and WCAG 2.2 AA and gates unexcepted serious and critical findings and scan/report errors. The website has separate geometry and browser accessibility-role tests. [UI checks run][ui] · [Axe suite][axe-spec] · [Scanner and severity filter][axe] · [Page registry][registry] · [Website tests][site]
- The recorded desktop run passed 24 instances across Firefox and Playwright WebKit, 12 per engine. The mobile menu, chart interactions, pseudo-language audit and schedule-editor contrast scan also have separate PR evidence. Those links describe the versions tested. [Desktop results][cross] · [Mobile menu PR][menu-pr] · [Chart PR][chart-pr] · [Pseudo-language results][pseudo] · [Schedule-editor scan][contrast]
- Physical mobile devices, iOS Safari and real VoiceOver, NVDA and TalkBack sessions are pending. The schedule editor has one contrast candidate to review. Chart contrast in light and dark themes also needs manual verification.

## Level A

| Criterion | Conformance level | Remarks and evidence |
| --- | --- | --- |
| 1.1.1 Non-text Content | Not Evaluated | The axe canary verifies detection of a missing image alternative. The analytics test verifies hidden SVG plots with daily values in a named table. Alternative quality and coverage across surfaces remain open. [Axe suite][axe-spec] · [Analytics component test][analytics] |
| 1.2.1 Audio-only and Video-only (Prerecorded) | Not Evaluated | No media inventory or alternative-content test is recorded. |
| 1.2.2 Captions (Prerecorded) | Not Evaluated | No prerecorded caption review is recorded. |
| 1.2.3 Audio Description or Media Alternative (Prerecorded) | Not Evaluated | No prerecorded audio description or equivalent-content review is recorded. |
| 1.3.1 Info and Relationships | Not Evaluated | Tests assert row and column headers for analytics, accessible documentation table headers at 320 CSS px, and associations between error text and invalid fields. [Analytics component test][analytics] · [Site layout test][site] · [Event type form tests][event-types] |
| 1.3.2 Meaningful Sequence | Not Evaluated | Layout checks geometry. The reading order of rearranged content needs separate review, including the embed and responsive website tables. [Layout suite][layout] · [Site layout test][site] |
| 1.3.3 Sensory Characteristics | Not Evaluated | No criterion-specific review of instructions across the four surfaces is recorded. |
| 1.4.1 Use of Color | Not Evaluated | Chart totals and daily values have text equivalents. The wider use of color alone to communicate meaning remains unassessed. [Analytics component test][analytics] |
| 1.4.2 Audio Control | Not Evaluated | No autoplaying audio inventory or control test is recorded. |
| 2.1.1 Keyboard | Not Evaluated | Tests exercise the admin skip link, the booking calendar and embed popup. Separate PR tests exercise the mobile menu and daily chart navigation with a keyboard. Coverage remains task-specific. [Skip link][skip] · [Booking calendar][booking] · [Embed tests][embed] · [Mobile menu tests][menu] · [Chart tests][chart-browser] |
| 2.1.2 No Keyboard Trap | Not Evaluated | Tests close the embed modal with Escape and restore opener focus. The PR mobile-menu test checks Escape for the disclosure. Keyboard exit needs review across remaining widgets and embedded contexts. [Embed tests][embed] · [Desktop results][cross] · [Mobile menu tests][menu] |
| 2.1.4 Character Key Shortcuts | Not Evaluated | No inventory or remapping review for single-character shortcuts is recorded. |
| 2.2.1 Timing Adjustable | Not Evaluated | No criterion-specific timing assessment is recorded. |
| 2.2.2 Pause, Stop, Hide | Not Evaluated | No inventory or review of moving, blinking, scrolling or auto-updating content is recorded. |
| 2.3.1 Three Flashes or Below Threshold | Not Evaluated | No flashing-content review is recorded. |
| 2.4.1 Bypass Blocks | Not Evaluated | The native first Tab reaches the admin skip link and Enter focuses main content on the event types page. [Skip-link browser test][skip] |
| 2.4.2 Page Titled | Not Evaluated | The invitation flow asserts the document title. The accuracy of titles across all routes and states remains unassessed. [Invitation acceptance test][invitation] |
| 2.4.3 Focus Order | Not Evaluated | Tests verify focus return from the embedded modal and the booking calendar's keyboard sequence. The mobile-menu PR tests focus entering the menu and moving to the destination after navigation. [Embed tests][embed] · [Booking calendar][booking] · [Mobile menu tests][menu] |
| 2.4.4 Link Purpose (In Context) | Not Evaluated | The mobile-menu PR checks named navigation links. A contextual review of link purpose across surfaces is still needed. [Mobile menu tests][menu] |
| 2.5.1 Pointer Gestures | Not Evaluated | No criterion-specific review of multipoint or path-based gestures and alternatives is recorded. |
| 2.5.2 Pointer Cancellation | Not Evaluated | No down-event, abort or undo assessment for pointer actions is recorded. |
| 2.5.3 Label in Name | Not Evaluated | The historical main axe run left `label-content-name-mismatch` for manual review. A schedule-editor PR test checks the rule for selected controls. [UI checks run][ui] · [Schedule-editor test][schedule] |
| 2.5.4 Motion Actuation | Not Evaluated | No assessment of device- or user-motion actuation is recorded. |
| 3.1.1 Language of Page | Not Evaluated | App and public layout tests check `document.documentElement.lang` after selecting languages. The static site base template declares English. Rendered coverage across website templates and all states remains incomplete. [App language test][app] · [Public layout test][public-layout] · [Site base template][site-base] |
| 3.2.1 On Focus | Not Evaluated | Focus behavior is tested for individual controls. No scope-wide assessment of context changes triggered by focus is recorded. [Skip link][skip] · [Booking calendar][booking] |
| 3.2.2 On Input | Not Evaluated | No criterion-specific assessment of unexpected context changes when entering values is recorded. |
| 3.2.6 Consistent Help | Not Evaluated | The site footer exposes contact links. Consistency of help across applicable sets of pages remains unassessed. [Site footer][footer] |
| 3.3.1 Error Identification | Not Evaluated | Tests check text feedback and programmatic associations for invalid admin fields and public booking guest errors. [Event type form tests][event-types] · [Public booking tests][booking] |
| 3.3.2 Labels or Instructions | Not Evaluated | Sampled admin and booking form tests query named fields and check field hints and required states. A full forms inventory remains open. [Event type form tests][event-types] · [Routing continuation test][routing] |
| 3.3.7 Redundant Entry | Not Evaluated | The routed booking test verifies that the follow-on form prefills the submitted name, email and topic and still allows editing. Other multistep tasks remain unassessed. [Routing continuation test][routing] |
| 4.1.2 Name, Role, Value | Not Evaluated | Tests verify named modal controls, calendar control semantics and the PR mobile disclosure's expanded state. Browser and component checks cover selected controls. [Embed tests][embed] · [Booking calendar][booking] · [Mobile menu tests][menu] |

## Level AA

| Criterion | Conformance level | Remarks and evidence |
| --- | --- | --- |
| 1.2.4 Captions (Live) | Not Evaluated | No live-media inventory or caption review is recorded. |
| 1.2.5 Audio Description (Prerecorded) | Not Evaluated | No review of prerecorded video audio descriptions is recorded. |
| 1.3.4 Orientation | Not Evaluated | Layout tests include portrait and landscape-shaped viewports. Physical-device rotation and the full set of tasks in both orientations remain unverified. [Viewport definitions][measure] · [Layout suite][layout] |
| 1.3.5 Identify Input Purpose | Partially Supports | The ordinary booking form identifies personal fields with `name`, `email` and `tel` autocomplete tokens. The public routing continuation's name and email fields both declare `autocomplete="off"` and expose no equivalent machine-readable purpose. The regression test asserts that configuration. [Booking form source][booking-form] · [Routing continuation test][routing] · [Criterion interpretation][input-purpose] |
| 1.4.3 Contrast (Minimum) | Not Evaluated | The historical run had incomplete `color-contrast` checks. The schedule-editor PR reports one contrast candidate pending manual review. Text in charts and other unresolved states still needs review. [UI checks run][ui] · [Schedule-editor scan][contrast] · [Chart PR][chart-pr] |
| 1.4.4 Resize Text | Not Evaluated | CSS viewport and long-string checks provide layout evidence. A 200% text-resize assessment remains open. [Layout suite][layout] · [Pseudo-language results][pseudo] |
| 1.4.5 Images of Text | Not Evaluated | No criterion-specific inventory of images of text and their exceptions is recorded. |
| 1.4.10 Reflow | Not Evaluated | Automated geometry includes 320 CSS px and documentation tables. The pseudo-language PR recorded clipping and overlap candidates even after overflow fixes. The effect on content and control access needs review. [Layout suite][layout] · [Site layout test][site] · [Pseudo-language results][pseudo] |
| 1.4.11 Non-text Contrast | Not Evaluated | The chart PR records sampled axe scans. Manual contrast checks for chart marks, controls and their relevant states remain open. [Chart PR][chart-pr] · [Chart interaction tests][chart-browser] |
| 1.4.12 Text Spacing | Not Evaluated | No test imposing the criterion's spacing overrides is recorded. The pseudo-language run changes copy length and direction. [Pseudo-language results][pseudo] |
| 1.4.13 Content on Hover or Focus | Not Evaluated | The chart PR tests a matching pointer and keyboard readout and an Escape path to the table link. Dismissal, hoverability and persistence across applicable content remain unassessed. [Chart interaction tests][chart-browser] |
| 2.4.5 Multiple Ways | Not Evaluated | No criterion-specific review of alternative ways to locate pages is recorded. |
| 2.4.6 Headings and Labels | Not Evaluated | Sampled tests use named form controls and report headings. Descriptiveness across all in-scope content needs review. [Event type form tests][event-types] · [Analytics component test][analytics] |
| 2.4.7 Focus Visible | Not Evaluated | The space-switcher browser test checks a solid focus outline. Overall visibility across themes, widgets and surfaces remains unassessed. [Space-switcher test][space] |
| 2.4.11 Focus Not Obscured (Minimum) | Not Evaluated | Layout tests use keyboard traversal and hit-testing to find obscured or offscreen focus. The mobile-menu PR includes specific focus geometry tests. Coverage applies to the sampled controls and states. [Layout measurement][measure] · [Mobile menu tests][menu] |
| 2.5.7 Dragging Movements | Not Evaluated | The event-type editor test verifies button-based question reordering. A criterion-specific inventory of dragging interactions and alternatives remains open. [Event type editor tests][event-types] |
| 2.5.8 Target Size (Minimum) | Not Evaluated | Layout checks approximate 24 CSS px sizing or spacing for sampled controls. The mobile-menu PR also checks 44 CSS px menu targets. Complete target and exception coverage remains open. [Layout measurement][measure] · [Mobile menu tests][menu] |
| 3.1.2 Language of Parts | Not Evaluated | Tests verify language attributes for language picker entries and the embedded popup. Mixed-language phrases across other surfaces remain unassessed. [Public layout test][public-layout] · [Embed tests][embed] |
| 3.2.3 Consistent Navigation | Not Evaluated | The admin shell and mobile-menu tests check navigation paths. Consistent relative order across applicable sets of pages remains unassessed. [Admin shell tests][shell] · [Mobile menu tests][menu] |
| 3.2.4 Consistent Identification | Not Evaluated | No scope-wide review of identification of repeated functionality is recorded. |
| 3.3.3 Error Suggestion | Not Evaluated | The event-type editor checks correction instructions in its validation summary and field errors. Coverage across other error paths remains open. [Event type form tests][event-types] |
| 3.3.4 Error Prevention (Legal, Financial, Data) | Not Evaluated | The attendee flow tests cancellation through a management form. Complete review, confirmation or reversal coverage for applicable submissions remains unassessed. [Booking browser tests][booking-browser] · [Desktop results][cross] |
| 3.3.8 Accessible Authentication (Minimum) | Not Evaluated | Desktop tests cover synthetic password and email-link sign-in. Cognitive tests, available alternatives and support across sign-in, recovery and configured identity providers remain unassessed. [Desktop results][cross] |
| 4.1.3 Status Messages | Not Evaluated | Tests check embed error alerts and the chart PR's polite live-region markup. Actual screen-reader delivery and coverage across other status messages remain open. [Embed tests][embed] · [Chart interaction tests][chart-browser] |

[statement]: statement-draft.md
[wcag]: https://www.w3.org/TR/WCAG22/
[vpat]: https://www.itic.org/voluntary-product-accessibility-template-vpat/
[ui]: https://github.com/hourmere/hourmere/actions/runs/45855099146
[axe-spec]: ../../tools/e2e/specs/a11y.spec.ts
[axe]: ../../tools/e2e/a11y.ts
[registry]: ../../tools/e2e/audit-pages.ts
[layout]: ../../tools/e2e/specs/layout.spec.ts
[measure]: ../../tools/e2e/layout.ts
[site]: ../../tools/e2e/specs/site-layout.spec.ts
[cross]: ../cross-engine-results.md
[skip]: ../../tools/e2e/specs/accessibility.spec.ts
[space]: ../../tools/e2e/specs/space-switcher.spec.ts
[booking]: ../../apps/web/src/public/BookingPage.test.tsx
[booking-form]: ../../apps/web/src/public/BookingForm.tsx
[booking-browser]: ../../tools/e2e/specs/booking.spec.ts
[embed]: ../../apps/web/src/embed/widget.test.ts
[analytics]: ../../apps/web/src/pages/Analytics.test.tsx
[event-types]: ../../apps/web/src/pages/event-types/EventTypes.test.tsx
[invitation]: ../../apps/web/src/pages/AcceptInvitation.test.tsx
[app]: ../../apps/web/src/App.test.tsx
[public-layout]: ../../apps/web/src/public/PublicLayout.test.tsx
[site-base]: ../../apps/site/src/layouts/Base.astro
[footer]: ../../apps/site/src/components/SiteFooter.astro
[routing]: ../../apps/web/src/public/RoutingContinuationPage.test.tsx
[input-purpose]: https://www.w3.org/WAI/WCAG22/Understanding/identify-input-purpose.html
[shell]: ../../apps/web/src/components/AppShell.test.tsx
[menu-pr]: https://github.com/hourmere/hourmere/pull/662
[menu]: https://github.com/hourmere/hourmere/blob/1718c534a637d17fef2b84635be9521e14a27459/tools/e2e/specs/admin-mobile-menu.spec.ts
[chart-pr]: https://github.com/hourmere/hourmere/pull/664
[chart-browser]: https://github.com/hourmere/hourmere/blob/225a5b9341aaef4c3aad6761cf4ef440c8ba3ef0/tools/e2e/specs/analytics.spec.ts
[pseudo]: https://github.com/hourmere/hourmere/blob/c4746afc8f1c28ad49929b571577c1de3d531480/docs/pseudo-localisation-results.md
[contrast]: https://github.com/hourmere/hourmere/pull/668
[schedule]: https://github.com/hourmere/hourmere/blob/2a218f57a2b73020689f3ba37b7b472a0e5cf1eb/tools/e2e/specs/availability-polish.spec.ts
