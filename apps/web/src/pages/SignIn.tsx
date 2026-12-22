import { type FormEvent, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Link, Navigate, useSearchParams } from 'react-router'
import { type SocialProvider, sendSignInLink, startSocialSignIn } from '../api/auth.ts'
import { api, type Schemas, unwrap } from '../api/client.ts'
import { errorMessage, RequestError } from '../api/errors.ts'
import { goTo } from '../browser.ts'
import { EmailDeliveryHint } from '../components/EmailDeliveryHint.tsx'
import { LegalLinks } from '../components/LegalLinks.tsx'
import { Logo } from '../components/Logo.tsx'
import { SocialSignInButton } from '../components/SocialSignInButton.tsx'
import { type Loaded, useLoad, usePageTitle } from '../hooks.ts'
import { InterfaceScope, LanguageSwitcher, useI18n } from '../i18n/runtime.tsx'
import { msg, type UiText } from '../i18n/translate.ts'
import { safeNextPath, signInPath } from '../next-path.ts'
import { PATHS } from '../paths.ts'
import { emailError } from '../public/validation.ts'
import { PageStatus, useSession } from '../session.tsx'
import { oidcAttemptId, rememberOidcReturnFragment } from './sso/member-protocol.ts'
import { ssoAuthorizationUrl } from './sso/setup.ts'

const PROVIDERS: SocialProvider[] = ['google', 'microsoft']

const loadInstance = (signal: AbortSignal) => unwrap(api.GET('/api/v1/instance', { signal }))

const INTERRUPTED = 'That sign-in attempt expired or was interrupted. Please try again.'
const USE_EMAIL_LINK = 'Sign in with an email link instead.'
const COULD_NOT_CREATE_ACCOUNT = 'Your account could not be created. Please try again.'
const COULD_NOT_SIGN_IN = 'You could not be signed in. Please try again.'
const NO_NEW_ACCOUNT = 'This Hourmere instance does not accept new accounts for that email address.'
const RATE_LIMITED = 'Too many requests. Please wait and try again later.'

// Better Auth sends people back with ?error=CODE (and an error_description, which is never
// shown: anyone can put text in a link to this page). Codes are matched case-insensitively,
// in a Map: the code comes from the URL, and a plain object would answer `constructor` or
// `__proto__` with what it inherits.
const SIGN_IN_ERRORS = new Map<string, UiText>(
  Object.entries({
    invalid_token:
      'That sign-in link is invalid, has expired or was already used. Request a new one below.',
    expired_token: 'That sign-in link has expired. Request a new one below.',
    email_not_verified: msg('Your sign-in provider did not confirm your email address. {0}', {
      '0': msg(USE_EMAIL_LINK),
    }),
    email_not_found: msg('Your sign-in provider did not share your email address. {0}', {
      '0': msg(USE_EMAIL_LINK),
    }),
    access_denied: 'Sign-in was cancelled.',
    state_mismatch: INTERRUPTED,
    state_not_found: INTERRUPTED,
    please_restart_the_process: INTERRUPTED,
    invalid_callback_request: INTERRUPTED,
    invalid_code: INTERRUPTED,
    no_code: INTERRUPTED,
    account_not_linked: msg('This email address already has an account. {0}', {
      '0': msg(USE_EMAIL_LINK),
    }),
    unable_to_link_account: msg('This sign-in could not be connected to your account. {0}', {
      '0': msg(USE_EMAIL_LINK),
    }),
    email_does_not_match: msg("That account's email address does not match yours. {0}", {
      '0': msg(USE_EMAIL_LINK),
    }),
    account_already_linked_to_different_user: msg(
      'That sign-in account is already connected to another Hourmere account. {0}',
      { '0': msg(USE_EMAIL_LINK) },
    ),
    unable_to_get_user_info:
      'Your sign-in provider did not send your account details. Please try again.',
    // The magic link says failed_to_…, the provider callback unable_to_….
    failed_to_create_user: COULD_NOT_CREATE_ACCOUNT,
    unable_to_create_user: COULD_NOT_CREATE_ACCOUNT,
    failed_to_create_session: COULD_NOT_SIGN_IN,
    unable_to_create_session: COULD_NOT_SIGN_IN,
    // Also SIGNUP_DISABLED, the instance's sign-up policy (codes are matched
    // case-insensitively); existing accounts can always sign in.
    signup_disabled: NO_NEW_ACCOUNT,
    new_user_signup_disabled: NO_NEW_ACCOUNT,
  }),
)

