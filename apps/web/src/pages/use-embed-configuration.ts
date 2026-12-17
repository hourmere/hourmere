import { useCallback } from 'react'
import { api, unwrap } from '../api/client.ts'
import { useLoad } from '../hooks.ts'

/** Bind the displayed origins to the opening space even if another tab switches spaces. */
export function useEmbedConfiguration(organizationId: string) {
  const load = useCallback(
    (signal: AbortSignal) =>
      unwrap(
        api.GET('/api/v1/instance/embed', {
          headers: { 'X-Expected-Organization-Id': organizationId },
          signal,
        }),
      ),
    [organizationId],
  )
  return useLoad(load)
}
