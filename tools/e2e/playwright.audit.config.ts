import { defineConfig } from '@playwright/test'
import { desktopAndMobileAuditProjects } from './audit-projects.ts'
import type { FixtureOptions } from './fixtures.ts'
import functional from './playwright.config.ts'

const suite = process.env.HOURMERE_UI_SUITE ?? 'layout'
if (!['layout', 'a11y', 'visual', 'cross-engine', 'pseudo-layout'].includes(suite)) {
  throw new Error('Unknown UI measurement suite')
}
// Playwright ignores undefined project overrides when merging use options.
// Remove Chrome at the parent level before selecting WebKit or Firefox.
const portableUse = { ...functional.use }
delete portableUse.channel

export default defineConfig<FixtureOptions>({
  ...functional,
  use: {
    ...(suite === 'cross-engine' ? portableUse : functional.use),
    uiAudit: suite !== 'cross-engine',
    actionTimeout: 10_000,
    navigationTimeout: 15_000,
  },
  testIgnore: [],
  grep: suite === 'cross-engine' ? /(?:^|\s)@cross-engine(?:\s|$)/ : undefined,
  // The host-copy regression checks paste from the system clipboard across engines.
  // Serialize this lane so another browser cannot replace its clipboard mid-assertion.
  workers: suite === 'cross-engine' ? 1 : functional.workers,
  // Test titles are static. Keep individual durations in CI logs for shard tuning.
  reporter: ['layout', 'a11y', 'pseudo-layout'].includes(suite) ? 'list' : functional.reporter,
  testMatch:
    suite === 'cross-engine'
      ? [
          '**/booking.spec.ts',
          '**/cross-engine.spec.ts',
          '**/host-slot-picker.spec.ts',
          '**/keycloak-oidc.spec.ts',
          '**/languages.spec.ts',
          '**/personal-setup.spec.ts',
          '**/round-robin.spec.ts',
          '**/routing-forms.spec.ts',
          '**/team-settings.spec.ts',
        ]
      : suite === 'pseudo-layout'
        ? ['**/pseudo-layout.spec.ts', '**/pseudo-layout-*.spec.ts']
        : `**/${suite}.spec.ts`,
  // Layout groups the booking-only locale with US English. Axe batches registry
  // states so they have time to finish within the same deadline.
  timeout: ['layout', 'a11y'].includes(suite) ? 480_000 : 120_000,
  // Preserve only masked visual comparisons, never traces, video or failure DOM.
  preserveOutput: suite === 'visual' ? 'failures-only' : 'never',
  outputDir: `../../temp/ui-${suite}-results`,
  snapshotPathTemplate: '{testDir}/../snapshots/{projectName}/{arg}{ext}',
  expect: {
    ...functional.expect,
    toHaveScreenshot: { animations: 'disabled', caret: 'hide' },
  },
  projects:
    suite === 'cross-engine'
      ? [
          {
            name: 'webkit-desktop',
            use: {
              browserName: 'webkit',
              viewport: { width: 1280, height: 720 },
            },
          },
          {
            name: 'firefox-desktop',
            use: {
              browserName: 'firefox',
              viewport: { width: 1280, height: 720 },
            },
          },
        ]
      : suite === 'layout' || suite === 'pseudo-layout'
        ? [{ name: suite, use: { viewport: { width: 1280, height: 720 } } }]
        : desktopAndMobileAuditProjects,
})
