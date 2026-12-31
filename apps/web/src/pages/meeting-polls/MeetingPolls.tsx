import { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { useAdminTimePreferences } from '../../admin-time-preferences.ts'
import { api, type Schemas, unwrap } from '../../api/client.ts'
import { RequestError } from '../../api/errors.ts'
import { EmptyState } from '../../components/EmptyState.tsx'
import { PageHeader } from '../../components/PageHeader.tsx'
import { PageSkeleton } from '../../components/PageSkeleton.tsx'
import { EntitlementHint, useEntitlementDenied } from '../../EntitlementHint.tsx'
import { zoned } from '../../format.ts'
import { useLoad, usePageTitle } from '../../hooks.ts'
import { useI18n } from '../../i18n/runtime.tsx'
import { meetingPollPath, PATHS } from '../../paths.ts'
import { useMe } from '../../session.tsx'
import { POLL_STATUS } from './poll-results-api.ts'

export function MeetingPollsPage() {
  const me = useMe()
  return <MeetingPollList key={me.organization.id} organizationId={me.organization.id} />
}

function MeetingPollList({ organizationId }: { organizationId: string }) {
  const { t } = useI18n()
  const [cursors, setCursors] = useState<string[]>([])
  const [canManage, setCanManage] = useState(false)
  const denied = useEntitlementDenied(['booking.polls'])
  const pageStart = useRef<HTMLDivElement>(null)
  const after = cursors.at(-1)
  usePageTitle('Meeting polls')

  function moveTo(next: string[]) {
    setCursors(next)
    pageStart.current?.focus()
  }

  return (
    <>
      <div ref={pageStart} tabIndex={-1}>
        <PageHeader title={t('Meeting polls')}>
          {canManage && !denied && (
            <Link className="button button-primary" to={PATHS.newMeetingPoll}>
              {t('Create meeting poll')}
            </Link>
          )}
        </PageHeader>
      </div>
      <MeetingPollListPage
        key={after ?? ''}
        organizationId={organizationId}
        after={after}
        onAccess={setCanManage}
        previous={cursors.length ? () => moveTo(cursors.slice(0, -1)) : undefined}
        next={(cursor) => moveTo([...cursors, cursor])}
      />
    </>
  )
}

function MeetingPollListPage({
  organizationId,
  after,
  onAccess,
  previous,
  next,
}: {
  organizationId: string
  after: string | undefined
  /** Whether the server let this member manage the polls, known once a page has loaded. */
  onAccess: (allowed: boolean) => void
  previous: (() => void) | undefined
  next: (cursor: string) => void
}) {
  const { formatLocale, t } = useI18n()
  const { clock } = useAdminTimePreferences()
  const load = useCallback(
    async (signal: AbortSignal): Promise<Schemas['MeetingPollHostPage'] | 'forbidden'> => {
      try {
        const result = await unwrap(
          api.GET('/api/v1/meeting-polls', {
            params: { query: after === undefined ? {} : { after } },
            signal,
            cache: 'no-store',
          }),
        )
        if (result.data.some((poll) => poll.organizationId !== organizationId))
          throw new RequestError(409, 'organization_context_changed', '')
        return result
      } catch (error) {
        if (error instanceof RequestError && error.status === 403) return 'forbidden'
        throw error
      }
    },
    [after, organizationId],
  )
  const [state, reload] = useLoad(load)
  const allowed = state.status === 'ready' ? state.data !== 'forbidden' : undefined
  useLayoutEffect(() => {
    if (allowed !== undefined) onAccess(allowed)
  }, [allowed, onAccess])

  if (state.status === 'loading') return <PageSkeleton label="Loading meeting polls…" />
  if (state.status === 'error')
    return (
      <div className="alert alert-error" role="alert">
        <p>{t('Could not load meeting polls.')}</p>
        <button className="button button-small" type="button" onClick={reload}>
          {t('Try again')}
        </button>
      </div>
    )
  if (state.data === 'forbidden')
    return (
      <p className="alert alert-error" role="alert">
        {t('Only team owners and admins can manage meeting polls in this space.')}
      </p>
    )

  const { data, nextAfter } = state.data
  return (
    <>
      <EntitlementHint keys={['booking.polls']} />
      {data.length ? (
        <ul
          className="row-list"
          // biome-ignore lint/a11y/noRedundantRoles: Safari drops list semantics without markers.
          role="list"
          aria-label={t('Meeting polls')}
        >
          {data.map((poll) => {
            const format = zoned(poll.displayTimeZone, formatLocale, clock)
            return (
              <li className="row" key={poll.id}>
                <div className="row-body">
                  <div className="row-title">
                    <Link
                      className="row-name user-content"
                      to={meetingPollPath(poll.id, organizationId)}
                    >
                      <bdi>{poll.title}</bdi>
                    </Link>
                    <span className={poll.status === 'open' ? 'badge badge-success' : 'badge'}>
                      {t(POLL_STATUS[poll.status] ?? 'Unknown')}
                    </span>
                  </div>
                  <div className="row-meta row-meta-wrap">
                    <span className="row-long">
                      {t('Voting deadline: {deadline} ({timeZone})', {
                        deadline: format.dateTime(poll.deadlineAt),
                        timeZone: format.timeZone,
                      })}
                    </span>
                  </div>
                </div>
              </li>
            )
          })}
        </ul>
      ) : (
        <EmptyState title={t('No meeting polls yet.')} />
      )}
      {(previous || nextAfter) && (
        <nav className="form-actions" aria-label={t('Meeting poll pages')}>
          <button className="button" type="button" onClick={previous} disabled={!previous}>
            {t('Previous page')}
          </button>
          <button
            className="button"
            type="button"
            onClick={() => nextAfter && next(nextAfter)}
            disabled={!nextAfter}
          >
            {t('Next page')}
          </button>
        </nav>
      )}
    </>
  )
}