/** What to tell someone sent back to sign-in with `?error=code`; null without an error. */
export function describeSignInError(code: string | null): UiText | null {
  if (code === null) return null
  const known = SIGN_IN_ERRORS.get(code.toLowerCase())
  if (known) return known
  // Unknown codes are named so people can report them, but only if they look like codes.
  const shown = /^[A-Za-z0-9_.-]{1,64}$/.test(code) ? ` (${code})` : ''
  return msg('Sign-in did not work{0}. Please try again.', { '0': shown })
}

type Phase =
  | { kind: 'form'; error: UiText | null }
  | { kind: 'sending' }
  | { kind: 'sent'; email: string }

type ResendState = 'idle' | 'sending' | 'success' | 'limited' | 'error'

export function SignInPage() {
  const { state } = useSession()
  const [params] = useSearchParams()
  const next = safeNextPath(params.get('next'))
  if (state.status === 'loading') return <SignInLoading />
  if (state.status === 'signed-in') return <Navigate to={next} replace />
  const expired = state.status === 'signed-out' && state.reason === 'expired'
  return <SignInEntry next={next} expired={expired} />
}

function SignInLoading() {
  const { t } = useI18n()
  usePageTitle('Sign in')
  return <PageStatus>{t('Loading…')}</PageStatus>
}

function SignInEntry({ next, expired }: { next: string; expired: boolean }) {
  const [instance] = useLoad(loadInstance)
  const [params] = useSearchParams()
  const sso = params.getAll('sso')
  const samlValues = params.getAll('saml')
  const saml = samlValues.length === 1 && samlValues[0] === '1'
  const ssoAvailable =
    instance.status === 'ready' &&
    (saml
      ? instance.data.ssoSamlEnabled === true
      : samlValues.length === 0 && instance.data.ssoOidcEnabled === true)
  const ssoProvider = ssoAvailable && sso.length === 1 ? oidcAttemptId(sso[0]) : null
  return (
    <InterfaceScope surface={saml && ssoProvider ? 'public' : 'admin'} fallback={<SignInLoading />}>
      <SignInForm
        next={next}
        expired={expired}
        instance={instance}
        saml={saml}
        ssoProvider={ssoProvider}
      />
    </InterfaceScope>
  )
}

/**
 * `next`: where to land once signed in, already checked to be a path on this site.
 * `expired`: the session ended while the app was open (not on a first visit).
 */
