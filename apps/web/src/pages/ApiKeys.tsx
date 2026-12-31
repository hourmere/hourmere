import { type FormEvent, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router'
import { useAdminTimePreferences } from '../admin-time-preferences.ts'
import {
  API_KEY_NAME_MAX_LENGTH,
  type ApiKey,
  type ApiKeyScope,
  type CreatedApiKey,
  createApiKey,
  deleteApiKey,
  isApiKeyScope,
  listApiKeys,
  listOrganizations,
} from '../api/auth.ts'
import { api, unwrap } from '../api/client.ts'
import { loadTeamPermissions } from '../api/custom-roles.ts'
import { errorMessage, RequestError } from '../api/errors.ts'
import { CopyButton } from '../components/CopyButton.tsx'
import { EmptyState } from '../components/EmptyState.tsx'
import { OrganizationContextConflict } from '../components/OrganizationContextConflict.tsx'
import { PageHeader } from '../components/PageHeader.tsx'
import { PageSkeleton } from '../components/PageSkeleton.tsx'
import { useLoad, useMounted, usePageTitle } from '../hooks.ts'
import { useI18n } from '../i18n/runtime.tsx'
import { msg, type UiText } from '../i18n/translate.ts'
import { PATHS } from '../paths.ts'
import { type Me, useMe } from '../session.tsx'
import { type ClockPreference, dateTimeFormatter } from '../time-preferences.ts'
import { useConfirmLeave, useUnsavedChanges } from '../unsaved-changes.tsx'
import { PermissionList } from './custom-roles/PermissionList.tsx'
import { fixedRoleLabel, keyPermissions } from './custom-roles/permissions.ts'
import { SsoDelegation } from './sso/SsoDelegation.tsx'

const DAY = 24 * 60 * 60

// Better Auth accepts 1 to 365 days.
const EXPIRY_OPTIONS = [
  { value: '', label: 'Never' },
  { value: String(30 * DAY), label: 'In 30 days' },
  { value: String(90 * DAY), label: 'In 90 days' },
  { value: String(365 * DAY), label: 'In 1 year' },
] as const

const SCOPE_OPTIONS = [
  {
    value: 'bookings',
    name: 'Bookings (read/write)',
    label: 'Bookings — recommended for AI agents',
    description:
      'View event types, available times and bookings you can access. Create, reschedule or cancel bookings, and retry their conference or your calendar copy. Cannot change settings or read analytics, raw schedules or integration accounts.',
    abilities:
      'Your agent can view event types, available times and bookings you can access, including attendee details and answers. It can create, reschedule or cancel bookings and retry their conference or your calendar copy. It cannot change settings or read analytics, raw schedules or integration accounts.',
  },
  {
    value: 'read',
    name: 'Read only',
    label: 'Read — analytics and reporting',
    description:
      'Read data you can access, including bookings and attendee details, schedules, analytics and integration metadata. Cannot create, change or cancel bookings, or change settings.',
    abilities:
      'Your agent can read data you can access, including bookings, attendee details, schedules and analytics through the API. MCP offers the permitted read tools. It cannot create, change or cancel bookings, or change settings.',
  },
  {
    value: 'full',
    name: 'Full account access',
    label: 'Full account access',
    description:
      'Use all operations available to API keys with your permissions. This includes changing settings and cancelling bookings. Only choose this for a client you trust with full account access.',
    abilities:
      'Your agent can use every MCP tool and all API operations available to API keys with your permissions, including changing settings and cancelling bookings. Browser-only actions, including managing API keys, still require you to sign in.',
  },
] as const satisfies readonly {
  value: ApiKeyScope
  name: string
  label: string
  description: string
  abilities: string
}[]

function scopeOf(apiKey: ApiKey) {
  const scope = apiKey.metadata?.scope
  return isApiKeyScope(scope) ? SCOPE_OPTIONS.find((option) => option.value === scope) : undefined
}

interface Replacement {
  id: string
  name: string
  scope: ApiKeyScope
  expiresIn: string
}

/**
 * Use the longest offered lifetime that does not exceed the original, even if the source key
 * has already expired. Lifetimes shorter than every option fall back to the shortest one.
 */
function replacementExpiry(apiKey: ApiKey) {
  if (apiKey.expiresAt === null) return ''
  const lifetime = (Date.parse(apiKey.expiresAt) - Date.parse(apiKey.createdAt)) / 1000
  const finiteOptions = EXPIRY_OPTIONS.slice(1)
  const fitting = finiteOptions.filter((option) => Number(option.value) <= lifetime)
  return (fitting.at(-1) ?? EXPIRY_OPTIONS[1]).value
}

function clipKeyName(name: string, limit: number) {
  const clipped = name.toWellFormed().slice(0, limit)
  // Keep the UTF-16 length limit without leaving half of an emoji at the boundary.
  return (clipped.isWellFormed() ? clipped : clipped.slice(0, -1)).trimEnd()
}

function formatDate(iso: string, locale: string | undefined, clock: ClockPreference) {
  const date = new Date(iso)
  const full = dateTimeFormatter(
    locale,
    { calendar: 'gregory', dateStyle: 'medium', timeStyle: 'short' },
    clock,
  )
  return (
    <time className="date-time" dateTime={iso} title={full.format(date)}>
      <span>
        {dateTimeFormatter(locale, { calendar: 'gregory', dateStyle: 'medium' }).format(date)}
      </span>{' '}
      <span>
        {dateTimeFormatter(locale, { calendar: 'gregory', timeStyle: 'short' }, clock).format(date)}
      </span>
    </time>
  )
}

/** The keys, and the names of the organizations they act in (by id). */
async function loadKeys(signal: AbortSignal) {
  const [keys, organizations] = await Promise.all([listApiKeys(signal), listOrganizations(signal)])
  return { keys, organizations: new Map(organizations.map((o) => [o.id, o.name])) }
}

const loadInstance = (signal: AbortSignal) => unwrap(api.GET('/api/v1/instance', { signal }))

const shellArgument = (value: string) => `'${value.replaceAll("'", "'\\''")}'`

/** The command that checks a key works: GET /api/v1/me answers with whom it acts as. */
const curlExample = (key: string, publicUrl = window.location.origin) =>
  `curl -H "Authorization: Bearer ${key}" ${shellArgument(new URL('/api/v1/me', publicUrl).href)}`

export function ApiKeysPage() {
  const { t, uiText: ui } = useI18n()
  const confirmLeave = useConfirmLeave()

  usePageTitle('API keys')
  const me = useMe()
  const [keys, reload] = useLoad(loadKeys)
  const [instance, reloadInstance] = useLoad(loadInstance)
  const [created, setCreated] = useState<CreatedApiKey | null>(null)
  const [createdReplacement, setCreatedReplacement] = useState<ApiKey | null>(null)
  const [creating, setCreating] = useState(false)
  const [replacement, setReplacement] = useState<Replacement | null>(null)
  const [replacedKeyIds, setReplacedKeyIds] = useState<string[]>([])
  const previousReplacement = useRef(replacement)
  useEffect(() => {
    if (previousReplacement.current && !replacement && !created) {
      document.getElementById('key-name')?.focus()
    }
    previousReplacement.current = replacement
  }, [replacement, created])
  // Keep only metadata in the list, even while the follow-up request is pending.
  const [recentKeys, setRecentKeys] = useState<ApiKey[]>([])
  const [status, setStatus] = useState<UiText>('')
  const keysHeading = useRef<HTMLHeadingElement>(null)
  const listedKeys = keys.status === 'ready' ? keys.data.keys : []
  const visibleKeys = [
    ...recentKeys.filter((key) => !listedKeys.some((listed) => listed.id === key.id)),
    ...listedKeys,
  ]
  const organizations =
    keys.status === 'ready'
      ? keys.data.organizations
      : new Map([[me.organization.id, me.organization.name]])
  const publicUrl = instance.status === 'ready' ? instance.data.publicUrl : undefined
  const organizationId = me.organization.id
  const delegationCredentials = useMemo(
    () =>
      keys.status === 'ready'
        ? keys.data.keys
            .filter(
              (key) =>
                key.metadata?.organizationId?.toLowerCase() === organizationId &&
                key.enabled !== false &&
                (key.expiresAt === null || Date.parse(key.expiresAt) > Date.now()),
            )
            .map(({ id, name, start, ssoDelegation }) => ({
              id,
              label: start ? `${name || t('Unnamed')} (${start}…)` : name || t('Unnamed'),
              ssoDelegation,
            }))
        : [],
    [keys, organizationId, t],
  )

  useEffect(() => {
    if (keys.status !== 'ready') return
    setRecentKeys((previous) => {
      const unconfirmed = previous.filter(
        (key) => !keys.data.keys.some((listed) => listed.id === key.id),
      )
      return unconfirmed.length === previous.length ? previous : unconfirmed
    })
  }, [keys])

  return (
    <>
      <PageHeader
        title={t('API keys')}
        lede={t(
          'API keys let AI agents and scripts use Hourmere for you. Each key acts in one organization, limited by its scope and your permissions. Treat it like a password.',
        )}
      />

      {created ? (
        <NewKey
          apiKey={created}
          replacedKey={createdReplacement}
          organizations={organizations}
          publicUrl={publicUrl}
          configStatus={instance.status}
          onRetry={reloadInstance}
          onDone={() => {
            setCreated(null)
            setCreatedReplacement(null)
            // The panel (and the focused button) goes away; the new key is in the list.
            keysHeading.current?.focus()
          }}
        />
      ) : (
        <CreateKeyForm
          key={replacement?.id ?? 'new'}
          organization={me.organization}
          checkTeamAuthorization={
            instance.status === 'ready' &&
            (instance.data.customRolesAvailable === true ||
              instance.data.customRoleRenewalAvailable === true) &&
            !me.organization.personal
          }
          replacement={replacement}
          onCancelReplacement={() => {
            if (confirmLeave()) setReplacement(null)
          }}
          onCreatingChange={setCreating}
          onCreated={(key) => {
            setStatus('')
            if (replacement) {
              setReplacedKeyIds((previous) => [...new Set([...previous, replacement.id])])
            }
            setCreatedReplacement(visibleKeys.find((old) => old.id === replacement?.id) ?? null)
            setReplacement(null)
            setCreating(false)
            setCreated(key)
            const { key: _secret, ...metadata } = key
            setRecentKeys((previous) => [metadata, ...previous])
            reload()
          }}
        />
      )}

      <section aria-labelledby="keys-heading">
        <h2 id="keys-heading" ref={keysHeading} tabIndex={-1}>
          {t('Your keys')}
        </h2>
        <p className="copy-status" role="status">
          {ui(status)}
        </p>
        {keys.status === 'loading' && <PageSkeleton label="Loading keys…" />}
        {keys.status === 'error' && (
          <div className="alert alert-error" role="alert">
            <p>
              {t('Could not load your keys.')} {ui(keys.message)}
            </p>
            <button type="button" className="button button-small" onClick={reload}>
              {t('Try again')}
            </button>
          </div>
        )}
        {(keys.status === 'ready' || visibleKeys.length > 0) &&
          (visibleKeys.length === 0 ? (
            <EmptyState
              title={t('You have no API keys yet.')}
              action={
                <a className="button" href="#key-name">
                  {t('Create your first key')}
                </a>
              }
            >
              <p>{t('Give the key a name above, then choose Create key.')}</p>
            </EmptyState>
          ) : (
            <KeyTable
              keys={visibleKeys}
              organizations={organizations}
              organization={me.organization}
              canReplace={!created}
              creating={creating}
              replacedKeyIds={replacedKeyIds}
              onReplace={(key) => {
                const scope = scopeOf(key)
                if (!scope || key.id === replacement?.id || !confirmLeave()) return
                setReplacement({
                  id: key.id,
                  name: key.name ?? '',
                  scope: scope.value,
                  expiresIn: replacementExpiry(key),
                })
              }}
              onRevoked={(key) => {
                setCreatedReplacement((old) => (old?.id === key.id ? null : old))
                setReplacedKeyIds((previous) => previous.filter((id) => id !== key.id))
                setRecentKeys((previous) => previous.filter((recent) => recent.id !== key.id))
                setStatus(msg('Revoked “{0}”.', { '0': key.name || key.start || 'the key' }))
                reload()
                // Its row (and the focused button) goes away.
                keysHeading.current?.focus()
              }}
            />
          ))}
      </section>

      <SsoDelegation kind="api_key" credentials={delegationCredentials} reload={reload} />

      <section aria-labelledby="usage-heading">
        <h2 id="usage-heading">{t('Using a key')}</h2>
        <p>
          {t(
            'Send the key as a bearer token. For example, this shows which account and organization a key acts for:',
          )}
        </p>
        <div className="code-block">
          {/* biome-ignore lint/a11y/useSemanticElements: preserve command formatting on the scrollable region. */}
          <pre
            data-layout-scroll="horizontal"
            // biome-ignore lint/a11y/noNoninteractiveTabindex: keyboard users need to focus the scrolling element.
            tabIndex={0}
            role="region"
            aria-label={t('API key usage command')}
          >
            <code data-l10n-value="content">{curlExample('hm_…', publicUrl)}</code>
          </pre>
          <CopyButton text={curlExample('hm_…', publicUrl)} label={t('Copy command')} />
        </div>
        <p>
          {t('The API is described in its')}{' '}
          <a href="/api/v1/openapi.json">{t('OpenAPI document')}</a>
          {t('.')}
        </p>
      </section>
    </>
  )
}

function CreateKeyForm({
  organization: openedOrganization,
  checkTeamAuthorization,
  replacement,
  onCancelReplacement,
  onCreatingChange,
  onCreated,
}: {
  /** The organization the person is working in (GET /api/v1/me); new keys act in it. */
  organization: Me['organization']
  checkTeamAuthorization: boolean
  replacement: Replacement | null
  onCancelReplacement: () => void
  onCreatingChange: (creating: boolean) => void
  onCreated: (key: CreatedApiKey) => void
}) {
  const { t, text, uiText: ui } = useI18n()
  const [organization] = useState(openedOrganization)
  const [name, setName] = useState(() => {
    if (!replacement) return ''
    const suffix = t(' (replacement)')
    let base = clipKeyName(replacement.name, API_KEY_NAME_MAX_LENGTH - suffix.length)
    // A maximum-length name may already end in the suffix; keep the new name distinct.
    if (base + suffix === replacement.name) base = clipKeyName(base, base.length - 1)
    return base + suffix
  })
  const [scope, setScope] = useState<ApiKeyScope>(replacement?.scope ?? 'bookings')
  const [expiresIn, setExpiresIn] = useState(replacement?.expiresIn ?? '')
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState<UiText | null>(null)
  const [contextError, setContextError] = useState<unknown>(null)
  const nameHint = useId()
  const scopeHint = useId()
  const nameInput = useRef<HTMLInputElement>(null)
  const reviewHeading = useRef<HTMLHeadingElement>(null)
  const request = useRef<AbortController | null>(null)
  const mounted = useMounted()
  useEffect(() => () => request.current?.abort(), [])
  const [review, setReview] = useState<{
    authorizationId: string
    permissionIds: string[]
    fixedRole?: string
  } | null>(null)
  const [renewalNeeded, setRenewalNeeded] = useState(false)
  useEffect(() => {
    if (review) reviewHeading.current?.focus()
  }, [review])
  useUnsavedChanges(Boolean(name || expiresIn || scope !== 'bookings'))

  useEffect(() => {
    if (replacement) nameInput.current?.focus()
  }, [replacement])

  async function issue(approved: boolean) {
    if (request.current || (approved && !review) || (!approved && review)) return
    const controller = new AbortController()
    request.current = controller
    setCreating(true)
    onCreatingChange(true)
    setError(null)
    setContextError(null)
    setRenewalNeeded(false)
    try {
      if (checkTeamAuthorization && !approved) {
        const permissions = await loadTeamPermissions(organization.id, controller.signal).catch(
          (error) => {
            if (error instanceof RequestError && error.code === 'custom_roles_disabled') return null
            throw error
          },
        )
        if (!mounted.current || controller.signal.aborted) return
        if (permissions?.renewalRequired) {
          setRenewalNeeded(true)
          return
        }
        if (permissions?.credentialAuthorizationId) {
          setReview({
            authorizationId: permissions.credentialAuthorizationId,
            permissionIds: keyPermissions(permissions.permissionIds, scope),
            ...(permissions.fixedRole && { fixedRole: permissions.fixedRole }),
          })
          return
        }
      }
      const key = await createApiKey(
        name.trim(),
        expiresIn ? Number(expiresIn) : null,
        organization.id,
        scope,
        approved ? review?.authorizationId : undefined,
      )
      if (mounted.current) onCreated(key)
    } catch (err) {
      if (!mounted.current || controller.signal.aborted) return
      if (err instanceof RequestError && err.code === 'TEAM_AUTHORIZATION_REVIEW_REQUIRED') {
        setError('Team access changed. Review it again before creating the key.')
      } else if (
        err instanceof RequestError &&
        err.status === 403 &&
        (err.code === 'USER_IS_NOT_A_MEMBER_OF_THE_ORGANIZATION' ||
          // The API-key membership guard predates machine-readable refusal codes.
          (err.code === undefined &&
            err.message === 'metadata.organizationId must be an organization you are a member of'))
      ) {
        setError(
          msg("Could not create the key: you can't create keys in {0}.", {
            '0': organization.name,
          }),
        )
        setContextError(new RequestError(409, 'organization_context_changed', ''))
      } else {
        setError(msg('Could not create the key. {0}', { '0': errorMessage(err) }))
        setContextError(err)
      }
      setReview(null)
    } finally {
      request.current = null
      if (mounted.current) {
        setCreating(false)
        onCreatingChange(false)
      }
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void issue(false)
  }

  const reviewedRole = fixedRoleLabel(review?.fixedRole)
  return (
    <section aria-labelledby="create-heading" className="panel">
      <h2 id="create-heading">{t('Create a key')}</h2>
      {replacement && (
        <div className="alert" role="status">
          <p>
            {t(
              'Review the scope and expiration, create and test the new key, then revoke the old one.',
            )}
          </p>
          <p>
            {t('Replacement expires: {0}', {
              '0': t(EXPIRY_OPTIONS.find((option) => option.value === expiresIn)?.label ?? 'Never'),
            })}
          </p>
          <button
            type="button"
            className="button button-small button-quiet"
            onClick={onCancelReplacement}
            disabled={creating}
          >
            {t('Cancel replacement')}
          </button>
        </div>
      )}
      <p>
        {t('The key will act in')} <strong data-l10n-value="name">{organization.name}</strong>
        {organization.personal && t(', your personal organization')}
        {t('.')}
      </p>
      <form className="form-row" onSubmit={submit} inert={review !== null}>
        <fieldset className="api-key-scopes" aria-describedby={scopeHint} disabled={creating}>
          <legend>{t('Scope')}</legend>
          <p id={scopeHint} className="hint">
            {t(
              'Scope cannot be changed after creation. To change it, create a new key and revoke the old one.',
            )}
          </p>
          {SCOPE_OPTIONS.map((option) => (
            <div className="api-key-scope" key={option.value}>
              <label htmlFor={`key-scope-${option.value}`}>
                <input
                  id={`key-scope-${option.value}`}
                  type="radio"
                  name="scope"
                  value={option.value}
                  checked={scope === option.value}
                  onChange={() => setScope(option.value)}
                  aria-describedby={`key-scope-${option.value}-description`}
                />
                <strong>{t(option.label)}</strong>
              </label>
              <p id={`key-scope-${option.value}-description`} className="hint">
                {t(option.description)}
              </p>
            </div>
          ))}
        </fieldset>
        <div className="field">
          <label htmlFor="key-name">{t('Name')}</label>
          <input
            id="key-name"
            ref={nameInput}
            required
            maxLength={API_KEY_NAME_MAX_LENGTH}
            value={name}
            onChange={(e) => setName(e.target.value)}
            aria-describedby={nameHint}
            autoComplete="off"
          />
          <p id={nameHint} className="hint">
            {text('Where the key will be used, e.g. “Claude Desktop”.')}
          </p>
        </div>
        <div className="field">
          <label htmlFor="key-expiry">{t('Expires')}</label>
          <select id="key-expiry" value={expiresIn} onChange={(e) => setExpiresIn(e.target.value)}>
            {EXPIRY_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {ui(o.label)}
              </option>
            ))}
          </select>
        </div>
        <button type="submit" className="button button-primary" disabled={creating}>
          {creating ? t('Creating…') : t('Create key')}
        </button>
      </form>
      {review && (
        <div className="alert stack">
          <h3 ref={reviewHeading} tabIndex={-1}>
            {t('Review team access for this key')}
          </h3>
          <p>
            <strong dir="auto" data-l10n-value="name">
              {organization.name}
            </strong>
            {' · '}
            {t(SCOPE_OPTIONS.find(({ value }) => value === scope)?.name ?? 'Read only')}
          </p>
          {reviewedRole && <p>{t('Base team role: {role}', { role: t(reviewedRole) })}</p>}
          <p>{t('Additional team actions available within this scope')}</p>
          <PermissionList ids={review.permissionIds} />
          <div className="form-actions">
            <button
              type="button"
              className="button button-quiet"
              disabled={creating}
              onClick={() => {
                setReview(null)
                requestAnimationFrame(() => nameInput.current?.focus())
              }}
            >
              {t('Cancel')}
            </button>
            <button
              type="button"
              className="button button-primary"
              disabled={creating}
              onClick={() => void issue(true)}
            >
              {creating ? t('Creating…') : t('Confirm and create key')}
            </button>
          </div>
        </div>
      )}
      {renewalNeeded && (
        <div className="alert" role="alert">
          <p>
            {t('Renew your browser’s team access in Team members before issuing a new credential.')}
          </p>
          <Link to={`${PATHS.teamMembers}#team-access-renewal-heading`}>
            {t('Renew team access')}
          </Link>
        </div>
      )}
      {error && (
        <p className="alert alert-error" role="alert">
          {ui(error)}
        </p>
      )}
      <OrganizationContextConflict error={contextError} />
    </section>
  )
}

