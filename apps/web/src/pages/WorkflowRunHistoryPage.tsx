import { useCallback, useRef, useState } from 'react'
import { Link, useParams } from 'react-router'
import { useAdminTimePreferences } from '../admin-time-preferences.ts'
import { api, type Schemas, unwrap } from '../api/client.ts'
import { RequestError } from '../api/errors.ts'
import { EmptyState } from '../components/EmptyState.tsx'
import { PageHeader } from '../components/PageHeader.tsx'
import { PageSkeleton } from '../components/PageSkeleton.tsx'
import { RowFact } from '../components/RowFact.tsx'
import { useLoad, usePageTitle } from '../hooks.ts'
import { useI18n } from '../i18n/runtime.tsx'
import type { MessageKey } from '../i18n/translate.ts'
import { PATHS } from '../paths.ts'
import { useMe } from '../session.tsx'
import { useTeamManagementAccess } from '../team-management.tsx'
import { useTeamPagePermissions } from '../team-page-permissions.ts'
import { dateTimeFormatter } from '../time-preferences.ts'

type Run = Schemas['WorkflowRunHistoryEntry']

const triggers = {
  'booking.created': 'Booking created',
  'booking.cancelled': 'Booking canceled',
  'booking.rescheduled': 'Booking rescheduled',
  before_start: 'Before booking starts',
  after_end: 'After booking ends',
} as const satisfies Record<Run['trigger'], MessageKey>

const outcomes = {
  completed: 'Completed',
  retired: 'Retired',
  skipped: 'Skipped',
} as const satisfies Record<Run['outcome'], MessageKey>

const reasons = {
  condition_false: 'Workflow conditions did not match',
  existing_notification: 'An existing notification takes precedence',
  minimum_gap: 'Too little time before the scheduled run',
  offset_not_future: 'Scheduled time had already passed',
  expired: 'Run expired',
  budget_suppressed: 'Mail budget limit reached',
  render_limit: 'Email exceeded the size limit',
  workflow_disabled: 'Workflow was disabled',
  instance_disabled: 'Workflows were disabled on this instance',
} as const satisfies Record<NonNullable<Run['reason']>, MessageKey>

export default function WorkflowRunHistoryPage() {
  const { t } = useI18n()
  const me = useMe()
  const access = useTeamManagementAccess()
  const permissions = useTeamPagePermissions()
  const { id } = useParams()
  const { id: organizationId, personal } = me.organization
  const inSession = me.principal.kind === 'session'
  const canRead =
    permissions.status === 'ready'
      ? permissions.allows('workflows.read_runs')
      : inSession && (personal || (access.status === 'ready' && access.role !== null))
  const heading = useRef<HTMLHeadingElement>(null)
  usePageTitle('Run history')

  return (
    <>
      {canRead && (
        <p className="breadcrumb">
          <Link to={PATHS.workflows}>{t('Workflows')}</Link>
        </p>
      )}
      <PageHeader title={t('Run history')} headingRef={heading} />
      {canRead && id ? (
        <History
          key={JSON.stringify([me.user.id, organizationId, personal, id])}
          id={id}
          focusHeading={() => heading.current?.focus()}
        />
      ) : permissions.status === 'fixed' && inSession && access.status === 'loading' ? (
        <PageSkeleton label="Loading run history…" />
      ) : permissions.status === 'fixed' && inSession && access.status === 'error' ? (
        <LoadError retry={access.reload} />
      ) : (
        <Unavailable />
      )}
    </>
  )
}

function Unavailable() {
  const { t } = useI18n()
  return (
    <p className="alert alert-error" role="alert">
      {t('Run history is unavailable in this space.')}
    </p>
  )
}

function LoadError({ retry }: { retry: () => void }) {
  const { t } = useI18n()
  return (
    <div className="alert alert-error" role="alert">
      <p>{t('Could not load run history.')}</p>
      <button className="button button-small" type="button" onClick={retry}>
        {t('Try again')}
      </button>
    </div>
  )
}

function History({ id, focusHeading }: { id: string; focusHeading: () => void }) {
  const [cursors, setCursors] = useState<string[]>([])
  const [attempt, setAttempt] = useState(0)
  const cursor = cursors.at(-1)

  return (
    <HistoryPage
      key={JSON.stringify([cursor, attempt])}
      id={id}
      cursor={cursor}
      previous={
        cursors.length
          ? () => {
              setCursors(cursors.slice(0, -1))
              focusHeading()
            }
          : undefined
      }
      next={(nextCursor) => {
        setCursors([...cursors, nextCursor])
        focusHeading()
      }}
      retry={() => {
        setAttempt((value) => value + 1)
        focusHeading()
      }}
    />
  )
}

