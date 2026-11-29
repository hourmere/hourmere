# Admin app installation and update acceptance

Verified on 2026-11-28 in headless Chrome 158.0.8127.38 with Playwright 1.64.1.
The baseline was `a9433822e`. Both builds used the production Vite configuration with
PWA support enabled and were served by Hourmere's production server against an isolated
PostgreSQL database with synthetic data. Chromium used a fresh persistent profile on
a loopback origin, which it recognized as a secure context.

## Results

| Check | Observation |
| --- | --- |
| Install metadata | `/app/manifest.webmanifest` returned 200 with `application/manifest+json` and `Cache-Control: no-cache`. Chromium parsed the manifest without errors and resolved the ID, start URL and scope to `/app/` on the test origin. The app has a name, standalone display and no preferred native application. All four manifest icons returned PNGs and decoded at their declared dimensions (192 × 192 and 512 × 512, each with regular and maskable variants). The 180 × 180 Apple touch icon also loaded and decoded. Chromium's `Page.getInstallabilityErrors` returned an empty list. |
| Worker registration | `/app/sw.js` returned 200 as JavaScript with `Cache-Control: no-cache` and `Service-Worker-Allowed: /app/`. The browser registered it with scope `/app/` and `updateViaCache: none`. A's worker activated during the first visit. The reloaded document was controlled. |
| Update | After the deploy switched to B, the first ordinary reload returned B's HTML, loaded and executed its changed hashed entry, and showed the signed-in event types page. The response set included B's entry and zero requests for A's replaced entry or failed asset responses. The real `/api/v1/me` response came from the network with 200 and `no-store`. Chromium discovered the new worker during normal navigation. B reached the waiting state while A still had an open tab. The next ordinary admin reload activated B and left only B's shell cache. The open A tab kept its original document. The app uses manual reload to pick up updates and has no update prompt. |
| Offline after update | An offline full navigation to `/app/event-types` returned the English and Simplified Chinese offline notice and its stylesheet from the worker. The admin screen and seeded event data were absent. Reconnecting restored the signed-in app. |
| Sign out | The account menu's **Sign out** returned 200 and took the page to sign-in. The browser session cookie disappeared and `/api/v1/me` returned 401. Cache Storage still matched B's static precache list, with no account or API entries, and the saved language and visitor time zone remained available. An offline admin navigation still showed the static notice. |
| Public booking and embed | The seeded personal and team booking pages and an actual inline booking frame opened from a separate fixture origin rendered successfully with no controller or manifest. The document navigations and the public widget script bypassed the worker. |

## Reproduce the checks

1. Use the [browser fixture setup](../CONTRIBUTING.md#browser-tests) with the web-only
   [production server fixture](../tools/e2e/fixtures.ts) and a throwaway database. Build A
   with `VITE_PWA_ENABLED=true npm run build --workspace @hourmere/web -- --outDir <absolute-A>`.
   Temporarily add `document.documentElement.dataset.pwaAcceptanceBuild = 'B'` to
   `apps/web/src/main.tsx` and build again to a separate absolute directory for B.
   Restore the source file. Point `HOURMERE_E2E_WEB_DIST` at a symlink to A so the same
   server and browser origin can serve B after an atomic symlink swap. Compare the two
   `index.html` entry paths and the cache names in `app/sw.js`.
2. Allow service workers in Playwright and launch a fresh persistent Chrome profile.
   Use `app.auditSignIn(true)` for a genuine cookie-backed fixture session. Open
   `/app/`, wait for the worker to activate, and reload into a controlled document.
   Check the manifest and worker responses, decode the PNGs in the page, and query
   [the Chromium CDP diagnostics](https://chromedevtools.github.io/devtools-protocol/tot/Page/)
   with `Page.getAppManifest` and `Page.getInstallabilityErrors`. Playwright's default
   incognito context returns `in-incognito` for the installability check.
3. Keep a second A tab open, swap the symlink to B, and reload the first tab normally.
   Inspect the HTML, resource responses, B marker and live session response. Wait for the
   B worker to reach `registration.waiting`, then reload again and check Cache Storage
   for removal of the A cache. Keep Chromium's normal HTTP cache enabled and let the
   browser discover the worker without forcing an update. The fixture routes requests
   by default, so call `context.unrouteAll({ behavior: 'wait' })` to enable HTTP caching.
   Use the Chrome launch argument `--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1`
   to restrict hostname resolution to the loopback fixture.
4. Open `app.personalPath`, `app.teamPath` and the inline iframe at `app.parentUrl`
   in separate documents in the same profile. Check `navigator.serviceWorker.controller`
   and Playwright's `response.fromServiceWorker()` for the scope assertions. Use
   Playwright's offline mode for a full admin navigation, reconnect and sign out through
   the UI, then check the session, preferences and static cache and repeat the offline
   navigation.

## Device checks

The manifest and browser diagnostics cover the technical parts of
[Lighthouse-style Chrome installability](https://web.dev/articles/install-criteria).
Browser-chrome promotion and engagement heuristics, installation through native UI,
home-screen appearance, standalone launch and sign-in on real iOS and Android remain
device checks. The loopback run also leaves production HTTPS and reverse-proxy behavior
unverified. See the [installation guide](../apps/site/src/content/docs/docs/install-app.md)
for the supported flows and iOS cookie behavior.
