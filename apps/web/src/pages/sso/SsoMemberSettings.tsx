import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { api, type Schemas } from '../../api/client.ts'
import { isOrganizationContextChanged, RequestError } from '../../api/errors.ts'
import { BreakableText } from '../../components/BreakableText.tsx'
import { ConfirmAction } from '../../components/ConfirmAction.tsx'
import { Field } from '../../components/forms.tsx'
import { PageSkeleton } from '../../components/PageSkeleton.tsx'
import { useI18n } from '../../i18n/runtime.tsx'
import type { MessageKey } from '../../i18n/translate.ts'
import { IDENTIFIER_INPUT } from '../../identifier-input.ts'
import { PATHS } from '../../paths.ts'
import { useMe, useSession } from '../../session.tsx'
import { completeOidcAttempt } from './member-protocol.ts'
import { SsoFreshProof } from './SsoFreshProof.tsx'
import {
  type SsoProofChallenge,
  SsoProofRequired,
  ssoAuthorizationUrl,
  unwrapSsoWrite,
} from './setup.ts'
import './sso-setup.css'

type Summary = Schemas['MeSso']
type Link = Summary['links'][number]
type Operation =
  | { kind: 'link'; providerId: string }
  | { kind: 'scim'; providerId: string; scimUserId?: string }
  | { kind: 'unlink'; providerId: string; link: Link }
type PendingProof = { operation: Operation; challenge: SsoProofChallenge }

const unavailable = 'Your team sign-in settings are unavailable.'
const staleLink = 'This SSO link request is unavailable. Start again.'
const staleClaim = 'This directory attachment could not be completed. Start again.'

