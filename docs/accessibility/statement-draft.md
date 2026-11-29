# Hourmere accessibility statement

**DRAFT — NOT PUBLISHED.** Prepared on November 28, 2026, for owner review.

This statement covers the Hourmere admin web app, public booking pages, the booking widget (inline and popup), and the Hourmere website, including its documentation. Our goal is to meet [WCAG 2.2 Level AA][wcag]. The evidence so far covers selected pages, states and tasks. An overall conformance determination is pending.

## What we tested

- We used Chrome and axe to scan selected admin, public booking and embedded booking states with synthetic data. Layout tests measured overflow, touch target spacing and whether keyboard focus was obscured at widths from 320 to 3840 CSS pixels, in light and dark themes and in US English, Simplified Chinese and selected UK English booking states. The linked CI run recorded zero blocking axe findings and flagged text contrast and visible-label matching for manual review. Separate site tests checked narrow documentation tables, accessible table headers and code-copy controls. [UI checks run][ui] · [Website tests][site]
- Automated browser and component tests checked the admin skip link, keyboard navigation in the booking calendar, focus return after closing the embedded popup, and accessible table headers for exact daily chart values. A desktop run passed 24 test instances across Firefox and Playwright WebKit, including booking, attendee management and the embedded widget. [Cross-engine results][cross] · [Criterion evidence][acr]
- Separate development branches tested the admin mobile menu with keyboard input and emulated touch, and the chart controls with arrow keys, a live-region message and a link to the daily table. A pseudo-language audit exercised expanded and right-to-left text at four widths. These results apply to the tested branches. [Mobile menu][menu] · [Charts][charts] · [Pseudo-language audit][pseudo]

## Known limitations and pending checks

- The follow-on booking form in the routing flow shows name and email labels and asks the browser to leave autocomplete off for those fields. The pseudo-language audit also flagged examples for triage, including clipped text in a collapsed booking description and text behind the open time-zone panel. Those geometry findings need review in context. [Routing form test][routing] · [Pseudo-language findings][pseudo]
- A schedule-editor scan left one contrast candidate for manual review. Chart contrast in light and dark themes also remains to be checked manually. [Schedule-editor scan][contrast] · [Chart tests][charts]
- We still need to test with VoiceOver, NVDA and TalkBack, and on physical mobile devices, including Safari on an iPhone or iPad. The automated tests check focus, accessible names and live-region markup. Real screen-reader announcements and device behavior remain unverified.

## Report an accessibility problem

Email [support@hourmere.com](mailto:support@hourmere.com). If you can, include the page or task, what you tried, what happened, and the browser, device and assistive technology you used. Omit private booking details and personal data. [Existing support address][contact]

[wcag]: https://www.w3.org/TR/WCAG22/
[ui]: https://github.com/hourmere/hourmere/actions/runs/45855099146
[site]: ../../tools/e2e/specs/site-layout.spec.ts
[cross]: ../cross-engine-results.md
[acr]: acr-evidence.md
[menu]: https://github.com/hourmere/hourmere/pull/662
[charts]: https://github.com/hourmere/hourmere/pull/664
[pseudo]: https://github.com/hourmere/hourmere/blob/c4746afc8f1c28ad49929b571577c1de3d531480/docs/pseudo-localisation-results.md
[routing]: ../../apps/web/src/public/RoutingContinuationPage.test.tsx
[contrast]: https://github.com/hourmere/hourmere/pull/668
[contact]: ../../apps/site/src/components/SiteFooter.astro
