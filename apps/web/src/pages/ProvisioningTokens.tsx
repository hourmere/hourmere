import { type FormEvent, useCallback, useEffect, useState } from 'react'
import { useLocation } from 'react-router'
import { useAdminTimePreferences } from '../admin-time-preferences.ts'
import { api, unwrap } from '../api/client.ts'
import { BreakableText } from '../components/BreakableText.tsx'
import { CopyButton } from '../components/CopyButton.tsx'
import { EmptyState } from '../components/EmptyState.tsx'
import { useLoad, useMounted } from '../hooks.ts'
import { useI18n } from '../i18n/runtime.tsx'
import { dateTimeFormatter } from '../time-preferences.ts'

const loadInstance = (signal: AbortSignal) => unwrap(api.GET('/api/v1/instance', { signal }))

export function ProvisioningTokens({
  onConfiguration,
  organizationId,
  role,
  timeZone,
}: {
  onConfiguration?: ((configured: boolean | undefined) => void) | undefined
  organizationId: string
  role: string | null
  timeZone?: string
}) {
  const [instance] = useLoad(loadInstance)
  const location = useLocation()
  if (!role?.split(',').some((value) => ['owner', 'admin'].includes(value.trim()))) return null
  // A navigation or organization change destroys the one-time secret and pending work.
  return (
    <TokenPanel
      onConfiguration={onConfiguration}
      key={`${organizationId}:${location.key}:${role}`}
      organizationId={organizationId}
      timeZone={timeZone}
      paused={instance.status === 'ready' && instance.data.scimProvisioningEnabled === false}
      canMint={
        instance.status === 'ready' &&
        instance.data.scimProvisioningEnabled === true &&
        role?.split(',').some((value) => value.trim() === 'owner') === true
      }
    />
  )
}

