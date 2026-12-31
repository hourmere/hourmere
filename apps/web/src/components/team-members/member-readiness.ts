import { useEffect, useState } from 'react'
import type { ListedOrganizationMember } from '../../api/auth.ts'
import { api, type Schemas, unwrap } from '../../api/client.ts'
import { isOrganizationContextChanged, RequestError } from '../../api/errors.ts'

type MemberReadinessRow = Schemas['MemberReadinessPage']['members'][number]
export type MemberHealth = MemberReadinessRow['health']
export type ManagedMembership = NonNullable<MemberReadinessRow['managedMembership']>
type State =
  | { status: 'loading' | 'error' | 'unavailable' }
  | {
      status: 'ready'
      data: Map<string, MemberHealth>
      managedMemberships: Map<string, ManagedMembership>
    }

/** How long the check may take before it counts as failed, which offers to try again. */
export const READINESS_LIMIT_MS = 15_000

export function useMemberReadiness(
  organizationId: string,
  currentUserId: string | undefined,
  role: string | null,
  members: Pick<ListedOrganizationMember, 'id'>[],
  effectiveReadiness?: boolean,
) {
  const canRead = effectiveReadiness ?? Boolean(role)
  const memberIds = members
    .map((member) => member.id)
    .sort()
    .join(',')
  const [version, setVersion] = useState(0)
  const context = `${organizationId}:${currentUserId}:${role}:${canRead}:${memberIds}:${version}`
  const [result, setResult] = useState<{ context: string; state: State }>()
  useEffect(() => {
    if (!currentUserId || !canRead || !memberIds) return
    let controller: AbortController | undefined
    let refreshTimer: ReturnType<typeof setTimeout> | undefined
    let limit: ReturnType<typeof setTimeout> | undefined
    const load = () => {
      controller?.abort()
      clearTimeout(limit)
      const current = new AbortController()
      controller = current
      const { signal } = current
      setResult({ context, state: { status: 'loading' } })
      // A request that never answers must not leave the page checking for ever.
      limit = setTimeout(() => {
        if (signal.aborted) return
        current.abort()
        setResult({ context, state: { status: 'error' } })
      }, READINESS_LIMIT_MS)
      unwrap(
        api.GET('/api/v1/teams/{teamId}/member-readiness', {
          params: {
            path: { teamId: organizationId },
            query: { memberIds },
            header: { 'x-expected-organization-id': organizationId },
          },
          signal,
        }),
      ).then(
        (page) => {
          if (signal.aborted) return
          clearTimeout(limit)
          if (page.organizationId !== organizationId) {
            setResult({ context, state: { status: 'unavailable' } })
            return
          }
          const requested = new Set(memberIds.split(','))
          const data = new Map<string, MemberHealth>()
          const managedMemberships = new Map<string, ManagedMembership>()
          for (const member of page.members) {
            if (!requested.has(member.memberId)) continue
            // Keep only coarse health fields, even if the response gains private detail.
            data.set(member.memberId, {
              defaultSchedule: member.health.defaultSchedule,
              selectedCalendars: member.health.selectedCalendars,
              conferenceAccounts: member.health.conferenceAccounts,
              ...(member.health.microsoftTeams && { microsoftTeams: member.health.microsoftTeams }),
            })
            if (Array.isArray(member.managedMembership?.blockers)) {
              managedMemberships.set(member.memberId, member.managedMembership)
            }
          }
          setResult({ context, state: { status: 'ready', data, managedMemberships } })
        },
        (error: unknown) => {
          if (signal.aborted) return
          clearTimeout(limit)
          setResult({
            context,
            state: {
              status:
                (error instanceof RequestError && error.status === 403) ||
                isOrganizationContextChanged(error)
                  ? 'unavailable'
                  : 'error',
            },
          })
        },
      )
    }
    const refresh = () => {
      // Returning to a tab commonly fires both visibility and focus before the next paint.
      controller?.abort()
      setResult({ context, state: { status: 'loading' } })
      clearTimeout(refreshTimer)
      refreshTimer = setTimeout(load, 30)
    }
    const visible = () => {
      if (document.visibilityState === 'visible') refresh()
    }
    load()
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', visible)
    return () => {
      controller?.abort()
      clearTimeout(refreshTimer)
      clearTimeout(limit)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', visible)
    }
  }, [organizationId, currentUserId, canRead, memberIds, context])
  const state: State = result?.context === context ? result.state : { status: 'loading' }
  return [state, () => setVersion((value) => value + 1)] as const
}
