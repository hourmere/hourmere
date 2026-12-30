import { isPublicTeamSlug } from '@hourmere/core/reserved'
import { useCallback } from 'react'
import { api, unwrap } from '../../api/client.ts'
import { type EventType, loadProfile, loadSchedules } from '../../api/resources.ts'
import { CopyButton } from '../../components/CopyButton.tsx'
import { useLoad } from '../../hooks.ts'
import { useI18n } from '../../i18n/runtime.tsx'
import { publicPagePath, publicTeamEventPath } from '../../paths.ts'
import { getEventType } from '../../public/api.ts'
import { type Me, useMe } from '../../session.tsx'
import { validSchedule } from '../availability/valid-default.ts'
import { useBookingLink } from '../booking-links.ts'
import { loadEventReadiness, teamReadinessBlocksSharing } from '../event-types/event-readiness.ts'

async function sharingPath(me: Me, event: EventType, signal: AbortSignal) {
  if (event.organizationId !== me.organization.id || !event.isActive || event.isHidden) return null

  if (event.ownerUserId === null) {
    const { slug, personal } = me.organization
    if (personal || !isPublicTeamSlug(slug)) return null
    // As in View and share, an unknown readiness summary is not a configuration failure.
    const [page, checks] = await Promise.all([
      getEventType(slug, event.slug, signal, true),
      loadEventReadiness(me, signal).catch(() => null),
    ])
    const item = checks?.get(event.id)
    if (
      page.team?.slug !== slug ||
      teamReadinessBlocksSharing(item) ||
      item?.enablement === 'disabled' ||
      (event.schedulingType === 'round_robin' &&
        (!event.roundRobinActive || item?.activation === 'inactive'))
    )
      return null
    return publicTeamEventPath(slug, event.slug)
  }

  if (event.ownerUserId !== me.user.id) return null
  const [profile, schedules] = await Promise.all([loadProfile(signal), loadSchedules(signal)])
  const effective = schedules.find((schedule) =>
    event.scheduleId ? schedule.id === event.scheduleId : schedule.isDefault,
  )
  if (!profile || !effective || !validSchedule(effective)) return null
  const page = await getEventType(profile.handle, event.slug, signal)
  return page.paymentAvailable === false ? null : publicPagePath(profile.handle, event.slug)
}

/** Recheck the saved event after cancellation, even when the booking included question labels. */
export function RebookingLink({ eventTypeId }: { eventTypeId: string }) {
  const { t } = useI18n()
  const me = useMe()
  const load = useCallback(
    async (signal: AbortSignal) => {
      const event = await unwrap(
        api.GET('/api/v1/event-types/{id}', {
          params: { path: { id: eventTypeId } },
          signal,
        }),
      )
      if (event.id !== eventTypeId) return null
      return { path: await sharingPath(me, event, signal), event }
    },
    [eventTypeId, me],
  )
  const [state] = useLoad(load)
  const saved = state.status === 'ready' ? state.data : null
  const { url, resolveText } = useBookingLink(saved?.path ?? null, saved?.event)
  if (!url) return null
  return (
    <p className="user-content">
      <CopyButton text={url} resolveText={resolveText} label={t('Copy booking link')} />{' '}
      <bdi className="mono" dir="ltr">
        {url}
      </bdi>
    </p>
  )
}