function HistoryPage({
  id,
  cursor,
  previous,
  next,
  retry,
}: {
  id: string
  cursor: string | undefined
  previous: (() => void) | undefined
  next: (cursor: string) => void
  retry: () => void
}) {
  const { t, formatLocale } = useI18n()
  const { clock } = useAdminTimePreferences()
  const load = useCallback(
    async (signal: AbortSignal) => {
      try {
        const page = await unwrap(
          api.GET('/api/v1/workflows/{id}/runs', {
            params: { path: { id }, query: { cursor } },
            signal,
            cache: 'no-store',
          }),
        )
        if (page.data.some((run) => run.workflowId !== id.toLowerCase())) return null
        return page
      } catch (error) {
        if (error instanceof RequestError && (error.status === 403 || error.status === 404))
          return null
        throw error
      }
    },
    [id, cursor],
  )
  const [page] = useLoad(load)
  if (page.status === 'loading') return <PageSkeleton label="Loading run history…" />
  if (page.status === 'error') return <LoadError retry={retry} />
  if (!page.data) return <Unavailable />

  const { data, nextCursor } = page.data
  const date = dateTimeFormatter(formatLocale, { dateStyle: 'medium', timeStyle: 'short' }, clock)
  const number = new Intl.NumberFormat(formatLocale)
  return (
    <>
      {data.length ? (
        <ul
          className="row-list"
          // biome-ignore lint/a11y/noRedundantRoles: Safari drops list semantics without markers.
          role="list"
          aria-label={t('Run history')}
        >
          {data.map((run, index) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: history has no row IDs and this list is remounted for each page.
            <li key={index} className="row">
              <div className="row-body">
                <div className="row-title">
                  <span className="row-name">
                    {t(
                      Object.hasOwn(triggers, run.trigger)
                        ? triggers[run.trigger]
                        : 'Unknown trigger',
                    )}
                  </span>
                  <span className={run.outcome === 'completed' ? 'badge badge-success' : 'badge'}>
                    <span className="visually-hidden">{`${t('Outcome')} `}</span>
                    {t(Object.hasOwn(outcomes, run.outcome) ? outcomes[run.outcome] : 'Unknown')}
                  </span>
                </div>
                <div className="row-meta row-meta-wrap">
                  {run.reason !== null && (
                    <RowFact label={t('Reason')} className="row-long">
                      <span>
                        {t(Object.hasOwn(reasons, run.reason) ? reasons[run.reason] : 'Unknown')}
                      </span>
                    </RowFact>
                  )}
                  <RowFact label={t('Scheduled for')} showLabel>
                    <time dateTime={run.dueAt}>{date.format(new Date(run.dueAt))}</time>
                  </RowFact>
                  <RowFact label={t('Finished at')} showLabel>
                    <time dateTime={run.finishedAt}>{date.format(new Date(run.finishedAt))}</time>
                  </RowFact>
                  <RowFact label={t('Workflow revision')} showLabel>
                    {number.format(run.revision)}
                  </RowFact>
                </div>
                <div className="row-meta row-meta-wrap">
                  <RowFact label={t('Sent')} showLabel>
                    {number.format(run.sent)}
                  </RowFact>
                  <RowFact label={t('Rejected')} showLabel>
                    {number.format(run.rejected)}
                  </RowFact>
                  <RowFact label={t('Send outcome unknown')} showLabel>
                    {number.format(run.deliveryUnknown)}
                  </RowFact>
                  <RowFact label={t('Recipients skipped')} showLabel>
                    {number.format(run.skipped)}
                  </RowFact>
                </div>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState title={t('No finished runs yet.')} />
      )}
      {(previous || nextCursor !== null) && (
        <nav className="form-actions" aria-label={t('Run history pages')}>
          <button className="button" type="button" onClick={previous} disabled={!previous}>
            {t('Previous page')}
          </button>
          <button
            className="button"
            type="button"
            disabled={nextCursor === null}
            onClick={() => nextCursor !== null && next(nextCursor)}
          >
            {t('Next page')}
          </button>
        </nav>
      )}
    </>
  )
}
