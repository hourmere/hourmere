import { useCallback } from 'react'
import { api, unwrap } from '../api/client.ts'
import { useLoad } from '../hooks.ts'
import { useCurrentOrganization } from '../session.tsx'

/** Bind the displayed origins to the opening space even if another tab switches spaces. */
export function useEmbedConfiguration(organizationId: string) {
  const revision = useCurrentOrganization()?.entitlements?.revision
  // A restriction or clear can change both the displayed list and its actual maximum.
  // biome-ignore lint/correctness/useExhaustiveDependencies: refresh when the policy changes
  const load = useCallback(
    (signal: AbortSignal) =>
      unwrap(
        api.GET('/api/v1/instance/embed', {
          headers: { 'X-Expected-Organization-Id': organizationId },
          signal,
        }),
      ),
    [organizationId, revision],
  )
  return useLoad(load)
}
