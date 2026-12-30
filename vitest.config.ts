import { existsSync } from 'node:fs'
import { configDefaults, defineConfig } from 'vitest/config'

// Same .env as `npm run dev`, so database tests run locally instead of being skipped.
if (existsSync('.env')) process.loadEnvFile('.env')

// Hosted CI must pass twice (pull request and merge queue). It retries a failed test once, as
// the merge gate re-runs a failed file; Vitest lists it under "Flaky Tests" in the job summary.
const retry = process.env.GITHUB_ACTIONS === 'true' ? 1 : 0

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'node',
          retry,
          // One migrated template per run; database fixtures copy it (see the file).
          globalSetup: ['scripts/test-database-global-setup.ts'],
          setupFiles: [
            'scripts/test-clock-setup.ts',
            'scripts/test-database-setup.ts',
            'scripts/test-pool-order-setup.ts',
          ],
          include: [
            'apps/*/src/**/*.test.{ts,tsx}',
            'packages/*/src/**/*.test.ts',
            'scripts/**/*.test.ts',
            'tools/calendar-reply-email-worker/test/**/*.test.ts',
            'tools/cli/src/**/*.test.ts',
            'tools/n8n-nodes-hourmere/contract.test.ts',
            'tools/zapier-hourmere/test/contract.test.ts',
          ],
          exclude: [...configDefaults.exclude, 'apps/web/**'],
        },
      },
      {
        // The web app's components, rendered in a simulated browser (jsdom).
        test: {
          name: 'web',
          retry,
          include: ['apps/web/src/**/*.test.{ts,tsx}'],
          environment: 'jsdom',
          // Layout assertions need the real stylesheet instead of Vitest's empty CSS mock.
          css: {
            include: [
              /\/apps\/web\/src\/(styles|public\/public|pages\/team-bookings\/team-bookings)\.css\?raw$/,
            ],
          },
          setupFiles: ['scripts/test-clock-setup.ts', 'apps/web/src/test/setup.ts'],
        },
      },
    ],
  },
})