/** The new key's secret, shown this once: Better Auth stores only a hash of it. */
function NewKey({
  apiKey,
  replacedKey,
  organizations,
  publicUrl,
  configStatus,
  onRetry,
  onDone,
}: {
  apiKey: CreatedApiKey
  replacedKey: ApiKey | null
  organizations: ReadonlyMap<string, string>
  publicUrl: string | undefined
  configStatus: 'loading' | 'ready' | 'error'
  onRetry: () => void
  onDone: () => void
}) {
  const { t, text } = useI18n()
  const scope = scopeOf(apiKey)

  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => heading.current?.focus(), [])

  return (
    <section aria-labelledby="new-key-heading" className="panel panel-success">
      <h2 id="new-key-heading" ref={heading} tabIndex={-1}>
        {text('Copy your new key “{name}”', { name: apiKey.name ?? '' })}
      </h2>
      <p>
        {t('The key will act in')} <strong>{organizationOf(apiKey, organizations, t)}</strong>
        {t('.')}
      </p>
      <p>{t('Scope: {scope}', { scope: scope ? t(scope.name) : t('Unknown scope') })}</p>
      {replacedKey && (
        <p>
          <a href={`#api-key-${replacedKey.id}`}>
            <ReplacementReminder apiKey={replacedKey} />
          </a>
        </p>
      )}
      <p>
        {scope
          ? t(scope.abilities)
          : t('This key’s scope is unavailable. Revoke it and create a new key.')}
      </p>
      <p>
        <strong>{t('You won’t be able to see this key again.')}</strong>{' '}
        {t(
          'Store it somewhere safe, such as a password manager or your agent’s secret settings. If you lose it, revoke it and create a new one.',
        )}
      </p>
      <div className="secret">
        <label htmlFor="new-key-value" className="visually-hidden">
          {t('New API key')}
        </label>
        <input
          id="new-key-value"
          className="mono"
          readOnly
          value={apiKey.key}
          onFocus={(e) => e.currentTarget.select()}
          spellCheck={false}
        />
        <CopyButton text={apiKey.key} label={t('Copy key')} />
      </div>
      <p>{t('Check that it works:')}</p>
      <div className="code-block">
        {/* biome-ignore lint/a11y/useSemanticElements: preserve command formatting on the scrollable region. */}
        <pre
          data-layout-scroll="horizontal"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: keyboard users need to focus the scrolling element.
          tabIndex={0}
          role="region"
          aria-label={t('New API key test command')}
        >
          <code data-l10n-value="content">{curlExample(apiKey.key, publicUrl)}</code>
        </pre>
        <CopyButton text={curlExample(apiKey.key, publicUrl)} label={t('Copy command')} />
      </div>
      <h3>{t('Use this key with MCP')}</h3>
      {configStatus === 'loading' && <p role="status">{t('Loading MCP configuration…')}</p>}
      {configStatus === 'error' && (
        <div className="alert alert-error" role="alert">
          <p>{t('Could not load MCP configuration.')}</p>
          <button type="button" className="button button-small" onClick={onRetry}>
            {t('Try again')}
          </button>
        </div>
      )}
      {publicUrl && <McpConfig apiKey={apiKey.key} publicUrl={publicUrl} />}
      <button type="button" className="button button-primary" onClick={onDone}>
        {t('I’ve saved my key')}
      </button>
    </section>
  )
}

