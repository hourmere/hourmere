import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { useAdminTimePreferences } from '../admin-time-preferences.ts'
import { api, type Schemas, unwrap } from '../api/client.ts'
import { RequestError } from '../api/errors.ts'
import { EmptyState } from '../components/EmptyState.tsx'
import { Field } from '../components/forms.tsx'
import { PageSkeleton } from '../components/PageSkeleton.tsx'
import { RowFact } from '../components/RowFact.tsx'
import { UserContentList } from '../components/UserContent.tsx'
import { useI18n } from '../i18n/runtime.tsx'
import type { MessageKey } from '../i18n/translate.ts'
import { PATHS } from '../paths.ts'
import { dateTimeFormatter } from '../time-preferences.ts'
import { SsoFreshProof } from './sso/SsoFreshProof.tsx'
import { type SsoProofChallenge, SsoProofRequired, unwrapSsoWrite } from './sso/setup.ts'

type Binding = Schemas['ScimSsoBindingRead']
type Provider = Schemas['MeSso']['providers'][number]
type Operation =
  | { kind: 'binding'; providerId: string | null; expectedRevision: number }
  | {
      kind: 'renew'
      scimUserId: string
      predecessorClaimId: string
      expectedAdmissionRevision: number
      expectedBindingRevision: number
    }
type Read = { kind: 'loading' | 'forbidden' | 'failed' } | { kind: 'ready'; binding: Binding }

const bindingPath = '/api/v1/organizations/{organizationId}/provisioning/sso-binding'
const renewalPath =
  '/api/v1/organizations/{organizationId}/provisioning/users/{scimUserId}/renew-claim'
const claimLabels = new Map<string, MessageKey>([
  ['awaiting_member_confirmation', 'Awaiting member confirmation'],
  ['role_ineligible', 'Role ineligible'],
  ['awaiting_invitation_acceptance', 'Awaiting invitation acceptance'],
  ['resolve_duplicate_invitations', 'Resolve duplicate invitations'],
  ['replace_invitation', 'Replace invitation'],
  ['competing_directory_entries', 'Competing directory entries'],
  ['expired', 'Claim expired'],
  ['invalidated', 'Claim invalidated'],
  ['retired', 'Directory record retired'],
  ['completed', 'Directory account attached'],
  ['directory_inactive', 'Directory record inactive'],
  ['pending', 'Claim pending'],
])
// These wait for someone to act on them; the other states resolve on their own or are final.
const attentionStates = new Set([
  'role_ineligible',
  'resolve_duplicate_invitations',
  'replace_invitation',
  'competing_directory_entries',
  'expired',
  'invalidated',
  'directory_inactive',
])
const claimBadge = (status: string) =>
  status === 'completed'
    ? 'badge badge-success'
    : attentionStates.has(status)
      ? 'badge badge-warning'
      : 'badge'
const invitationStates = new Set([
  'awaiting_invitation_acceptance',
  'resolve_duplicate_invitations',
  'replace_invitation',
])
const claimGuidance = new Map<string, MessageKey>([
  ['pending', 'Review team members and invitations for the next step.'],
  ['directory_inactive', 'Ask your directory operator to review this entry.'],
  ['invalidated', 'Ask your directory operator to check for a current record.'],
  ['retired', 'Ask your directory operator to check for a current record.'],
])