function TokenPanel({
  onConfiguration,
  organizationId,
  canMint,
  paused,
  timeZone,
}: {
  onConfiguration?: ((configured: boolean | undefined) => void) | undefined
  organizationId: string
  canMint: boolean
  paused: boolean
  timeZone?: string
}) {
  const { t, formatLocale } = useI18n()
  const { clock } = useAdminTimePreferences()
  const [cursors, setCursors] = useState<(string | undefined)[]>([undefined])
  const after = cursors.at(-1)
  const formatDate = (iso: string) =>
    dateTimeFormatter(
      formatLocale,
      {
        calendar: 'gregory',
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone,
      },
      clock,
    ).format(new Date(iso))
  const mounted = useMounted()
  const load = useCallback(
    async (signal: AbortSignal) => ({
      after,
      ...(await unwrap(
        api.GET('/api/v1/organizations/{organizationId}/provisioning-tokens', {
          params: { path: { organizationId }, query: { limit: 20, after } },
          signal,
        }),
      )),
    }),
    [organizationId, after],
  )
  const [tokens, reload] = useLoad(load)
  useEffect(() => {
    onConfiguration?.(
      tokens.status === 'ready' ? tokens.data.tokens.length > 0 || !!tokens.data.after : undefined,
    )
  }, [tokens, onConfiguration])
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (tokens.status !== 'ready') return
    const deadlines = tokens.data.tokens.flatMap((token) =>
      token.previousValidUntil &&
      !token.revokedAt &&
      Date.parse(token.previousValidUntil) > Math.max(now, Date.now())
        ? [Date.parse(token.previousValidUntil)]
        : [],
    )
    if (!deadlines.length) return
    const timeout = setTimeout(() => setNow(Date.now()), Math.min(...deadlines) - Date.now() + 1)
    return () => clearTimeout(timeout)
  }, [tokens, now])
  const [name, setName] = useState('')
  const [secret, setSecret] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [confirmation, setConfirmation] = useState<{
    id: string
    name: string
    action: 'rotate' | 'revoke'
  } | null>(null)

  async function create(event: FormEvent) {
    event.preventDefault()
    if (!canMint || busy || !name.trim()) return
    setBusy(true)
    setFailed(false)
    setSecret(null)
    try {
      const result = await unwrap(
        api.POST('/api/v1/organizations/{organizationId}/provisioning-tokens', {
          params: {
            path: { organizationId },
            header: { 'x-expected-organization-id': organizationId },
          },
          body: { name: name.trim() },
        }),
      )
      if (!mounted.current) return
      setSecret(result.secret)
      setName('')
      setCursors([undefined])
      reload()
    } catch {
      if (mounted.current) {
        setFailed(true)
        reload()
      }
    } finally {
      if (mounted.current) setBusy(false)
    }
  }

  async function change() {
    if (!confirmation || busy || (confirmation.action === 'rotate' && !canMint)) return
    setBusy(true)
    setFailed(false)
    setSecret(null)
    try {
      const params = {
        path: { organizationId, id: confirmation.id },
        header: { 'x-expected-organization-id': organizationId },
      }
      if (confirmation.action === 'rotate') {
        const result = await unwrap(
          api.POST('/api/v1/organizations/{organizationId}/provisioning-tokens/{id}/rotate', {
            params,
            body: { overlapSeconds: 3600 },
          }),
        )
        if (!mounted.current) return
        setSecret(result.secret)
      } else {
        await unwrap(
          api.DELETE('/api/v1/organizations/{organizationId}/provisioning-tokens/{id}', {
            params,
          }),
        )
        if (!mounted.current) return
      }
      setConfirmation(null)
      reload()
    } catch {
      if (mounted.current) {
        setFailed(true)
        reload()
      }
    } finally {
      if (mounted.current) setBusy(false)
    }
  }

  return (
    <section className="panel stack" aria-labelledby="scim-heading">
      <h2 id="scim-heading">{t('SCIM provisioning tokens')}</h2>
      {paused && <p>{t('SCIM provisioning is disabled on this instance.')}</p>}
      <p className="hint">
        {t('Tokens only authorize SCIM for this organization. Keep them private.')}
      </p>
      {failed && (
        <p role="alert">
          {t('Could not update provisioning tokens. Check the token list before trying again.')}
        </p>
      )}
      {secret && (
        <section className="alert alert-info stack" aria-label={t('New provisioning token')}>
          <p>
            {t(
              'Copy this token now. It will not be shown again after you dismiss it or leave this view.',
            )}
          </p>
          <code className="user-content">
            <BreakableText>{secret}</BreakableText>
          </code>
          <CopyButton text={secret} label="Copy token" />
          <button className="button" type="button" onClick={() => setSecret(null)}>
            {t('Dismiss token')}
          </button>
        </section>
      )}
      {canMint && (
        <form onSubmit={(event) => void create(event)} className="stack">
          <div className="field">
            <label htmlFor="scim-token-name">{t('Provisioning token name')}</label>
            <input
              id="scim-token-name"
              autoComplete="off"
              maxLength={100}
              required
              value={name}
              disabled={busy}
              onChange={(event) => setName(event.target.value)}
            />
          </div>
          <div>
            <button
              className="button button-primary button-wrap"
              type="submit"
              disabled={busy || !name.trim()}
            >
              {t('Create provisioning token')}
            </button>
          </div>
        </form>
      )}
      {tokens.status === 'loading' && <p role="status">{t('Loading provisioning tokens…')}</p>}
      {tokens.status === 'error' && (
        <div role="alert">
          <p>{t('Could not load provisioning tokens.')}</p>
          <button type="button" className="button" onClick={reload}>
            {t('Try again')}
          </button>
        </div>
      )}
      {tokens.status === 'ready' &&
        (tokens.data.tokens.length === 0 ? (
          <EmptyState title={t('No provisioning tokens.')} />
        ) : (
          <ul
            className="row-list row-list-plain"
            // biome-ignore lint/a11y/noRedundantRoles: Safari drops list semantics without markers.
            role="list"
            aria-labelledby="scim-heading"
          >
            {tokens.data.tokens.map((token) => {
              const nameId = `provisioning-token-${token.id}`
              const named = (action: string) => ({
                id: `${nameId}-${action}`,
                'aria-labelledby': `${nameId}-${action} ${nameId}`,
              })
              const overlap =
                !token.revokedAt &&
                token.previousValidUntil &&
                Date.parse(token.previousValidUntil) > Math.max(now, Date.now())
                  ? token.previousValidUntil
                  : null
              return (
                <li
                  key={token.id}
                  className={token.revokedAt ? 'row row-stack row-inactive' : 'row row-stack'}
                >
                  <div className="row-body">
                    <div className="row-title">
                      <span id={nameId} className="row-name user-content">
                        <BreakableText>{token.name}</BreakableText>
                      </span>
                      {!overlap && (
                        <span className={token.revokedAt ? 'badge' : 'badge badge-success'}>
                          {token.revokedAt ? t('Revoked') : t('Active')}
                        </span>
                      )}
                    </div>
                    <div className="row-meta row-meta-wrap">
                      {overlap && (
                        <span className="row-long">
                          {t('Previous token valid until: {date}', { date: formatDate(overlap) })}
                        </span>
                      )}
                      <span className="row-long">
                        {token.lastUsedAt
                          ? t('Last used: {date}', { date: formatDate(token.lastUsedAt) })
                          : t('Never used')}
                      </span>
                    </div>
                  </div>
                  {!token.revokedAt && (
                    <div className="row-actions">
                      {canMint && (
                        <button
                          type="button"
                          {...named('rotate')}
                          className="button button-small"
                          disabled={busy}
                          onClick={() =>
                            setConfirmation({ id: token.id, name: token.name, action: 'rotate' })
                          }
                        >
                          {t('Rotate token')}
                        </button>
                      )}
                      <button
                        type="button"
                        {...named('revoke')}
                        className="button button-small button-quiet-danger"
                        disabled={busy}
                        onClick={() =>
                          setConfirmation({ id: token.id, name: token.name, action: 'revoke' })
                        }
                      >
                        {t('Revoke token')}
                      </button>
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        ))}
      <div className="form-actions">
        {cursors.length > 1 && (
          <button
            type="button"
            className="button"
            disabled={busy || (tokens.status === 'ready' && tokens.data.after !== after)}
            onClick={() => {
              setCursors((current) => current.slice(0, -1))
              setConfirmation(null)
              setSecret(null)
            }}
          >
            {t('Previous page')}
          </button>
        )}
        {tokens.status === 'ready' && tokens.data.nextCursor && (
          <button
            type="button"
            className="button"
            disabled={busy || tokens.data.after !== after}
            onClick={() => {
              setCursors((current) => [...current, tokens.data.nextCursor ?? undefined])
              setConfirmation(null)
              setSecret(null)
            }}
          >
            {t('Next page')}
          </button>
        )}
      </div>
      {confirmation && (
        <section className="alert alert-info stack" aria-label={t('Confirm token change')}>
          <p className="user-content">
            <BreakableText>{confirmation.name}</BreakableText>
          </p>
          <p>
            {confirmation.action === 'rotate'
              ? t(
                  'The old token will remain valid for one hour. Update your identity provider with the new token during this time. You cannot rotate again until the overlap ends.',
                )
              : t(
                  'Revoking this token stops access for both the current token and its previous version immediately. This cannot be undone.',
                )}
          </p>
          <div className="form-actions">
            <button
              type="button"
              className="button button-primary"
              disabled={busy}
              onClick={() => void change()}
            >
              {t('Confirm token change')}
            </button>
            <button
              type="button"
              className="button button-quiet"
              disabled={busy}
              onClick={() => setConfirmation(null)}
            >
              {t('Cancel')}
            </button>
          </div>
        </section>
      )}
    </section>
  )
}
