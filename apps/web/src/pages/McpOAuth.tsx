import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, Navigate, useLocation, useNavigate } from 'react-router'
import { api, unwrap } from '../api/client.ts'
import { errorMessage, RequestError } from '../api/errors.ts'
import { goTo } from '../browser.ts'
import { BreakableText } from '../components/BreakableText.tsx'
import { EmptyState } from '../components/EmptyState.tsx'
import { InstanceLegalLinks } from '../components/LegalLinks.tsx'
import { Logo } from '../components/Logo.tsx'
import { PageHeader } from '../components/PageHeader.tsx'
import { PageSkeleton } from '../components/PageSkeleton.tsx'
import { SetupGuideLink } from '../components/SetupGuideLink.tsx'
import { useLoad, useMounted, usePageTitle } from '../hooks.ts'
import { LanguageSwitcher, useI18n } from '../i18n/runtime.tsx'
import type { UiText } from '../i18n/translate.ts'
import { msg } from '../i18n/translate.ts'
import { signInPath } from '../next-path.ts'
import { PATHS } from '../paths.ts'
import { PageStatus, useSession } from '../session.tsx'
import { PermissionList } from './custom-roles/PermissionList.tsx'
import { fixedRoleLabel } from './custom-roles/permissions.ts'
import { SsoDelegation } from './sso/SsoDelegation.tsx'

// The authorization URL comes from the connecting app; schema details are not useful
// guidance here. Reuse the localized restart message without changing API error handling.
function authorizationError(error: unknown): unknown {
  if (error instanceof RequestError && error.code === 'team_authorization_review_required')
    return new RequestError(
      error.status,
      error.code,
      error.message,
      msg('Team access changed. Restart this connection from your AI app.'),
    )
  if (error instanceof RequestError && error.code === 'sso_required')
    return new RequestError(
      error.status,
      error.code,
      error.message,
      msg(
        'Complete team SSO before trying again. If you already approved the connection, bind its SSO delegation to continue.',
      ),
    )
  if (error instanceof RequestError && error.code === 'invalid_request')
    return new RequestError(
      error.status,
      'invalid_oauth_request',
      'This connection request is invalid or expired. Restart it from your AI app.',
    )
  return error
}

export function McpAuthorizePage() {
  const { t } = useI18n()

  usePageTitle('Connect an AI app')
  const { state } = useSession()
  const location = useLocation()
  if (state.status === 'loading') return <PageStatus>{t('Loading…')}</PageStatus>
  if (state.status === 'signed-out')
    return <Navigate to={signInPath(location.pathname + location.search)} replace />
  if (state.status !== 'signed-in')
    return <PageStatus>{t('Could not check your session. Please reload.')}</PageStatus>
  return (
    <Authorization
      key={location.pathname + location.search + state.me.user.id}
      email={state.me.user.email}
    />
  )
}