export function ScimDirectoryClaims({
  organizationId,
  canWrite,
  providers,
  stepUpProviders,
  timeZone,
}: {
  organizationId: string
  canWrite: boolean
  providers: Provider[]
  stepUpProviders: Provider[]
  timeZone?: string | undefined
}) {
  const { t, formatLocale } = useI18n()
  const { clock } = useAdminTimePreferences()
  const [cursors, setCursors] = useState<(string | undefined)[]>([undefined])
  const cursor = cursors.at(-1)
  const [version, setVersion] = useState(0)
  const [read, setRead] = useState<Read>({ kind: 'loading' })
  const [selection, setSelection] = useState<string | null>(null)
  const [pending, setPending] = useState<{
    operation: Operation
    challenge: SsoProofChallenge
  } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const [status, setStatus] = useState<MessageKey | null>(null)
  const request = useRef<AbortController | null>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const opener = useRef<HTMLElement | null>(null)
  const date = dateTimeFormatter(
    formatLocale,
    {
      calendar: 'gregory',
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone,
    },
    clock,
  )

  useLayoutEffect(() => {
    function abort() {
      request.current?.abort()
      request.current = null
    }
    function reset() {
      abort()
      opener.current = null
      setPending(null)
      setBusy(false)
      setSelection(null)
    }
    window.addEventListener('pagehide', reset)
    return () => {
      window.removeEventListener('pagehide', reset)
      abort()
    }
  }, [])

  // A manual refresh or successful write increments version to reread the current page.
  // biome-ignore lint/correctness/useExhaustiveDependencies: see above
  useEffect(() => {
    const controller = new AbortController()
    void unwrap(
      api.GET(bindingPath, {
        headers: { 'X-Expected-Organization-Id': organizationId },
        params: { path: { organizationId }, query: { cursor } },
        cache: 'no-store',
        signal: controller.signal,
      }),
    )
      .then((binding) => {
        if (!controller.signal.aborted) setRead({ kind: 'ready', binding })
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) {
          setRead({
            kind:
              cause instanceof RequestError && [401, 403, 404, 409].includes(cause.status)
                ? 'forbidden'
                : 'failed',
          })
        }
      })
    return () => controller.abort()
  }, [organizationId, cursor, version])

  useEffect(() => {
    if (busy || pending || !opener.current) return
    const target =
      opener.current.isConnected && read.kind === 'ready' ? opener.current : heading.current
    target?.focus()
    opener.current = null
  }, [busy, pending, read.kind])

  function loadPage(next: (string | undefined)[]) {
    setRead({ kind: 'loading' })
    setCursors(next)
    setSelection(null)
    setError(false)
    setVersion((v) => v + 1)
    heading.current?.focus()
  }

  async function write(operation: Operation, proofAttemptId?: string) {
    if (!canWrite || read.kind !== 'ready' || request.current) return
    if (!proofAttemptId && document.activeElement instanceof HTMLElement) {
      opener.current = document.activeElement
    }
    const controller = new AbortController()
    request.current = controller
    setBusy(true)
    setError(false)
    setStatus(null)
    const options = {
      headers: { 'X-Expected-Organization-Id': organizationId },
      signal: controller.signal,
    }
    const proof = proofAttemptId ? { proofAttemptId } : {}
    try {
      if (operation.kind === 'binding') {
        const { providerId, expectedRevision } = operation
        await unwrapSsoWrite(
          api.PUT(bindingPath, {
            ...options,
            params: { path: { organizationId } },
            body: { providerId, expectedRevision, ...proof },
          }),
        )
      } else {
        const {
          scimUserId,
          predecessorClaimId,
          expectedAdmissionRevision,
          expectedBindingRevision,
        } = operation
        await unwrapSsoWrite(
          api.POST(renewalPath, {
            ...options,
            params: { path: { organizationId, scimUserId } },
            body: {
              predecessorClaimId,
              expectedAdmissionRevision,
              expectedBindingRevision,
              ...proof,
            },
          }),
        )
      }
      if (controller.signal.aborted) return
      setPending(null)
      setStatus(
        operation.kind === 'binding' ? 'Directory binding saved.' : 'Directory claim renewed.',
      )
      loadPage(cursors)
    } catch (cause) {
      if (controller.signal.aborted) return
      if (cause instanceof SsoProofRequired) {
        setPending({ operation, challenge: cause.challenge })
      } else {
        setPending(null)
        setError(true)
      }
    } finally {
      if (request.current === controller) {
        request.current = null
        setBusy(false)
      }
    }
  }

  const binding = read.kind === 'ready' ? read.binding : null
  if (binding && (!binding.claims || !binding.connectionId || binding.revision === null))
    return null
  const claims = binding?.claims
  const bound = providers.find(({ id }) => id === binding?.providerId)
  const selectionId = selection ?? binding?.providerId ?? ''
  const options = providers.filter(
    ({ protocol }) => protocol !== 'saml' || claims?.samlProviderSelection === true,
  )
  const names = new Map<string, number>()
  for (const { displayName } of options) names.set(displayName, (names.get(displayName) ?? 0) + 1)
  const providerLabel = ({ id, displayName }: Provider) =>
    (names.get(displayName) ?? 0) > 1 ? `${displayName} · ${id}` : displayName
  const blocked = busy || pending !== null || error
  const announcement =
    read.kind === 'forbidden' ? 'Directory claim settings are unavailable in this team.' : status

  return (
    <section className="panel stack" aria-labelledby="scim-directory-heading">
      <h2 id="scim-directory-heading" tabIndex={-1} ref={heading}>
        {t('Directory claims')}
      </h2>
      <p role="status" className={announcement ? undefined : 'visually-hidden'}>
        {announcement && t(announcement)}
      </p>
      {read.kind === 'loading' && <PageSkeleton label="Loading directory claims…" />}
      {(read.kind === 'failed' || error) && (
        <div className="alert alert-error notice">
          <p role="alert">
            {t(
              error
                ? 'Could not change directory claim settings. Refresh and try again.'
                : 'Could not load directory claims.',
            )}
          </p>
          <button className="button" type="button" onClick={() => loadPage(cursors)}>
            {t('Try again')}
          </button>
        </div>
      )}
      {binding && claims && binding.revision !== null && (
        <>
          <dl className="details">
            <dt>{t('Current SSO connection')}</dt>
            <dd className="user-content">
              {bound ? (
                <bdi>{providerLabel(bound)}</bdi>
              ) : (
                t(
                  binding.providerId
                    ? 'Directory binding unavailable'
                    : 'No SSO connection selected',
                )
              )}
              {bound && !claims.providerAvailable && (
                <p className="hint">{t('Directory binding unavailable')}</p>
              )}
            </dd>
          </dl>
          {pending && canWrite && (
            <SsoFreshProof
              key={pending.challenge.attemptId}
              challenge={pending.challenge}
              organizationId={organizationId}
              stepUpProviders={stepUpProviders}
              title="Confirm your identity to change directory claim settings."
              busy={busy}
              onRetry={() => void write(pending.operation, pending.challenge.attemptId)}
              onCancel={() => setPending(null)}
            />
          )}
          {canWrite && (
            <form
              onSubmit={(event) => {
                event.preventDefault()
                if (blocked || selection === null || selectionId === (binding.providerId ?? ''))
                  return
                const expectedRevision = binding.revision
                if (expectedRevision === null) return
                void write({ kind: 'binding', providerId: selectionId || null, expectedRevision })
              }}
            >
              <fieldset className="form-fieldset" disabled={blocked}>
                <Field id="scim-directory-provider" label={t('SSO connection')}>
                  {(control) => (
                    <select
                      {...control}
                      value={selectionId}
                      onChange={(event) => setSelection(event.currentTarget.value)}
                    >
                      <option value="">{t('No SSO connection selected')}</option>
                      {binding.providerId &&
                        !options.some(({ id }) => id === binding.providerId) && (
                          <option value={binding.providerId} disabled>
                            {t('Directory binding unavailable')}
                          </option>
                        )}
                      {options.map((provider) => (
                        <option key={provider.id} value={provider.id}>
                          {providerLabel(provider)}
                        </option>
                      ))}
                    </select>
                  )}
                </Field>
                <div className="form-actions">
                  <button
                    type="submit"
                    className="button button-primary"
                    disabled={selectionId === (binding.providerId ?? '')}
                  >
                    {t('Save binding')}
                  </button>
                </div>
              </fieldset>
            </form>
          )}
          {claims.items.length === 0 ? (
            <EmptyState title={t('No directory claims on this page.')} />
          ) : (
            <ul
              className="row-list row-list-plain"
              // biome-ignore lint/a11y/noRedundantRoles: Safari drops list semantics without markers.
              role="list"
              aria-labelledby="scim-directory-heading"
            >
              {claims.items.map((claim) => {
                const guidance = claimGuidance.get(claim.status)
                const renewable = claim.status === 'expired' && claim.renewable
                return (
                  <li key={claim.scimUserId} className="row row-stack">
                    <div className="row-body">
                      <div className="row-title">
                        <span className="row-name scim-id-name">
                          <span className="visually-hidden">{`${t('Directory User ID')} `}</span>
                          <code className="user-content" data-private>
                            {claim.scimUserId}
                          </code>
                        </span>
                        <span className={claimBadge(claim.status)}>
                          {t(claimLabels.get(claim.status) ?? 'Claim status unavailable')}
                        </span>
                      </div>
                      <div className="row-meta row-meta-wrap">
                        <RowFact label={t('Claim expiry')} showLabel>
                          <time dateTime={claim.expiresAt}>
                            {date.format(new Date(claim.expiresAt))}
                          </time>
                        </RowFact>
                        {claim.relatedScimUserIds.length > 0 && (
                          <RowFact
                            label={t('Related directory User IDs')}
                            showLabel
                            className="row-long"
                          >
                            <UserContentList
                              values={claim.relatedScimUserIds}
                              renderValue={(id) => (
                                <code className="user-content" data-private>
                                  {id}
                                </code>
                              )}
                            />
                          </RowFact>
                        )}
                      </div>
                      {invitationStates.has(claim.status) && (
                        <p className="row-note">
                          <Link to={`${PATHS.teamMembers}#pending-invitations-heading`}>
                            {t('Review team invitations')}
                          </Link>
                        </p>
                      )}
                      {claim.status === 'role_ineligible' && (
                        <p className="row-note">
                          <Link to={`${PATHS.teamMembers}#team-members`}>
                            {t('Review team members')}
                          </Link>
                        </p>
                      )}
                      {claim.status === 'awaiting_member_confirmation' && (
                        <p className="row-note">
                          {t(
                            claims.providerAvailable
                              ? 'Share the directory User ID with the member so they can review their team sign-in settings.'
                              : canWrite
                                ? 'Select an available SSO connection before sharing the directory User ID.'
                                : 'Ask a team owner to select an available SSO connection.',
                          )}
                        </p>
                      )}
                      {claim.status === 'competing_directory_entries' && (
                        <p className="row-note">
                          {t('Ask your directory operator to review the related entries.')}
                        </p>
                      )}
                      {guidance && <p className="row-note">{t(guidance)}</p>}
                      {claim.status === 'expired' && !claim.renewable && (
                        <p className="row-note">
                          {t(
                            'Review the SSO connection and ask your directory operator to check this entry.',
                          )}
                        </p>
                      )}
                      {renewable && !canWrite && (
                        <p className="row-note">{t('Ask a team owner to renew this claim.')}</p>
                      )}
                    </div>
                    {renewable &&
                      canWrite &&
                      claim.claimId &&
                      claim.expectedAdmissionRevision !== undefined && (
                        <div className="row-actions">
                          <button
                            type="button"
                            className="button button-small"
                            disabled={blocked}
                            aria-label={t('Renew claim for {id}', { id: claim.scimUserId })}
                            onClick={() => {
                              if (
                                binding.revision === null ||
                                !claim.claimId ||
                                claim.expectedAdmissionRevision === undefined
                              )
                                return
                              void write({
                                kind: 'renew',
                                scimUserId: claim.scimUserId,
                                predecessorClaimId: claim.claimId,
                                expectedAdmissionRevision: claim.expectedAdmissionRevision,
                                expectedBindingRevision: binding.revision,
                              })
                            }}
                          >
                            {t('Renew claim')}
                          </button>
                        </div>
                      )}
                  </li>
                )
              })}
            </ul>
          )}
          {(cursors.length > 1 || claims.nextCursor) && (
            <div className="form-actions">
              {cursors.length > 1 && (
                <button
                  className="button"
                  type="button"
                  disabled={busy || pending !== null}
                  onClick={() => loadPage(cursors.slice(0, -1))}
                >
                  {t('Previous page')}
                </button>
              )}
              {claims.nextCursor && (
                <button
                  className="button"
                  type="button"
                  disabled={busy || pending !== null}
                  onClick={() => loadPage([...cursors, claims.nextCursor ?? undefined])}
                >
                  {t('Next page')}
                </button>
              )}
            </div>
          )}
        </>
      )}
    </section>
  )
}
