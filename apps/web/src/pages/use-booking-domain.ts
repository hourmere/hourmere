import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { api, type Schemas, unwrap } from '../api/client.ts'
import { isEntitlementDenied, isOrganizationContextChanged, RequestError } from '../api/errors.ts'
import type { MessageKey } from '../i18n/translate.ts'

const path = '/api/v1/organizations/{organizationId}/booking-domain'
export type Domain = Schemas['BookingDomain']
export type Change =
  | { kind: 'connect'; name: string }
  | { kind: 'rotate' | 'disconnect'; domain: Domain }
type View =
  | { status: 'loading' | 'off' }
  | { status: 'unavailable'; error: unknown }
  | {
      status: 'ready'
      allowed: boolean
      domain: Domain | null
      proof?: string | undefined
      disconnected?: boolean
    }

function unavailable(error: unknown): View {
  return error instanceof RequestError && error.status === 404
    ? { status: 'off' }
    : { status: 'unavailable', error }
}

// The parent keys this view by account, space and grant. No proof goes into a
// loader cache, browser storage or history. Only a challenge response supplies it.
export function useBookingDomain(organizationId: string, grant: boolean | undefined) {
  const params = useMemo(
    () => ({
      path: { organizationId },
      header: { 'x-expected-organization-id': organizationId },
    }),
    [organizationId],
  )
  const [view, setView] = useState<View>({ status: 'loading' })
  const [notice, setNotice] = useState<MessageKey>()
  const [busy, setBusy] = useState(false)
  const read = useRef<AbortController | null>(null)
  const write = useRef<AbortController | null>(null)

  useLayoutEffect(
    () => () => {
      read.current?.abort()
      write.current?.abort()
    },
    [],
  )

  const inspect = useCallback(async () => {
    if (typeof grant !== 'boolean' || write.current || read.current) return
    const controller = new AbortController()
    read.current = controller
    const { signal } = controller
    try {
      const result = await unwrap(api.GET(path, { params, signal, cache: 'no-store' }))
      if (signal.aborted) return
      if (typeof result?.allowed !== 'boolean' || result.domain === undefined) {
        setView(unavailable(null))
        return
      }
      const { domain, allowed } = result
      setView((previous) => ({
        status: 'ready',
        domain,
        allowed: grant && allowed,
        proof:
          grant &&
          allowed &&
          domain &&
          previous.status === 'ready' &&
          previous.domain?.id === domain.id &&
          previous.domain.revision === domain.revision
            ? previous.proof
            : undefined,
      }))
    } catch (error) {
      if (!signal.aborted) setView(unavailable(error))
    } finally {
      if (read.current === controller) read.current = null
    }
  }, [grant, params])

  useEffect(() => {
    void inspect()
    return () => {
      read.current?.abort()
      read.current = null
    }
  }, [inspect])

  useEffect(() => {
    if (view.status !== 'ready') return
    const update = () => {
      if (!document.hidden) void inspect()
    }
    const timer = window.setInterval(update, 30_000)
    window.addEventListener('focus', update)
    document.addEventListener('visibilitychange', update)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', update)
      document.removeEventListener('visibilitychange', update)
    }
  }, [inspect, view.status])

  async function change(action: Change) {
    if (write.current || view.status !== 'ready' || (!view.allowed && action.kind !== 'disconnect'))
      return
    // A poll started before this write must never overwrite the returned revision.
    read.current?.abort()
    read.current = null
    const controller = new AbortController()
    write.current = controller
    const { signal } = controller
    setBusy(true)
    setNotice(undefined)
    try {
      if (action.kind === 'disconnect') {
        const query = { id: action.domain.id, expectedRevision: String(action.domain.revision) }
        await unwrap(api.DELETE(path, { params: { ...params, query }, signal }))
        if (signal.aborted) return
        setView({ status: 'ready', allowed: view.allowed, domain: null, disconnected: true })
      } else {
        const request =
          action.kind === 'connect'
            ? { name: action.name, expectedRevision: 0 as const }
            : { id: action.domain.id, expectedRevision: action.domain.revision }
        const { domain, txtValue } = await unwrap(
          api.POST(`${path}/challenges`, { params, body: request, signal }),
        )
        if (!signal.aborted) setView({ status: 'ready', allowed: true, domain, proof: txtValue })
      }
    } catch (error) {
      if (signal.aborted) return
      if (isOrganizationContextChanged(error)) {
        setView(unavailable(error))
      } else if (
        isEntitlementDenied(error) ||
        (error instanceof RequestError && error.status === 409)
      ) {
        // Discard any obsolete challenge and fetch the winning revision. Never replay a write.
        setView({ status: 'loading' })
        if (!isEntitlementDenied(error))
          setNotice(
            'The hostname may be held or the domain may have changed. Review the latest status before trying again.',
          )
        write.current = null
        await inspect()
      } else if (error instanceof RequestError && error.status === 400) {
        setNotice('Enter a valid, unreserved ASCII subdomain without a port or trailing dot.')
      } else if (error instanceof RequestError && error.status === 429) {
        setNotice(
          action.kind === 'disconnect'
            ? 'Too many requests. Wait a minute and try again.'
            : 'Too many requests. Try again later. Each space can request up to five TXT proofs per 24 hours.',
        )
      } else {
        setView(unavailable(error))
        if (!(error instanceof RequestError && error.status < 500))
          setNotice('Could not confirm the change. Refresh the status before trying again.')
      }
    } finally {
      if (!signal.aborted) {
        write.current = null
        setBusy(false)
      }
    }
  }

  function dismiss() {
    if (view.status === 'ready') setView({ ...view, proof: undefined })
  }

  return { view, notice, busy, inspect, change, dismiss, setNotice }
}