function SignInForm({
  next,
  expired,
  instance,
  saml,
  ssoProvider,
}: {
  next: string
  expired: boolean
  instance: Loaded<Schemas['Instance']>
  saml: boolean
  ssoProvider: string | null
}) {
  const { t, text, ui } = useI18n()
  usePageTitle('Sign in')

  const [params, setParams] = useSearchParams()
  const [phase, setPhase] = useState<Phase>(() => ({
    kind: 'form',
    error: describeSignInError(params.get('error')),
  }))
  const [email, setEmail] = useState('')
  const [redirecting, setRedirecting] = useState<SocialProvider | null>(null)
  const [openingSso, setOpeningSso] = useState(false)
  const ssoRequest = useRef<{
    controller: AbortController
    providerId: string
    saml: boolean
    next: string
  } | null>(null)
  const ssoButton = useRef<HTMLButtonElement>(null)
  const restoreSsoFocus = useRef(false)
  const [resend, setResend] = useState<ResendState>('idle')
  const resendInFlight = useRef(false)
  const resendButton = useRef<HTMLButtonElement>(null)
  const restoreResendFocus = useRef(false)
  const sentHeading = useRef<HTMLHeadingElement>(null)
  const emailInput = useRef<HTMLInputElement>(null)
  const submitButton = useRef<HTMLButtonElement>(null)
  const restoreSubmitFocus = useRef(false)
  const focusEmail = useRef(false)

  useLayoutEffect(() => () => ssoRequest.current?.controller.abort(), [])
  useLayoutEffect(() => {
    const pending = ssoRequest.current
    if (
      !pending ||
      (pending.providerId === ssoProvider && pending.saml === saml && pending.next === next)
    )
      return
    pending.controller.abort()
    ssoRequest.current = null
    setOpeningSso(false)
  }, [next, saml, ssoProvider])
  useEffect(() => {
    if (!ssoProvider) return
    function restoreAfterProvider(event: PageTransitionEvent) {
      if (!event.persisted || !ssoRequest.current) return
      ssoRequest.current.controller.abort()
      ssoRequest.current = null
      setOpeningSso(false)
    }
    window.addEventListener('pageshow', restoreAfterProvider)
    return () => window.removeEventListener('pageshow', restoreAfterProvider)
  }, [ssoProvider])

  // The error was read into state above; take it out of the address bar so a reload or a
  // bookmark does not show it again.
  useEffect(() => {
    if (!params.has('error') && !params.has('error_description')) return
    const rest = new URLSearchParams(params)
    rest.delete('error')
    rest.delete('error_description')
    setParams(rest, { replace: true })
  }, [params, setParams])

  useEffect(() => {
    if (phase.kind === 'sent') sentHeading.current?.focus()
    else if (phase.kind === 'form' && focusEmail.current) {
      emailInput.current?.focus()
      focusEmail.current = false
    }
    if (phase.kind === 'form' && restoreSubmitFocus.current) {
      // A disabled submit button loses focus in Chrome, just like the resend button.
      if (document.activeElement === document.body) submitButton.current?.focus()
      restoreSubmitFocus.current = false
    }
  }, [phase.kind])

  useEffect(() => {
    if (resend === 'sending' || !restoreResendFocus.current) return
    // Chrome blurs a focused button when it becomes disabled. Restore that lost
    // focus after rendering it enabled, unless the user has focused another control.
    if (document.activeElement === document.body) resendButton.current?.focus()
    restoreResendFocus.current = false
  }, [resend])

  useEffect(() => {
    if (openingSso || !restoreSsoFocus.current) return
    if (document.activeElement === document.body) ssoButton.current?.focus()
    restoreSsoFocus.current = false
  }, [openingSso])

  // Better Auth comes back here (keeping `next`) when the link or the provider fails.
  const redirects = { callbackURL: next, errorCallbackURL: signInPath(next) }
  const joiningTeam = new URL(next, 'https://app.invalid').pathname === PATHS.join
  const providers =
    instance.status === 'ready' ? PROVIDERS.filter((p) => instance.data.signIn[p] === true) : []

  async function requestLink(e: FormEvent<HTMLFormElement>) {
    e.preventDefault()
    const address = email.trim()
    const problem = emailError(address)
    if (problem) {
      setPhase({ kind: 'form', error: problem })
      return
    }
    restoreSubmitFocus.current = document.activeElement === submitButton.current
    setPhase({ kind: 'sending' })
    try {
      await sendSignInLink(address, redirects)
      setPhase({ kind: 'sent', email: address })
    } catch (err) {
      setPhase({
        kind: 'form',
        error:
          err instanceof RequestError && err.status === 429
            ? msg(RATE_LIMITED)
            : msg('Could not send the link. {0}', { '0': errorMessage(err) }),
      })
    }
  }

  async function continueWith(provider: SocialProvider) {
    setRedirecting(provider)
    setPhase({ kind: 'form', error: null })
    try {
      goTo(await startSocialSignIn(provider, redirects))
    } catch (err) {
      setRedirecting(null)
      setPhase({
        kind: 'form',
        error: msg('Could not start sign-in. {0}', { '0': errorMessage(err) }),
      })
    }
  }

  async function continueWithSso() {
    if (!ssoProvider || ssoRequest.current) return
    const controller = new AbortController()
    ssoRequest.current = { controller, providerId: ssoProvider, saml, next }
    restoreSsoFocus.current = document.activeElement === ssoButton.current
    setOpeningSso(true)
    setPhase({ kind: 'form', error: null })
    try {
      const { url, redirect } = await unwrap(
        api.POST('/api/auth/sign-in/sso', {
          body: { providerId: ssoProvider, intent: 'sign_in', returnTo: next },
          signal: controller.signal,
        }),
      )
      if (controller.signal.aborted) return
      if (redirect !== true) throw new Error('Invalid SSO sign-in response')
      const destination = ssoAuthorizationUrl(url)
      rememberOidcReturnFragment(next)
      goTo(destination)
    } catch {
      if (controller.signal.aborted) return
      ssoRequest.current = null
      setOpeningSso(false)
      setPhase({
        kind: 'form',
        error: msg('Single sign-on is unavailable. Try again or use another sign-in method.'),
      })
    }
  }

  async function resendLink() {
    // Lock synchronously, before React renders the disabled button.
    if (phase.kind !== 'sent' || resendInFlight.current) return
    resendInFlight.current = true
    restoreResendFocus.current = document.activeElement === resendButton.current
    setResend('sending')
    try {
      await sendSignInLink(phase.email, redirects)
      setResend('success')
    } catch (err) {
      setResend(err instanceof RequestError && err.status === 429 ? 'limited' : 'error')
    } finally {
      resendInFlight.current = false
    }
  }

  function changeEmail() {
    if (phase.kind !== 'sent' || resendInFlight.current) return
    setEmail(phase.email)
    setResend('idle')
    focusEmail.current = true
    setPhase({ kind: 'form', error: null })
  }

  if (phase.kind === 'sent') {
    return (
      <main className="centered">
        <div className="card">
          <header className="card-header">
            <Logo size={32} />
            <LanguageSwitcher />
          </header>
          <h1 ref={sentHeading} tabIndex={-1}>
            {t('Check your email')}
          </h1>
          <p>
            {t('We received your sign-in link request for')} <strong>{phase.email}</strong>
            {t(
              '. If this address can sign in, check your inbox for a link. It works once and expires in a few minutes.',
            )}
          </p>
          <EmailDeliveryHint />
          {joiningTeam && (
            <p>
              {t(
                'If you cannot sign in with the invited email, ask the team owner to check the invitation or contact this instance’s administrator about registration access.',
              )}
            </p>
          )}
          <div role="status" aria-atomic="true">
            {resend === 'sending' && <p>{t('Resending…')}</p>}
            {resend === 'success' && (
              <p>
                {t(
                  'We received your new sign-in link request. Check your inbox if this address can sign in.',
                )}
              </p>
            )}
          </div>
          {(resend === 'limited' || resend === 'error') && (
            <p className="alert alert-error" role="alert">
              {resend === 'limited'
                ? t(RATE_LIMITED)
                : t('Could not resend the link. Please try again.')}
            </p>
          )}
          <div className="stack">
            <button
              ref={resendButton}
              type="button"
              className="button button-primary button-block"
              disabled={resend === 'sending'}
              onClick={resendLink}
            >
              {t('Resend link')}
            </button>
            <button
              type="button"
              className="button button-block"
              disabled={resend === 'sending'}
              onClick={changeEmail}
            >
              {t('Change email')}
            </button>
          </div>
          <LegalLinks {...(instance.status === 'ready' ? instance.data : {})} />
        </div>
      </main>
    )
  }

  const busy = phase.kind === 'sending' || redirecting !== null || openingSso
  return (
    <main className="centered">
      <div className="card">
        <header className="card-header">
          <Logo size={32} />
          <LanguageSwitcher />
        </header>
        <h1>{t('Sign in to Hourmere')}</h1>
        {joiningTeam && (
          <>
            <p>
              {t(
                'Sign in with the email address that received this invitation. Signing in does not join the team.',
              )}
            </p>
            <p>
              {t(
                'If you cannot sign in with the invited email, ask the team owner to check the invitation or contact this instance’s administrator about registration access.',
              )}
            </p>
          </>
        )}
        {expired && (
          <p className="alert alert-info" role="status">
            {t('Your session ended. Please sign in again.')}
          </p>
        )}
        {phase.kind === 'form' && phase.error && (
          <p className="alert alert-error" role="alert">
            {ui(phase.error)}
          </p>
        )}
        <form className="stack" onSubmit={requestLink} noValidate>
          <div className="field">
            <label htmlFor="email">{t('Email')}</label>
            <input
              ref={emailInput}
              id="email"
              name="email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>
          <button
            ref={submitButton}
            type="submit"
            className="button button-primary button-block"
            disabled={busy}
          >
            {phase.kind === 'sending' ? t('Sending…') : t('Email me a sign-in link')}
          </button>
        </form>
        {(providers.length > 0 || ssoProvider) && (
          <>
            <p className="divider">
              <span>{t('or')}</span>
            </p>
            <div className="stack">
              {providers.map((p) => (
                <SocialSignInButton
                  key={p}
                  provider={p}
                  disabled={busy}
                  opening={redirecting === p}
                  onClick={() => continueWith(p)}
                />
              ))}
              {ssoProvider && (
                <button
                  ref={ssoButton}
                  type="button"
                  className="button button-block button-wrap"
                  disabled={busy}
                  onClick={() => void continueWithSso()}
                >
                  {openingSso ? t('Opening single sign-on…') : t('Sign in with single sign-on')}
                </button>
              )}
            </div>
            {providers.includes('google') && (
              <p className="fine-print" id="google-sign-in-explanation">
                {text(
                  'Google sign-in shares your name, email and profile picture with Hourmere. Calendar access is a separate, optional step in Calendars.',
                )}
              </p>
            )}
            {providers.includes('microsoft') && (
              <p className="fine-print" id="microsoft-sign-in-explanation">
                {t('Use a personal Microsoft account or a work or school account.')}
              </p>
            )}
          </>
        )}
        <p className="fine-print">
          {t('No password needed. New account registration depends on this instance’s settings.')}
        </p>
        {instance.status === 'ready' && instance.data.accountDeletionEnabled && (
          <p>
            <Link to={PATHS.accountDeletion}>{t('Account deletion status')}</Link>
          </p>
        )}
        <LegalLinks {...(instance.status === 'ready' ? instance.data : {})} />
      </div>
    </main>
  )
}