function Authorization({ email }: { email: string }) {
  const { t, text, ui, locale } = useI18n()

  const location = useLocation(),
    navigate = useNavigate()
  const consent = location.pathname === '/oauth/consent'
  const [intentId] = useState(() => new URLSearchParams(location.hash.slice(1)).get('intent'))
  const oauthQuery = location.search.slice(1)
  // Correlation identifiers stay out of Referer/history once the page has captured them.
  useEffect(() => {
    if (location.hash) navigate(location.pathname + location.search, { replace: true })
  }, [location.hash, location.pathname, location.search, navigate])
  const loadInfo = useCallback(
    async (signal: AbortSignal) => {
      if (consent && !intentId)
        throw new RequestError(
          409,
          'oauth_request_expired',
          'This connection attempt was interrupted. Restart it from your AI app.',
          msg('This connection attempt was interrupted. Restart it from your AI app.'),
        )
      try {
        return await unwrap(
          api.POST('/api/v1/mcp-oauth/request', {
            signal,
            body: { oauthQuery, ...(intentId ? { intentId } : {}) },
          }),
        )
      } catch (error) {
        throw authorizationError(error)
      }
    },
    [oauthQuery, intentId, consent],
  )
  const [info] = useLoad(loadInfo)
  const mounted = useMounted()
  const [organizationId, setOrganizationId] = useState('')
  const [busy, setBusy] = useState(false),
    [error, setError] = useState<UiText>('')
  const [invalidReview, setInvalidReview] = useState(false)
  const selected = info.status === 'ready' ? info.data.selectedOrganization : undefined
  const renewalNeeded = selected?.teamAuthorizationRenewalRequired === true
  const authorizationId = selected?.teamCredentialAuthorizationId
  const reviewNeeded = selected?.teamAuthorizationReviewRequired === true
  const teamRole = fixedRoleLabel(selected?.teamFixedRole)

  async function submit(accept: boolean) {
    if (accept && consent && (invalidReview || renewalNeeded || (reviewNeeded && !authorizationId)))
      return
    const reviewedTeamAuthorization = accept && reviewNeeded && authorizationId
    setBusy(true)
    setError('')
    try {
      const result =
        consent && intentId
          ? await unwrap(
              api.POST('/api/v1/mcp-oauth/consent', {
                body: {
                  oauthQuery,
                  intentId,
                  accept,
                  ...(reviewedTeamAuthorization && { reviewedTeamAuthorization: true }),
                },
                ...(reviewedTeamAuthorization && {
                  headers: { 'X-Hourmere-Reviewed-Team-Authorization': reviewedTeamAuthorization },
                }),
              }),
            )
          : await unwrap(
              api.POST('/api/v1/mcp-oauth/select', { body: { oauthQuery, organizationId } }),
            )
      if (mounted.current) goTo(result.redirectUrl)
    } catch (err) {
      if (err instanceof RequestError && err.code === 'team_authorization_review_required')
        setInvalidReview(true)
      setError(errorMessage(authorizationError(err)))
      setBusy(false)
    }
  }
  return (
    <main className="centered">
      <section className="card stack">
        <header className="card-header">
          <Logo size={32} />
          <LanguageSwitcher />
        </header>
        <h1>{consent ? t('Approve connection') : t('Connect an AI app')}</h1>
        <p>
          {t('Signed in as')}{' '}
          <strong data-l10n-value="identifier">
            <BreakableText>{email}</BreakableText>
          </strong>
          {t('.')}
        </p>
        {info.status === 'loading' && <p role="status">{t('Checking the connection request…')}</p>}
        {info.status === 'error' && (
          <p className="alert alert-error" role="alert">
            {ui(info.message)}
          </p>
        )}
        {info.status === 'ready' && (
          <>
            <p>
              <strong data-l10n-value="name">{info.data.clientName}</strong>{' '}
              {t('wants to connect to Hourmere.')}
            </p>
            <p className="muted">
              {t('Client:')}
              {locale === 'zh-CN' ? '' : ' '}
              <span data-l10n-value="identifier">
                <BreakableText>{info.data.clientId}</BreakableText>
              </span>
            </p>
            <p className="muted">
              {t('Return address:')}
              {locale === 'zh-CN' ? '' : ' '}
              <span data-l10n-value="identifier">
                <BreakableText>{info.data.redirectUri}</BreakableText>
              </span>
            </p>
            {consent ? (
              <p>
                {t('Organization:')}
                {locale === 'zh-CN' ? '' : ' '}
                <strong data-l10n-value="name">{info.data.selectedOrganization?.name}</strong>
              </p>
            ) : (
              <div className="field">
                <label htmlFor="oauth-organization">{t('Organization to connect')}</label>
                <select
                  id="oauth-organization"
                  value={organizationId}
                  onChange={(e) => setOrganizationId(e.target.value)}
                >
                  <option value="">{t('Choose an organization')}</option>
                  {info.data.organizations.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.name} ({o.slug})
                    </option>
                  ))}
                </select>
              </div>
            )}
            <p>
              {t(
                'This app can use MCP tools with your permissions in this organization: view event types and availability, and create, view, reschedule or cancel bookings. It receives booking details, including attendee information and answers. It cannot manage your account or API keys.',
              )}
            </p>
            {consent && reviewNeeded && !renewalNeeded && selected && (
              <div className="stack">
                <h2>{t('Review team access for this connection')}</h2>
                {teamRole && <p>{t('Base team role: {role}', { role: t(teamRole) })}</p>}
                <p>{t('Additional team actions available to this app')}</p>
                <PermissionList ids={selected.teamPermissionIds ?? []} />
              </div>
            )}
            {consent && renewalNeeded && (
              <div className="alert" role="alert">
                <p>
                  {t(
                    'Renew your browser’s team access in Team members before issuing a new credential.',
                  )}
                </p>
                <Link to={`${PATHS.teamMembers}#team-access-renewal-heading`}>
                  {t('Renew team access')}
                </Link>
              </div>
            )}
            {info.data.scopes.includes('offline_access') && (
              <p>
                {text(
                  'It can stay connected after you sign out, for up to 30 days from its original approval. Refreshing does not extend that time. Leaving the organization or revoking access in Connected apps stops the connection immediately.',
                )}
              </p>
            )}
            <p>
              {t(
                'Only approve apps you trust. The app name and return address are supplied by the app.',
              )}
            </p>
            {error && (
              <p className="alert alert-error" role="alert">
                {ui(error)}
              </p>
            )}
            <button
              type="button"
              className="button button-primary"
              disabled={
                busy ||
                (!consent && !organizationId) ||
                (consent &&
                  (!selected ||
                    invalidReview ||
                    renewalNeeded ||
                    (reviewNeeded && !authorizationId)))
              }
              onClick={() => submit(true)}
            >
              {busy ? t('Continuing…') : consent ? t('Allow access') : t('Continue')}
            </button>
            {consent && (
              <button
                type="button"
                className="button"
                disabled={busy}
                onClick={() => submit(false)}
              >
                {t('Deny')}
              </button>
            )}
          </>
        )}
        <InstanceLegalLinks />
      </section>
    </main>
  )
}