function McpConfig({ apiKey, publicUrl }: { apiKey: string; publicUrl: string }) {
  const { t } = useI18n()
  const url = new URL('/mcp', publicUrl).href
  const json = JSON.stringify(
    {
      mcpServers: {
        hourmere: { type: 'http', url, headers: { Authorization: `Bearer ${apiKey}` } },
      },
    },
    null,
    2,
  )
  // Match the documented Claude Code form; quote the URL for shells such as zsh.
  const command = `claude mcp add --transport http hourmere ${shellArgument(url)} \\\n  --header "Authorization: Bearer ${apiKey}"`
  const snippets = [
    { label: 'MCP client JSON', copy: 'Copy MCP JSON', value: json },
    { label: 'Claude Code command', copy: 'Copy Claude command', value: command },
  ] as const
  return (
    <>
      <p>
        {t(
          'Use the JSON in a client that supports remote MCP servers with HTTP headers, or run the Claude Code command. Configuration keys may vary by client.',
        )}
      </p>
      {snippets.map((snippet) => (
        <div className="code-block" key={snippet.label}>
          {/* biome-ignore lint/a11y/useSemanticElements: preserve formatting on the scrollable region. */}
          <pre
            data-layout-scroll="horizontal"
            // biome-ignore lint/a11y/noNoninteractiveTabindex: keyboard users need to focus the scrolling element.
            tabIndex={0}
            role="region"
            aria-label={t(snippet.label)}
          >
            <code data-l10n-value="content">{snippet.value}</code>
          </pre>
          <CopyButton text={snippet.value} label={t(snippet.copy)} />
        </div>
      ))}
    </>
  )
}

