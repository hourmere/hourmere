import type { CalDavCredentials } from './caldav-credentials.ts'
import { icloudShardOriginPattern } from './caldav-icloud.ts'
import {
  CalDavError,
  type CalDavPrivateTarget,
  type CalDavTransport,
  calDavCredentialScope,
  calDavUrl,
  redactCalDavRequest,
  sendCalDav,
} from './caldav-transport.ts'
import { children, type Element, first, parse, properties } from './caldav-xml.ts'

const DAV = 'DAV:'
const CAL = 'urn:ietf:params:xml:ns:caldav'
const APPLE = 'http://apple.com/ns/ical/'
export interface CalDavCalendar {
  url: string
  displayName: string | null
  color: string | null
  supportsEvents: boolean
  canWrite: boolean
}
export interface CalDavDiscoveryResult {
  principalUrl: string
  calendarHomeUrl: string
  icloudShardOrigin?: string
  calendars: CalDavCalendar[]
}
export interface CalDavDiscoveryClient {
  discover(credentials: CalDavCredentials, signal?: AbortSignal): Promise<CalDavDiscoveryResult>
}
/** Pure orchestration with injected transport. No persistence, logging, busy reads or writes. */
export function createCalDavDiscovery(
  transport: CalDavTransport = sendCalDav,
  options: {
    privateTargets?: readonly CalDavPrivateTarget[]
    /** Operator/provider trust configuration; never derived from an untrusted response. */
    allowedOrigins?: readonly string[]
  } = {},
): CalDavDiscoveryClient {
  const configuredTargets = (options.privateTargets ?? []).map((target) =>
    Object.freeze({ ...target }),
  )
  const configuredOrigins = [...(options.allowedOrigins ?? [])]
  return {
    async discover(credentials, outerSignal) {
      const { server, icloud, origins, privateTargets } = calDavCredentialScope(
        credentials,
        configuredTargets,
        configuredOrigins,
      )
      let icloudShardOrigin = icloud?.shardOrigin
      const signal = AbortSignal.any([
        ...(outerSignal ? [outerSignal] : []),
        AbortSignal.timeout(30_000),
      ])
      if (
        !credentials.username ||
        credentials.username.includes(':') ||
        !credentials.password ||
        credentials.username.length > 1024 ||
        credentials.password.length > 8192 ||
        !credentials.username.isWellFormed() ||
        !credentials.password.isWellFormed() ||
        // biome-ignore lint/suspicious/noControlCharactersInRegex: reject Basic credential controls
        /[\u0000-\u001f\u007f-\u009f]/.test(credentials.username + credentials.password)
      )
        throw new CalDavError('unauthorized')
      const authorization = `Basic ${Buffer.from(`${credentials.username}:${credentials.password}`).toString('base64')}`
      function resolve(value: string, base: string, forRequest = false): string {
        if (!value.isWellFormed() || /[\s\\]/.test(value))
          throw new CalDavError('destination_refused')
        let url: string
        try {
          url = calDavUrl(new URL(value, base).href, privateTargets)
        } catch {
          throw new CalDavError('destination_refused')
        }
        const origin = new URL(url).origin
        if (!origins.has(origin)) {
          if (!forRequest || !icloud || icloudShardOrigin || !icloudShardOriginPattern.test(origin))
            throw new CalDavError('destination_refused')
          // The outbound transport still checks public DNS and pins TLS before sending credentials.
          icloudShardOrigin = origin
          origins.add(origin)
        }
        return url
      }
      async function propfind(
        start: string,
        depth: '0' | '1',
      ): Promise<{ root: Element; url: string }> {
        let url = start
        for (let redirects = 0; redirects <= 3; redirects++) {
          if (signal.aborted) throw new CalDavError('timeout')
          // Bound injected transports too; cancellation is also passed to the adapter.
          const response = await new Promise<Awaited<ReturnType<CalDavTransport>>>(
            (resolveResponse, reject) => {
              const abort = () => reject(new CalDavError('timeout'))
              signal.addEventListener('abort', abort, { once: true })
              Promise.resolve()
                .then(() =>
                  transport(
                    redactCalDavRequest({
                      url,
                      depth,
                      authorization,
                      privateTargets,
                      signal,
                      body: '<?xml version="1.0"?><d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:a="http://apple.com/ns/ical/"><d:prop><d:current-user-principal/><c:calendar-home-set/><d:resourcetype/><d:displayname/><a:calendar-color/><d:current-user-privilege-set/><c:supported-calendar-component-set/></d:prop></d:propfind>',
                    }),
                  ),
                )
                .then(resolveResponse, (error: unknown) =>
                  reject(
                    error instanceof CalDavError ? error : new CalDavError('transport_failed'),
                  ),
                )
                .finally(() => signal.removeEventListener('abort', abort))
            },
          )
          if (
            [301, 302, 307, 308].includes(response.status) &&
            response.location &&
            redirects < 3
          ) {
            url = resolve(response.location, url, true)
            continue
          }
          if (response.status !== 207)
            throw new CalDavError(
              response.status === 401
                ? 'unauthorized'
                : response.status === 403
                  ? 'forbidden'
                  : response.status === 429
                    ? 'rate_limited'
                    : 'unavailable',
            )
          return { root: parse(response.body), url }
        }
        throw new CalDavError('invalid_response')
      }
      function href(root: Element, base: string, uri: string, name: string): string {
        const responses = children(root, DAV, 'response').map((response) => {
          const target = first(response, DAV, 'href')?.text.trim()
          if (!target) throw new CalDavError('invalid_response')
          const url = resolve(target, base)
          if (new URL(url).origin !== new URL(base).origin)
            throw new CalDavError('destination_refused')
          return { response, url }
        })
        const selected =
          responses.find(({ url }) => url === base || url === `${base}/` || `${url}/` === base) ??
          (responses.length === 1 ? responses[0] : undefined)
        if (!selected) throw new CalDavError('invalid_response')
        const values = properties(selected.response).filter((p) => p.uri === uri && p.name === name)
        const value = values.flatMap((p) => children(p, DAV, 'href'))[0]?.text.trim()
        if (!value) throw new CalDavError('invalid_response')
        // RFC 4918 section 8.3 resolves relative references against the request URI.
        return resolve(value, base, true)
      }
      // Explicit DAV paths are preserved; origin-only inputs use RFC 6764 discovery.
      const initial =
        new URL(server).pathname === '/' ? new URL('/.well-known/caldav', server).href : server
      const entry = await propfind(initial, '0')
      const principalUrl = href(entry.root, entry.url, DAV, 'current-user-principal')
      const principal = await propfind(principalUrl, '0')
      const calendarHomeUrl = href(principal.root, principal.url, CAL, 'calendar-home-set')
      const home = await propfind(calendarHomeUrl, '1')
      const calendars: CalDavCalendar[] = []
      for (const response of children(home.root, DAV, 'response')) {
        const props = properties(response)
        const prop = (uri: string, name: string) =>
          props.find((p) => p.uri === uri && p.name === name)
        const resource = prop(DAV, 'resourcetype')
        if (!resource || !first(resource, CAL, 'calendar')) continue
        const target = first(response, DAV, 'href')?.text.trim()
        if (!target) throw new CalDavError('invalid_response')
        const privileges = prop(DAV, 'current-user-privilege-set')
        const components = prop(CAL, 'supported-calendar-component-set')
        const color = prop(APPLE, 'calendar-color')?.text.trim() ?? ''
        calendars.push({
          url: resolve(target, home.url),
          displayName: prop(DAV, 'displayname')?.text.trim() || null,
          color: /^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i.test(color) ? color.toUpperCase() : null,
          // RFC 4791 section 5.2.3: an absent component set accepts every component.
          supportsEvents:
            !components ||
            components.children.some(
              (n) => n.uri === CAL && n.name === 'comp' && n.attributes.name === 'VEVENT',
            ),
          canWrite: Boolean(
            privileges &&
              children(privileges, DAV, 'privilege').some(
                (p) =>
                  first(p, DAV, 'write') ||
                  first(p, DAV, 'all') ||
                  first(p, DAV, 'write-content') ||
                  first(p, DAV, 'bind'),
              ),
          ),
        })
        if (calendars.length > 256) throw new CalDavError('invalid_response')
      }
      return {
        principalUrl,
        calendarHomeUrl,
        calendars,
        ...(icloudShardOrigin ? { icloudShardOrigin } : {}),
      }
    },
  }
}
