import type { APIResponse, Route } from '@playwright/test'

// Docker lane turnover changes the host's network interfaces. Chromium can then
// cancel an in-flight module graph with ERR_NETWORK_CHANGED while still firing
// load for the document. Use Playwright's HTTP client for the fixture's bundles.
// Routing disables Chrome's cache, so retain immutable responses for this context.
export function createAuditAssets(origin: string) {
  const assets = new Map<string, APIResponse>()
  return async (route: Route, url: URL) => {
    if (
      url.origin !== origin ||
      !url.pathname.startsWith('/assets/') ||
      route.request().method() !== 'GET'
    )
      return false

    const key = url.href
    let response = assets.get(key)
    if (!response) {
      response = await route.fetch({ maxRedirects: 0, maxRetries: 0 })
      if (response.status() === 200 && response.headers()['cache-control']?.includes('immutable'))
        assets.set(key, response)
    }
    await route.fulfill({ response })
    return true
  }
}