export function SsoMemberSettings({
  callbackAttemptId,
  onDismissCallback,
  samlEnabled,
}: {
  callbackAttemptId: string | null | undefined
  onDismissCallback: () => void
  samlEnabled: boolean
}) {
  const { t } = useI18n()
  const { organization, sso, user } = useMe()
  const { refresh, confirmReload } = useSession()
  const [proof, setPending] = useState<PendingProof | null>(null)
  const [handoff, setAuthorization] = useState<{ url: string; operation: Operation } | null>(null)
  const [reviewClaim, setReviewClaim] = useState(false)
  const [directoryUserId, setDirectoryUserId] = useState('')
  const [busy, setBusy] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [summaryError, setSummaryError] = useState<MessageKey | null>(null)
  const [error, setError] = useState<MessageKey | null>(null)
  const [status, setStatus] = useState<MessageKey | null>(null)
  const request = useRef<AbortController | null>(null)
  const opener = useRef<HTMLElement | null>(null)
  const authorizeLink = useRef<HTMLAnchorElement>(null)
  const callbackHeading = useRef<HTMLHeadingElement>(null)
  const claimInput = useRef<HTMLInputElement>(null)
  const memberHeading = useRef<HTMLHeadingElement>(null)
  const callbackWasActive = useRef(false)
  const hasCallback = callbackAttemptId !== undefined
  const cannotRead = summaryError ?? (!sso ? unavailable : null)
  const callbackVisible = hasCallback && !refreshing && !cannotRead
  const completion = sso?.attempts.find(
    (attempt) =>
      callbackAttemptId === attempt.id &&
      attempt.phase === 'completion' &&
      attempt.mailboxProven &&
      Date.parse(attempt.expiresAt) > Date.now(),
  )
  // SAML completion uses the server's same-origin consent form. This callback is for OIDC.
  const completionProvider = sso?.providers.find(
    ({ id, protocol }) => id === completion?.providerId && protocol !== 'saml',
  )
  const claimProvider = sso?.providers.find(
    ({ id, protocol }) =>
      id === sso.scimClaimProviderId &&
      (samlEnabled || protocol !== 'saml') &&
      !sso.links.some(({ providerId }) => providerId === id),
  )
  const claimProviderId = claimProvider?.id
  const operationAvailable = useCallback(
    (operation: Operation) => operation.kind !== 'scim' || operation.providerId === claimProviderId,
    [claimProviderId],
  )
  const pending = proof && operationAvailable(proof.operation) ? proof : null
  const authorization = handoff && operationAvailable(handoff.operation) ? handoff.url : null
  const claimCompletion = completion?.scimEnrollment === true
  const confirmationProvider =
    claimCompletion && completionProvider?.id !== claimProviderId ? undefined : completionProvider

  useEffect(() => {
    setPending((current) => (current && operationAvailable(current.operation) ? current : null))
    setAuthorization((current) =>
      current && operationAvailable(current.operation) ? current : null,
    )
    setReviewClaim(false)
    setDirectoryUserId('')
  }, [operationAvailable])

  useLayoutEffect(() => {
    function reset() {
      request.current?.abort()
      request.current = null
      opener.current = null
      setPending(null)
      setAuthorization(null)
      setReviewClaim(false)
      setDirectoryUserId('')
      setBusy(false)
      setRefreshing(false)
      onDismissCallback()
    }
    window.addEventListener('pagehide', reset)
    return () => {
      request.current?.abort()
      request.current = null
      window.removeEventListener('pagehide', reset)
    }
  }, [onDismissCallback])

  useEffect(() => {
    if (callbackVisible) callbackHeading.current?.focus()
    if (!hasCallback && callbackWasActive.current) memberHeading.current?.focus()
    callbackWasActive.current = hasCallback
  }, [callbackVisible, hasCallback])

  useEffect(() => {
    if (authorization) authorizeLink.current?.focus()
    else if (!pending && !busy && opener.current) {
      const target = opener.current.isConnected ? opener.current : memberHeading.current
      target?.focus()
      opener.current = null
    }
  }, [authorization, pending, busy])

  useEffect(() => {
    if (reviewClaim) claimInput.current?.focus()
  }, [reviewClaim])

  async function readSummary(signal: AbortSignal) {
    setRefreshing(true)
    const updated = await refresh({ fresh: true })
    if (signal.aborted) return
    setRefreshing(false)
    setSummaryError(updated?.sso ? null : updated ? unavailable : 'Could not load SSO settings.')
  }

  async function run(action: (signal: AbortSignal) => Promise<void>, claim = false) {
    if (request.current) return
    const controller = new AbortController()
    request.current = controller
    setBusy(true)
    setError(null)
    setStatus(null)
    try {
      await action(controller.signal)
    } catch (cause) {
      if (controller.signal.aborted) return
      if (claim) {
        setError(staleClaim)
      } else if (isOrganizationContextChanged(cause)) {
        setSummaryError('Your space changed. Reload before making changes.')
      } else if (cause instanceof RequestError) {
        if (cause.status === 403 || cause.code === 'sso_disabled') setSummaryError(unavailable)
        else if (cause.code === 'sso_configuration_changed' || cause.code === 'sso_not_found')
          setSummaryError('These SSO settings changed. Reload before trying again.')
        else if (cause.code === 'sso_recovery_required')
          setError('Verify your Hourmere email before unlinking this sign-in method.')
        else setError('Could not save SSO settings.')
      } else setError('Could not save SSO settings.')
    } finally {
      if (request.current === controller) {
        request.current = null
        setBusy(false)
      }
    }
  }

  async function changeLink(operation: Operation, proofAttemptId?: string) {
    if (!operationAvailable(operation)) return
    if (!proofAttemptId && document.activeElement instanceof HTMLElement) {
      opener.current = document.activeElement
    }
    return run(async (signal) => {
      const options = {
        headers: { 'X-Expected-Organization-Id': organization.id },
        params: { path: { providerId: operation.providerId } },
        signal,
      }
      const proof = proofAttemptId ? { proofAttemptId } : {}
      const path = '/api/v1/team/sso/providers/{providerId}/link'
      try {
        if (operation.kind !== 'unlink') {
          const body =
            operation.kind === 'scim'
              ? {
                  ...proof,
                  claimIntent: 'scim_enrollment' as const,
                  scimUserId: operation.scimUserId,
                }
              : proof
          const result = await unwrapSsoWrite(api.POST(path, { ...options, body }))
          if (signal.aborted) return
          setAuthorization({ url: ssoAuthorizationUrl(result.url), operation })
          setPending(null)
        } else {
          const { id: linkId, generation: expectedLinkGeneration } = operation.link
          await unwrapSsoWrite(
            api.DELETE(path, { ...options, body: { linkId, expectedLinkGeneration, ...proof } }),
          )
          if (signal.aborted) return
          setPending(null)
          setStatus('Sign-in method unlinked.')
          await readSummary(signal)
        }
      } catch (cause) {
        if (signal.aborted) return
        setPending(null)
        if (cause instanceof SsoProofRequired) {
          if (proofAttemptId)
            setError(
              operation.kind === 'scim'
                ? staleClaim
                : 'This verification request expired. Start again.',
            )
          else if (cause.challenge.proofMethods.join() === 'mailbox')
            setPending({ operation, challenge: cause.challenge })
          else setError('Identity verification is unavailable.')
          return
        }
        throw cause
      }
    }, operation.kind === 'scim')
  }

  function confirmCallback() {
    if (!completion || !confirmationProvider || Date.parse(completion.expiresAt) <= Date.now()) {
      onDismissCallback()
      setError(claimCompletion ? staleClaim : staleLink)
      return
    }
    void run(async (signal) => {
      try {
        const result = await completeOidcAttempt(completion.id, signal)
        if (signal.aborted) return
        if (result.kind !== 'redirect' || result.path !== PATHS.settings) {
          setError(claimCompletion ? staleClaim : staleLink)
        } else {
          setStatus(claimCompletion ? 'Directory account attached.' : 'Sign-in method linked.')
          await readSummary(signal)
        }
      } catch (cause) {
        if (signal.aborted) return
        if (cause instanceof RequestError && cause.status === 429) {
          setError('Too many requests. Wait a minute and try again.')
          return
        }
        if (claimCompletion) setError(staleClaim)
        else if (cause instanceof RequestError && cause.status === 403) setSummaryError(unavailable)
        else setError(staleLink)
      }
      if (!signal.aborted) onDismissCallback()
    })
  }

  const providers =
    sso?.providers.filter(({ protocol }) => samlEnabled || protocol !== 'saml') ?? []
  const links = sso?.links ?? []
  const unlinked = providers.filter(({ id }) => !links.some(({ providerId }) => providerId === id))
  const actionsBlocked = busy || pending !== null || authorization !== null || hasCallback

  function methodAction(operation: Operation, name: string) {
    const link = operation.kind === 'link'
    return (
      <ConfirmAction
        label={link ? 'Link account' : 'Unlink account'}
        className={link ? '' : 'button-quiet-danger'}
        accessibleLabel={t(link ? 'Link account ({name})' : 'Unlink account ({name})', { name })}
        prompt={link ? 'Link this sign-in method?' : 'Unlink this sign-in method?'}
        confirmLabel={link ? 'Link account' : 'Unlink account'}
        busyLabel="Working…"
        failure="Could not save SSO settings."
        onConfirm={() => changeLink(operation)}
      />
    )
  }

  return (
    <section className="panel stack sso-member-settings" aria-labelledby="sso-member-heading">
      <h2 id="sso-member-heading" ref={memberHeading} tabIndex={-1}>
        {t('Your team sign-in')}
      </h2>
      {status && <p role="status">{t(status)}</p>}
      {error && (
        <p className="alert alert-error" role="alert">
          {t(error)}
        </p>
      )}
      {refreshing ? (
        <PageSkeleton label="Loading SSO settings…" />
      ) : cannotRead ? (
        <div className="alert alert-error notice">
          <p role="status">{t(cannotRead)}</p>
          {cannotRead === 'Your space changed. Reload before making changes.' ? (
            <button className="button" type="button" onClick={confirmReload}>
              {t('Reload team')}
            </button>
          ) : (
            <button className="button" type="button" onClick={() => void run(readSummary)}>
              {t('Try again')}
            </button>
          )}
        </div>
      ) : (
        <>
          {hasCallback && (
            <div className="stack">
              <h3 ref={callbackHeading} tabIndex={-1}>
                {t(claimCompletion ? 'Confirm your directory attachment' : 'Confirm your SSO link')}
              </h3>
              {confirmationProvider ? (
                <p className="user-content">
                  {claimCompletion
                    ? t(
                        'Attach the directory record verified for {email} using {name}? Your directory can suspend or remove your access to this team.',
                        { email: user.email, name: confirmationProvider.displayName },
                      )
                    : t('Link {name} to your Hourmere account for this team?', {
                        name: confirmationProvider.displayName,
                      })}
                </p>
              ) : (
                <p className="alert alert-error" role="alert">
                  {t(claimCompletion ? staleClaim : staleLink)}
                </p>
              )}
              <div className="form-actions">
                {confirmationProvider && (
                  <button
                    className="button button-primary"
                    type="button"
                    disabled={busy}
                    onClick={confirmCallback}
                  >
                    {t(claimCompletion ? 'Confirm directory attachment' : 'Confirm link')}
                  </button>
                )}
                <button
                  className="button button-quiet"
                  type="button"
                  disabled={busy}
                  onClick={onDismissCallback}
                >
                  {t('Cancel')}
                </button>
              </div>
            </div>
          )}
          {pending && (
            <SsoFreshProof
              key={pending.challenge.attemptId}
              challenge={pending.challenge}
              organizationId={organization.id}
              stepUpProviders={[]}
              busy={busy}
              {...(pending.operation.kind === 'scim' && {
                title: 'Verify your Hourmere email to attach your directory account.' as const,
              })}
              onRetry={() => void changeLink(pending.operation, pending.challenge.attemptId)}
              onCancel={() => setPending(null)}
            />
          )}
          {authorization && (
            <div className="form-actions">
              <a
                className="button button-primary"
                href={authorization}
                ref={authorizeLink}
                rel="noreferrer"
                data-private
              >
                {t('Continue to identity provider')}
              </a>
              <button
                className="button button-quiet"
                type="button"
                onClick={() => setAuthorization(null)}
              >
                {t('Cancel')}
              </button>
            </div>
          )}
          <fieldset
            className="form-fieldset"
            disabled={actionsBlocked || reviewClaim}
            inert={(actionsBlocked && !busy) || reviewClaim}
          >
            <p className="hint">
              {t(
                'Manage how you sign in to this team. You can still use your usual sign-in for your personal space.',
              )}
            </p>
            {unlinked.length === 0 && links.length === 0 ? (
              <p>{t('No team sign-in methods are available.')}</p>
            ) : (
              <ul className="stack sso-member-methods">
                {unlinked.map(({ id, displayName }) => (
                  <li key={id}>
                    <p className="user-content">
                      <BreakableText>{displayName}</BreakableText>
                    </p>
                    {methodAction({ kind: 'link', providerId: id }, displayName)}
                  </li>
                ))}
                {links.map((link) => {
                  const name =
                    providers.find(({ id }) => id === link.providerId)?.displayName ??
                    t('Identity provider ({id})', { id: link.providerId })
                  return (
                    <li key={link.id}>
                      <div className="sso-link-reference">
                        <p className="user-content">
                          <BreakableText>{name}</BreakableText>
                        </p>
                        <p className="hint">
                          {t('Identity link ID')} <code data-private>{link.id}</code>
                        </p>
                      </div>
                      {methodAction({ kind: 'unlink', providerId: link.providerId, link }, name)}
                    </li>
                  )
                })}
              </ul>
            )}
          </fieldset>
          {claimProvider &&
            status !== 'Directory account attached.' &&
            !actionsBlocked &&
            (reviewClaim ? (
              <form
                className="stack"
                onSubmit={(event) => {
                  event.preventDefault()
                  const scimUserId = directoryUserId.trim()
                  setReviewClaim(false)
                  setDirectoryUserId('')
                  void changeLink({
                    kind: 'scim',
                    providerId: claimProvider.id,
                    ...(scimUserId && { scimUserId }),
                  })
                }}
              >
                <p className="hint">
                  {t(
                    'After you attach your directory account, your directory can suspend or remove your access to this team.',
                  )}
                </p>
                <Field
                  id="scim-directory-user"
                  label={t('Directory User ID')}
                  optional
                  hint={t(
                    'Use the ID supplied by your team owner, or leave it blank to use your verified Hourmere email.',
                  )}
                >
                  {(control) => (
                    <input
                      {...control}
                      ref={claimInput}
                      value={directoryUserId}
                      onChange={(event) => setDirectoryUserId(event.currentTarget.value)}
                      autoComplete="off"
                      {...IDENTIFIER_INPUT}
                      maxLength={36}
                      pattern="[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"
                      data-private
                    />
                  )}
                </Field>
                <div className="form-actions">
                  <button type="submit" className="button button-primary">
                    {t('Verify and continue')}
                  </button>
                  <button
                    type="button"
                    className="button button-quiet"
                    onClick={() => {
                      setReviewClaim(false)
                      setDirectoryUserId('')
                      memberHeading.current?.focus()
                    }}
                  >
                    {t('Cancel')}
                  </button>
                </div>
              </form>
            ) : (
              <div className="form-actions">
                <button type="button" className="button" onClick={() => setReviewClaim(true)}>
                  {t('Attach directory account')}
                </button>
              </div>
            ))}
        </>
      )}
    </section>
  )
}