/** Identify the old key using only its safe list metadata. */
function ReplacementReminder({ apiKey }: { apiKey: ApiKey }) {
  const { t } = useI18n()
  return t('After testing the new key, revoke the old key “{0}” ({1}).', {
    '0': apiKey.name || t('Unnamed'),
    '1': apiKey.start ? `${apiKey.start}…` : '…',
  })
}

/** The name of the organization a key acts in. */
function organizationOf(
  apiKey: ApiKey,
  organizations: ReadonlyMap<string, string>,
  t: ReturnType<typeof useI18n>['t'],
) {
  const id = apiKey.metadata?.organizationId
  // Keys made before the server stored an organization on every key act in the personal one.
  if (typeof id !== 'string') return <span className="muted">{t('Personal organization')}</span>
  // A key stops working when its owner leaves the organization.
  return (
    organizations.get(id) ?? <span className="muted">{t('An organization you have left')}</span>
  )
}

function KeyTable({
  keys,
  organizations,
  organization,
  canReplace,
  creating,
  replacedKeyIds,
  onReplace,
  onRevoked,
}: {
  keys: ApiKey[]
  /** Organization names by id. */
  organizations: ReadonlyMap<string, string>
  organization: Me['organization']
  canReplace: boolean
  creating: boolean
  replacedKeyIds: readonly string[]
  onReplace: (key: ApiKey) => void
  onRevoked: (key: ApiKey) => void
}) {
  const { t, formatLocale: displayLocale } = useI18n()
  const { clock } = useAdminTimePreferences()

  const now = Date.now()
  return (
    <div className="table-container">
      <table className="table table-api-keys">
        <thead>
          <tr>
            <th scope="col">{t('Name')}</th>
            <th scope="col" className="fit nowrap">
              {t('Key')}
            </th>
            <th scope="col">{t('Organization')}</th>
            <th scope="col">{t('Scope')}</th>
            <th scope="col" className="fit nowrap">
              {t('Created')}
            </th>
            <th scope="col" className="fit nowrap">
              {t('Last used')}
            </th>
            <th scope="col" className="fit nowrap">
              {t('Expires')}
            </th>
            <th scope="col" className="fit">
              <span className="visually-hidden">{t('Actions')}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {keys.map((key) => (
            <tr key={key.id} id={`api-key-${key.id}`}>
              <th scope="row" data-label={t('Name')} className="user-content">
                {key.name ? (
                  <span data-l10n-value="name">{key.name}</span>
                ) : (
                  <span className="muted">{t('Unnamed')}</span>
                )}
                {!key.enabled && <span className="badge">{t('Disabled')}</span>}
                {replacedKeyIds.includes(key.id) && (
                  <p className="hint" role="status">
                    <ReplacementReminder apiKey={key} />
                  </p>
                )}
              </th>
              <td data-label={t('Key')} className="fit nowrap">
                <div className="table-value">
                  <code data-l10n-value="identifier">{key.start ? `${key.start}…` : '…'}</code>
                </div>
              </td>
              <td data-label={t('Organization')} className="user-content">
                <div className="table-value">{organizationOf(key, organizations, t)}</div>
              </td>
              <td data-label={t('Scope')}>
                <div className="table-value">{t(scopeOf(key)?.name ?? 'Unknown scope')}</div>
              </td>
              <td data-label={t('Created')} className="fit">
                <div className="table-value">{formatDate(key.createdAt, displayLocale, clock)}</div>
              </td>
              <td data-label={t('Last used')} className="fit">
                <div className="table-value">
                  {key.lastRequest ? (
                    formatDate(key.lastRequest, displayLocale, clock)
                  ) : (
                    <span className="muted">{t('Never used')}</span>
                  )}
                </div>
              </td>
              <td data-label={t('Expires')} className="fit">
                <div className="table-value">
                  {key.expiresAt === null ? (
                    <span className="muted">{t('Never')}</span>
                  ) : (
                    <>
                      {new Date(key.expiresAt).getTime() <= now && (
                        <span className="badge badge-danger">{t('Expired')}</span>
                      )}
                      {formatDate(key.expiresAt, displayLocale, clock)}
                    </>
                  )}
                </div>
              </td>
              <td className="actions">
                <ReplacementButton
                  apiKey={key}
                  organization={organization}
                  enabled={canReplace}
                  creating={creating}
                  onReplace={onReplace}
                />
                <RevokeButton apiKey={key} onRevoked={onRevoked} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function ReplacementButton({
  apiKey,
  organization,
  enabled,
  creating,
  onReplace,
}: {
  apiKey: ApiKey
  organization: Me['organization']
  enabled: boolean
  creating: boolean
  onReplace: (key: ApiKey) => void
}) {
  const { t } = useI18n()
  const hintId = useId()
  const knownScope = scopeOf(apiKey)
  const organizationId = apiKey.metadata?.organizationId
  const sameOrganization =
    organizationId === organization.id ||
    (typeof organizationId !== 'string' && organization.personal)
  const hint = !knownScope
    ? 'This key’s scope is unavailable. Revoke it and create a new key.'
    : !sameOrganization
      ? 'Switch to this key’s organization to create a replacement.'
      : creating
        ? 'Wait until key creation finishes before creating a replacement.'
        : !enabled
          ? 'Save your new key before creating another replacement.'
          : null

  return (
    <div className="api-key-replacement">
      <button
        type="button"
        className="button button-small button-wrap"
        disabled={hint !== null}
        aria-label={t('Create a replacement for {0}', {
          '0': apiKey.name || apiKey.start || t('Unnamed'),
        })}
        aria-describedby={hint ? hintId : undefined}
        onClick={() => onReplace(apiKey)}
      >
        {t('Create a replacement')}
      </button>
      {hint && (
        <p id={hintId} className="hint">
          {t(hint)}
        </p>
      )}
    </div>
  )
}

/** Revoking asks for confirmation in place: the button turns into Revoke / Cancel. */
function RevokeButton({ apiKey, onRevoked }: { apiKey: ApiKey; onRevoked: (key: ApiKey) => void }) {
  const { t, text, uiText: ui } = useI18n()

  const [confirming, setConfirming] = useState(false)
  const [revoking, setRevoking] = useState(false)
  const [error, setError] = useState<UiText | null>(null)
  const cancel = useRef<HTMLButtonElement>(null)
  const start = useRef<HTMLButtonElement>(null)
  const wasConfirming = useRef(false)
  const label = apiKey.name || apiKey.start || 'this key'
  const promptId = useId()

  // Focus follows the swap: to Cancel when asked, back to Revoke when cancelled.
  useEffect(() => {
    if (confirming) cancel.current?.focus()
    else if (wasConfirming.current) start.current?.focus()
    wasConfirming.current = confirming
  }, [confirming])

  async function revoke() {
    setRevoking(true)
    setError(null)
    try {
      await deleteApiKey(apiKey.id)
      onRevoked(apiKey)
    } catch (err) {
      setError(msg('Could not revoke the key. {0}', { '0': errorMessage(err) }))
      setRevoking(false)
    }
  }

  if (!confirming) {
    return (
      <button
        ref={start}
        type="button"
        className="button button-small button-quiet-danger"
        onClick={() => setConfirming(true)}
        aria-label={t('Revoke {0}', { '0': label })}
      >
        {t('Revoke')}
      </button>
    )
  }
  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset would bring form styling for two buttons
    <div
      className="confirm"
      role="group"
      aria-labelledby={promptId}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !revoking) {
          e.stopPropagation()
          setConfirming(false)
        }
      }}
    >
      <p id={promptId}>
        {text('Revoke “')}
        {label}
        {text('”? Anything using it stops working at once. This cannot be undone.')}
      </p>
      <div className="confirm-buttons">
        <button
          type="button"
          className="button button-small button-danger"
          onClick={revoke}
          disabled={revoking}
        >
          {revoking ? t('Revoking…') : t('Revoke key')}
        </button>
        <button
          ref={cancel}
          type="button"
          className="button button-small button-quiet"
          onClick={() => setConfirming(false)}
          disabled={revoking}
        >
          {t('Cancel')}
        </button>
      </div>
      {error && (
        <p className="alert alert-error" role="alert">
          {ui(error)}
        </p>
      )}
    </div>
  )
}