const loadConnections = (signal: AbortSignal) =>
  unwrap(api.GET('/api/v1/mcp-oauth/connections', { signal })).catch((error: unknown) => {
    if (error instanceof RequestError && error.code === 'mcp_oauth_disabled')
      return 'disabled' as const
    throw error
  })
export function ConnectedAppsPage() {
  const { t, ui } = useI18n()

  usePageTitle('Connected apps')
  const [connections, reload] = useLoad(loadConnections)
  const delegationCredentials = useMemo(
    () =>
      connections.status === 'ready' && connections.data !== 'disabled'
        ? connections.data.data.flatMap((connection) =>
            connection.credentialId
              ? [
                  {
                    id: connection.credentialId,
                    label: `${connection.clientName} (${connection.organizationName})`,
                    ssoDelegation: connection.ssoDelegation,
                  },
                ]
              : [],
          )
        : [],
    [connections],
  )
  const [busy, setBusy] = useState<string | null>(null),
    [error, setError] = useState<UiText>('')
  async function revoke(id: string) {
    setBusy(id)
    setError('')
    try {
      await unwrap(api.DELETE('/api/v1/mcp-oauth/connections/{id}', { params: { path: { id } } }))
      reload()
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(null)
    }
  }
  return (
    <>
      <PageHeader
        title={t('Connected apps')}
        lede={t(
          'AI apps connected through MCP OAuth. Revoking access stops new requests immediately; completed bookings remain.',
        )}
      />
      {error && (
        <p className="alert alert-error" role="alert">
          {ui(error)}
        </p>
      )}
      {connections.status === 'loading' && <PageSkeleton label="Loading…" />}
      {connections.status === 'error' && (
        <div className="alert alert-error" role="alert">
          <p>{ui(connections.message)}</p>
          <button type="button" className="button" onClick={reload}>
            {t('Try again')}
          </button>
        </div>
      )}
      {connections.status === 'ready' && connections.data === 'disabled' && (
        <p className="alert alert-info" role="status">
          {t('You can’t connect AI apps here right now.')}
          <SetupGuideLink page="mcp#oauth-21-connectors" />
        </p>
      )}
      {connections.status === 'ready' &&
        connections.data !== 'disabled' &&
        (connections.data.data.length ? (
          <ul
            className="row-list"
            // biome-ignore lint/a11y/noRedundantRoles: Safari drops list semantics without markers.
            role="list"
            aria-label={t('Connected apps')}
          >
            {connections.data.data.map((c) => (
              <li key={c.id} className="row row-stack">
                <div className="row-body">
                  <div className="row-title">
                    <span
                      id={`connected-app-${c.id}`}
                      className="row-name user-content"
                      data-l10n-value="name"
                    >
                      {c.clientName}
                    </span>
                  </div>
                  <div className="row-meta row-meta-wrap">
                    <span data-l10n-value="name">{c.organizationName}</span>
                    <span className="row-long" data-l10n-value="identifier">
                      <BreakableText>{c.clientId}</BreakableText>
                    </span>
                  </div>
                </div>
                <div className="row-actions">
                  <button
                    type="button"
                    id={`connected-app-${c.id}-revoke`}
                    aria-labelledby={`connected-app-${c.id}-revoke connected-app-${c.id}`}
                    className="button button-small button-quiet-danger"
                    disabled={busy !== null}
                    onClick={() => revoke(c.id)}
                  >
                    {busy === c.id ? t('Revoking…') : t('Revoke access')}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState
            title={t('No connected apps.')}
            action={
              <Link className="button" to={PATHS.apiKeys}>
                {t('Manage API keys')}
              </Link>
            }
          >
            <p>{t('Connect an AI app from its MCP settings, or use an API key.')}</p>
          </EmptyState>
        ))}
      <SsoDelegation kind="oauth_grant" credentials={delegationCredentials} reload={reload} />
    </>
  )
}
