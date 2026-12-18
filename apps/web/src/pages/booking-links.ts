import { useCallback, useEffect, useRef, useState } from 'react'
import { useOutletContext } from 'react-router'
import { api, unwrap } from '../api/client.ts'
import type { AppShellContext } from '../components/AppShell.tsx'

/** The signed-in shell only runs on main. Older servers may omit instance discovery fields. */
export function useBookingLinkConfig() {
  const instance = useOutletContext<AppShellContext | null>()?.bookingLinks
  return {
    main: instance?.publicUrl ? new URL(instance.publicUrl).origin : window.location.origin,
    enabled: instance?.customDomainsEnabled === true,
  }
}

export function openBookingUrl(main: string, path: string, eventTypeId: string) {
  return `${main}/booking/open${path}?${new URLSearchParams({ eventTypeId })}`
}

/** Ask for one saved event and purpose. A failed refresh never reuses a prior alias. */
export async function resolveBookingUrl(
  main: string,
  path: string,
  eventTypeId: string,
  purpose: 'share' | 'slot',
  signal?: AbortSignal,
) {
  try {
    const { url } = await unwrap(
      api.GET('/api/v1/booking-link', {
        params: { query: { path, eventTypeId, purpose } },
        cache: 'no-store',
        credentials: 'omit',
        signal,
      }),
    )
    const target = new URL(url)
    if (target.protocol === 'https:' && url === target.origin + path) return url
  } catch {
    // Main is permanent even during a domain policy outage.
  }
  return main + path
}

/** Displayed links refresh on focus. Copy and navigation always resolve at use time. */
export function useBookingLink(
  path: string | null,
  event: { id: string; updatedAt: string } | undefined,
  display = true,
) {
  const { main, enabled } = useBookingLinkConfig()
  const eventId = event?.id
  const identity = JSON.stringify([main, path, eventId, event?.updatedAt])
  const [shown, setShown] = useState<{ identity: string; url: string }>()
  const latest = useRef(0)
  const refresh = useCallback(async () => {
    if (!path || !eventId) throw new Error('missing_booking_link')
    const request = ++latest.current
    const url = await resolveBookingUrl(main, path, eventId, 'share')
    if (request !== latest.current) throw new Error('obsolete_booking_link')
    if (display) setShown({ identity, url })
    return url
  }, [main, path, eventId, identity, display])

  const dynamic = enabled && path && eventId
  useEffect(() => {
    const update = () => void refresh().catch(() => {})
    if (dynamic && display) {
      update()
      window.addEventListener('focus', update)
    }
    return () => {
      latest.current++
      window.removeEventListener('focus', update)
    }
  }, [dynamic, display, refresh])

  const canonical = path ? main + path : null
  return {
    url: dynamic && shown?.identity === identity ? shown.url : canonical,
    href: dynamic ? openBookingUrl(main, path, eventId) : (canonical ?? undefined),
    resolveText: dynamic ? refresh : undefined,
  }
}
