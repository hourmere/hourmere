// The product API and supported SSO authentication ceremonies, typed from server contracts.
// Run `npm run api:types` to regenerate the declarations after a contract change.
import createClient, { type Middleware } from 'openapi-fetch'
import { requestError } from './errors.ts'
import type { components, paths } from './schema.d.ts'

export type Schemas = components['schemas']

let unauthorizedHandler: () => void = () => {}

/**
 * Registers what happens when the server says nobody is signed in (401), e.g. a session
 * that expired while the app was open. Returns a function that unregisters it.
 */
export function onUnauthorized(handler: () => void): () => void {
  unauthorizedHandler = handler
  return () => {
    if (unauthorizedHandler === handler) unauthorizedHandler = () => {}
  }
}

export function notifyUnauthorized() {
  unauthorizedHandler()
}

let refreshEntitlements: (() => void) | undefined

export function onEntitlementDenied(handler: () => void) {
  refreshEntitlements = handler
  return () => {
    if (refreshEntitlements === handler) refreshEntitlements = undefined
  }
}

/** Both native membership writes and product requests can lose a grant mid-session. */
export async function checkEntitlementDenial(response: Response, signal?: AbortSignal) {
  if (response.status !== 403 || signal?.aborted || !refreshEntitlements) return
  const body = await response
    .clone()
    .json()
    .catch(() => null)
  if (!signal?.aborted && body?.error === 'entitlement_denied') refreshEntitlements?.()
}

const watchSession: Middleware = {
  onResponse({ request, response }) {
    if (response.status === 401 && !request.signal.aborted) notifyUnauthorized()
    // A failed discovery read must never trigger a refresh loop.
    if (new URL(request.url).pathname !== '/api/v1/me')
      return checkEntitlementDenial(response, request.signal)
  },
}

/**
 * `api.GET('/api/v1/me')` and so on: paths, parameters and bodies are checked against the
 * generated declarations. Requests are same-origin, so the session cookie goes along and writes
 * carry the app's Origin (the server's CSRF check).
 */
export const api = createClient<paths>({
  baseUrl: window.location.origin,
  // Looked up on every request rather than captured once, so tests can replace it.
  fetch: (request) => globalThis.fetch(request),
})
api.use(watchSession)

/** The data of a successful openapi-fetch call; throws a RequestError for an error status. */
export async function unwrap<T>(
  call: Promise<{ data?: T; error?: unknown; response: Response }>,
): Promise<T> {
  const { data, error, response } = await call
  if (!response.ok) throw requestError(response.status, error)
  return data as T
}
