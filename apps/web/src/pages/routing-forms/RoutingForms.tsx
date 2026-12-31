import { type ReactNode, useCallback, useLayoutEffect, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router'
import { isOrganizationContextChanged, RequestError } from '../../api/errors.ts'
import { EmptyState } from '../../components/EmptyState.tsx'
import { OrganizationContextConflict } from '../../components/OrganizationContextConflict.tsx'
import { PageHeader } from '../../components/PageHeader.tsx'
import { PageSkeleton } from '../../components/PageSkeleton.tsx'
import { EntitlementHint } from '../../EntitlementHint.tsx'
import { useLoad, usePageTitle } from '../../hooks.ts'
import { useI18n } from '../../i18n/runtime.tsx'
import { PATHS, routingFormPath } from '../../paths.ts'
import { useMe } from '../../session.tsx'
import { useTeamManagementAccess } from '../../team-management.tsx'
import { routingFormPermissions, useTeamPagePermissions } from '../../team-page-permissions.ts'
import { RoutingFormEditor } from './RoutingFormEditor.tsx'
import { getRoutingForm, listRoutingForms } from './routing-form-api.ts'

const formId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

export function RoutingFormsPage() {
  const { t } = useI18n()
  const me = useMe()
  const permissions = useTeamPagePermissions()
  const createOnly =
    permissions.status === 'ready' &&
    permissions.allows(routingFormPermissions.create) &&
    !permissions.allows(routingFormPermissions.read)
  const [listed, setListed] = useState(false)
  const canCreate =
    createOnly ||
    (listed &&
      (permissions.status === 'fixed' || permissions.allows(routingFormPermissions.create)))
  usePageTitle('Routing forms')
  return (
    <>
      <PageHeader title={t('Routing forms')}>
        {canCreate && (
          <Link to={PATHS.newRoutingForm} className="button button-primary">
            {t('New routing form')}
          </Link>
        )}
      </PageHeader>
      <EntitlementHint keys={['routing.forms', 'routing.unarchived', 'routing.total']} />
      {!createOnly && (
        <RoutingAccess operation={routingFormPermissions.read} list>
          <RoutingFormList
            key={`${me.user.id}:${me.organization.id}`}
            organizationId={me.organization.id}
            onListed={setListed}
          />
        </RoutingAccess>
      )}
    </>
  )
}

export function NewRoutingFormPage() {
  const { t } = useI18n()
  const me = useMe()
  usePageTitle('New routing form')
  return (
    <div data-testid="routing-form-new">
      <BackToList />
      <PageHeader title={t('New routing form')} />
      <EntitlementHint keys={['routing.forms', 'routing.unarchived', 'routing.total']} />
      <RoutingAccess operation={routingFormPermissions.create}>
        <RoutingFormEditor
          key={`${me.user.id}:${me.organization.id}`}
          organizationId={me.organization.id}
          personalOwnerId={me.organization.personal ? me.user.id : null}
        />
      </RoutingAccess>
    </div>
  )
}

export function EditRoutingFormPage() {
  const { t } = useI18n()
  const me = useMe()
  const permissions = useTeamPagePermissions()
  const { id = '' } = useParams()
  const [query] = useSearchParams()
  const spaces = query.getAll('organizationId')
  const organizationId = me.organization.id
  const title =
    permissions.status === 'fixed' || permissions.allows(routingFormPermissions.update)
      ? 'Edit routing form'
      : 'Details'
  usePageTitle(title)
  return (
    <>
      <BackToList />
      <PageHeader title={t(title)} />
      <EntitlementHint
        keys={['routing.forms', 'routing.versionsPerForm', 'routing.liveReceiptsPerForm']}
      />
      <RoutingAccess operation={routingFormPermissions.read}>
        {formId.test(id) &&
        (spaces.length === 0 || (spaces.length === 1 && spaces[0] === organizationId)) ? (
          <RoutingFormEdit
            key={`${me.user.id}:${organizationId}:${id}`}
            id={id}
            organizationId={organizationId}
            personalOwnerId={me.organization.personal ? me.user.id : null}
          />
        ) : (
          <UnavailableForm />
        )}
      </RoutingAccess>
    </>
  )
}

function BackToList() {
  const { t } = useI18n()
  return (
    <p className="breadcrumb">
      <Link to={PATHS.routingForms}>{t('Back to routing forms')}</Link>
    </p>
  )
}

function RoutingAccess({
  operation,
  list = false,
  children,
}: {
  operation: typeof routingFormPermissions.read | typeof routingFormPermissions.create
  list?: boolean
  children: ReactNode
}) {
  const { t } = useI18n()
  const me = useMe()
  const access = useTeamManagementAccess()
  const permissions = useTeamPagePermissions()
  if (me.principal.kind !== 'session')
    return (
      <Denied list={list}>{t('Use a browser session without an Authorization header.')}</Denied>
    )
  if (me.organization.personal) return children
  if (permissions.status === 'ready')
    return permissions.allows(operation) ? (
      children
    ) : (
      <Denied list={list}>{t("You don't have permission to do that.")}</Denied>
    )
  if (access.status === 'loading') return <Loading list={list} />
  if (access.status === 'error') return <LoadError list={list} retry={access.reload} />
  if (!access.role)
    return (
      <Denied list={list}>
        {t('Only team owners and admins can manage routing forms in this space.')}
      </Denied>
    )
  return children
}

function Loading({ list }: { list: boolean }) {
  return (
    <div data-testid={list ? 'routing-forms-loading' : 'routing-form-loading'}>
      <PageSkeleton label={list ? 'Loading routing forms…' : 'Loading routing form…'} />
    </div>
  )
}

function Denied({ list, children }: { list: boolean; children: ReactNode }) {
  return (
    <p
      className="alert alert-error"
      role="alert"
      data-testid={list ? 'routing-forms-denied' : 'routing-form-denied'}
    >
      {children}
    </p>
  )
}

function LoadError({ list, retry }: { list: boolean; retry: () => void }) {
  const { t } = useI18n()
  return (
    <div
      className="alert alert-error"
      role="alert"
      data-testid={list ? 'routing-forms-error' : 'routing-form-error'}
    >
      <p>{list ? t('Could not load routing forms.') : t('Could not load this routing form.')}</p>
      <button type="button" className="button button-small" onClick={retry}>
        {t('Try again')}
      </button>
    </div>
  )
}

function UnavailableForm() {
  const { t } = useI18n()
  return <p data-testid="routing-form-missing">{t('This routing form is unavailable.')}</p>
}

function loadResult<T>(request: Promise<T>) {
  return request.then(
    (value) => ({ value }) as const,
    (error: unknown) => {
      if (error instanceof RequestError) return { error } as const
      throw error
    },
  )
}

function RoutingFormList({
  organizationId,
  onListed,
}: {
  organizationId: string
  /** Whether the list is on the page; a refused or failed read offers no new form either. */
  onListed: (listed: boolean) => void
}) {
  const { t } = useI18n()
  const load = useCallback(
    (signal: AbortSignal) => loadResult(listRoutingForms(organizationId, signal)),
    [organizationId],
  )
  const [state, retry] = useLoad(load)
  const listed = state.status === 'ready' && !('error' in state.data)
  useLayoutEffect(() => {
    onListed(listed)
    return () => onListed(false)
  }, [listed, onListed])
  if (state.status === 'loading') return <Loading list />
  if (state.status === 'error') return <LoadError list retry={retry} />
  if ('error' in state.data) return <LoadFailure list error={state.data.error} retry={retry} />

  const { data } = state.data.value
  return (
    <>
      {data.length ? (
        <ul
          className="row-list"
          // biome-ignore lint/a11y/noRedundantRoles: Safari drops list semantics without markers.
          role="list"
          aria-label={t('Routing forms')}
          data-testid="routing-forms-list"
        >
          {data.map((form) => (
            <li className="row" key={form.id}>
              <div className="row-body">
                <div className="row-title">
                  <Link
                    className="row-name user-content"
                    to={routingFormPath(form.id, organizationId)}
                  >
                    {form.title}
                  </Link>
                  {form.publishedVersionId && form.health !== 'ok' && (
                    <span
                      className={form.health === 'unavailable' ? 'badge badge-warning' : 'badge'}
                    >
                      {t('Published target health')} ·{' '}
                      {form.health === 'unavailable' ? t('Unavailable') : t('Health unknown')}
                    </span>
                  )}
                </div>
                <div className="row-meta">
                  <code data-l10n-value="identifier">{form.slug}</code>
                </div>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <div data-testid="routing-forms-empty">
          <EmptyState title={t('No routing forms yet.')} />
        </div>
      )}
    </>
  )
}

function RoutingFormEdit({
  organizationId,
  id,
  personalOwnerId,
}: {
  organizationId: string
  id: string
  personalOwnerId: string | null
}) {
  const load = useCallback(
    (signal: AbortSignal) => loadResult(getRoutingForm(organizationId, id, signal)),
    [organizationId, id],
  )
  const [state, reload] = useLoad(load)
  if (state.status === 'loading') return <Loading list={false} />
  if (state.status === 'error') return <LoadError list={false} retry={reload} />
  if ('error' in state.data) {
    if (state.data.error.status === 404) return <UnavailableForm />
    return <LoadFailure list={false} error={state.data.error} retry={reload} />
  }

  return (
    <RoutingFormEditor
      organizationId={organizationId}
      personalOwnerId={personalOwnerId}
      form={state.data.value}
    />
  )
}

function LoadFailure({ list, error, retry }: { list: boolean; error: unknown; retry: () => void }) {
  const { t } = useI18n()
  if (isOrganizationContextChanged(error)) return <OrganizationContextConflict error={error} />
  if (error instanceof RequestError && error.status === 403)
    return <Denied list={list}>{t("You don't have permission to do that.")}</Denied>
  return <LoadError list={list} retry={retry} />
}
