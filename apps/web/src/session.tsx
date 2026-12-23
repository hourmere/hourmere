import {
  createContext,
  type Dispatch,
  Fragment,
  type ReactNode,
  type SetStateAction,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { Navigate, Outlet, useLocation } from 'react-router'
import { AdminTimePreferences } from './admin-time-preferences.ts'
import { signOut as endSession } from './api/auth.ts'
import { api, onEntitlementDenied, onUnauthorized, type Schemas } from './api/client.ts'
import { errorMessage, requestError } from './api/errors.ts'
import { AdminLoading } from './components/AdminLoading.tsx'
import { adminCatalogue } from './i18n/admin.ts'
import {
  AccountLanguage,
  AdminCatalogueScope,
  CatalogueBoundary,
  useI18n,
} from './i18n/runtime.tsx'
import type { UiText } from './i18n/translate.ts'
import { msg } from './i18n/translate.ts'
import { signInPath } from './next-path.ts'
import { type Handoff, ReceiptContext } from './pages/deletion/receipt.ts'
import { parseRecoveryNomination } from './pages/sso/recovery-nomination.ts'
import { PATHS } from './paths.ts'
import { settingsAnchor, settingsRedirect } from './settings-links.ts'
import { AUTO_TIME_PREFERENCES, type TimePreferences } from './time-preferences.ts'
import {
  UnsavedChangesProvider,
  useConfirmLeave,
  useHasUnsavedChanges,
} from './unsaved-changes.tsx'

export type Me = Schemas['Me']

export type SessionState =
  | { status: 'loading' }
  | { status: 'signed-in'; me: Me }
  | { status: 'signed-out'; reason: SignedOutReason }
  | { status: 'error'; message: UiText }

/**
 * Why nobody is signed in: `visit` when nobody was (the first page load), `signed-out` when
 * the person signed out here, `expired` when the session ended while the app was open.
 */
export type SignedOutReason = 'visit' | 'signed-out' | 'expired'

interface Session {
  state: SessionState
  profilePending: boolean
  /** Asks the server again who is signed in, showing the loading state meanwhile. */
  reload: () => void
  /** Reloads a context conflict after asking before discarding the current draft. */
  confirmReload: () => void
  /**
   * Asks again in the background, e.g. when the window regains focus: the organization may
   * have changed in another tab. Keeps the current state if the server cannot be reached.
   * Resolves to the caller, or null when nobody is signed in (or it is not known).
   * `fresh` cancels an older check and starts one after a context-changing write.
   */
  refresh: (options?: { fresh?: boolean }) => Promise<Me | null>
  /** Applies a freshly confirmed /me response during a deliberate organization handoff. */
  accept: (me: Me) => void
  /** Defers background reads during a deliberate switch; release on completion or unmount. */
  beginContextSwitch: () => () => void
  /** Ends the session on the server; throws if that fails. */
  signOut: () => Promise<void>
  /**
   * A message for a signed-in page that must outlive it: pages start over when the account
   * or organization changes (see RequireSession), and this says why.
   */
  notice: Notice | null
  setNotice: (notice: Notice | null) => void
}

export interface Notice {
  message: UiText
  /** A successful join is consumed by the landing page, never stored in browser history. */
  joinedTeam?: { userId: string; organizationId: string }
  /**
   * The page it is about (a pathname), or null for a session-wide context notice. A page
   * notice is dropped once the person is elsewhere, including after a slow request.
   */
  path: string | null
}

const SessionContext = createContext<Session | null>(null)

/** The state after the server said nobody is signed in (401). */
const lapsed = (s: SessionState): SessionState =>
  s.status === 'signed-out'
    ? s
    : { status: 'signed-out', reason: s.status === 'signed-in' ? 'expired' : 'visit' }

type MeResult = { ok: true; me: Me } | { ok: false; status: number; message: UiText }

async function fetchMe(signal: AbortSignal): Promise<MeResult> {
  const { data, error, response } = await api.GET('/api/v1/me', { signal })
  if (data) return { ok: true, me: data }
  return {
    ok: false,
    status: response.status,
    message: errorMessage(requestError(response.status, error)),
  }
}

/** Who is signed in, from GET /api/v1/me; the rest of the app reads it with useSession. */
export function SessionProvider({ children }: { children: ReactNode }) {
  const receipt = useRef<Handoff | null>(null)
  const [state, setState] = useState<SessionState>({ status: 'loading' })
  const [accountDefaults, setAccountDefaults] = useState<{
    userId: string
    locale: string | undefined
    preferences: TimePreferences
  } | null>(null)
  const [savedPreferences, setSavedPreferences] = useState<{
    userId: string
    preferences: TimePreferences
  } | null>(null)
  const signedInUserId = state.status === 'signed-in' ? state.me.user.id : null
  useEffect(() => {
    if (!signedInUserId) {
      setAccountDefaults(null)
      setSavedPreferences(null)
      return
    }
    const controller = new AbortController()
    api.GET('/api/v1/profile', { signal: controller.signal }).then(
      ({ data }) => {
        if (!controller.signal.aborted)
          setAccountDefaults({
            userId: signedInUserId,
            locale: data?.locale,
            preferences: {
              clock: data?.clock ?? 'auto',
              weekStart: data?.weekStart ?? 'auto',
            },
          })
      },
      () => {
        if (!controller.signal.aborted)
          setAccountDefaults({
            userId: signedInUserId,
            locale: undefined,
            preferences: AUTO_TIME_PREFERENCES,
          })
      },
    )
    return () => controller.abort()
  }, [signedInUserId])
  // A completed write takes precedence over a profile read that started before the save.
  const defaults = accountDefaults?.userId === signedInUserId ? accountDefaults : null
  const preferences =
    (savedPreferences?.userId === signedInUserId ? savedPreferences.preferences : null) ??
    defaults?.preferences ??
    AUTO_TIME_PREFERENCES
  const timePreferences = useMemo(
    () => ({
      ...preferences,
      update: (next: TimePreferences) => {
        if (signedInUserId) setSavedPreferences({ userId: signedInUserId, preferences: next })
      },
    }),
    [preferences, signedInUserId],
  )
  return (
    <AdminCatalogueScope catalogue={adminCatalogue}>
      <AccountLanguage locale={defaults?.locale}>
        <AdminTimePreferences value={timePreferences}>
          <UnsavedChangesProvider>
            <SessionController
              state={state}
              setState={setState}
              profilePending={signedInUserId !== null && defaults === null}
            >
              <ReceiptContext value={receipt}>{children}</ReceiptContext>
            </SessionController>
          </UnsavedChangesProvider>
        </AdminTimePreferences>
      </AccountLanguage>
    </AdminCatalogueScope>
  )
}

function SessionController({
  children,
  state,
  setState,
  profilePending,
}: {
  children: ReactNode
  state: SessionState
  setState: Dispatch<SetStateAction<SessionState>>
  profilePending: boolean
}) {
  const [notice, setNotice] = useState<Notice | null>(null)
  const confirmLeave = useConfirmLeave()
  const hasUnsavedChanges = useHasUnsavedChanges()
  const currentState = useRef(state)
  currentState.current = state
  // A dismissed confirm can itself return focus to the window. Remember the refused
  // context while the page is dirty so that event cannot ask again. A conflict's Reload
  // may be declined before /me reveals the new organization; null binds that refusal to
  // the next answer.
  const declinedContext = useRef<{ userId: string; organizationId: string | null } | null>(null)
  // Counts the moments the session ended (sign-out, or a 401). An answer to a request that
  // started before the latest one is stale: applying it would sign a signed-out person back
  // in, e.g. a background check that the server answered just before the sign-out.
  const epoch = useRef(0)
  const refreshing = useRef<{ promise: Promise<Me | null>; controller: AbortController } | null>(
    null,
  )
  const contextSwitches = useRef(new Set<symbol>())

  /** Makes every request in flight stale and cancels the background check. */
  const invalidate = useCallback(() => {
    epoch.current += 1
    refreshing.current?.controller.abort()
    refreshing.current = null
    declinedContext.current = null
    setNotice(null)
  }, [])

  const explainPersonalFallback = useCallback((previous: SessionState, me: Me) => {
    if (
      previous.status === 'signed-in' &&
      previous.me.user.id === me.user.id &&
      !previous.me.organization.personal &&
      me.organization.personal
    )
      setNotice({
        path: null,
        message: msg(
          'You are now in your personal space. Your team access or active space changed.',
        ),
      })
    else if (
      !me.organization.personal ||
      (previous.status === 'signed-in' && previous.me.user.id !== me.user.id)
    )
      setNotice((current) => (current?.path === null ? null : current))
  }, [])

  const load = useCallback(
    (signal: AbortSignal) => {
      const started = epoch.current
      const previous = currentState.current
      fetchMe(signal).then(
        (result) => {
          if (signal.aborted || epoch.current !== started) return
          if (result.ok) {
            explainPersonalFallback(previous, result.me)
            setState({ status: 'signed-in', me: result.me })
          } else if (result.status === 401) setState(lapsed)
          else setState({ status: 'error', message: result.message })
        },
        (err: unknown) => {
          if (!signal.aborted) setState({ status: 'error', message: errorMessage(err) })
        },
      )
    },
    [explainPersonalFallback, setState],
  )

  useEffect(() => {
    const controller = new AbortController()
    load(controller.signal)
    return () => controller.abort()
  }, [load])

  // A request that finds the session gone (it expired, or was revoked elsewhere).
  useEffect(
    () =>
      onUnauthorized(() => {
        invalidate()
        setState(lapsed)
      }),
    [invalidate, setState],
  )

  const reload = useCallback(() => {
    invalidate()
    setState({ status: 'loading' })
    load(new AbortController().signal)
  }, [invalidate, load, setState])

  const confirmReload = useCallback(() => {
    if (confirmLeave()) reload()
    else {
      const current = currentState.current
      if (current.status === 'signed-in')
        declinedContext.current = { userId: current.me.user.id, organizationId: null }
    }
  }, [confirmLeave, reload])

  const beginContextSwitch = useCallback(() => {
    // A focus event can arrive as the discard dialog closes, or while the server has
    // switched but /me has not confirmed it. Only the deliberate handoff may apply it.
    epoch.current += 1
    refreshing.current?.controller.abort()
    refreshing.current = null
    const operation = Symbol('context switch')
    contextSwitches.current.add(operation)
    return () => {
      contextSwitches.current.delete(operation)
    }
  }, [])

  // Keep current drafts on a failed background read, but don't keep presenting
  // an old grant or restriction as evidence about the space.
  const forgetEntitlements = useCallback(() => {
    setState((current) => {
      if (current.status !== 'signed-in' || !current.me.organization.entitlements) return current
      const organization = { ...current.me.organization }
      delete organization.entitlements
      return { ...current, me: { ...current.me, organization } }
    })
  }, [setState])

  const refresh = useCallback(
    (options?: { fresh?: boolean }) => {
      if (contextSwitches.current.size) return Promise.resolve(null)
      if (refreshing.current) {
        if (!options?.fresh) return refreshing.current.promise
        refreshing.current.controller.abort()
      }
      const started = epoch.current
      const controller = new AbortController()
      const promise: Promise<Me | null> = fetchMe(controller.signal)
        .then(
          (result) => {
            // The session ended after this check started (see epoch).
            if (controller.signal.aborted || epoch.current !== started) return null
            if (result.ok) {
              const current = currentState.current
              const context = {
                userId: result.me.user.id,
                organizationId: result.me.organization.id,
              }
              const declined = declinedContext.current
              if (!hasUnsavedChanges()) declinedContext.current = null
              else if (declined?.userId === context.userId && declined.organizationId === null)
                declinedContext.current = context
              else if (
                declined?.userId !== context.userId ||
                declined.organizationId !== context.organizationId
              )
                declinedContext.current = null
              if (
                current.status === 'signed-in' &&
                current.me.user.id === result.me.user.id &&
                current.me.organization.id !== result.me.organization.id
              ) {
                if (declinedContext.current) return null
                if (!confirmLeave()) {
                  declinedContext.current = context
                  return null
                }
              }
              explainPersonalFallback(current, result.me)
              setState({ status: 'signed-in', me: result.me })
              return result.me
            }
            if (result.status === 401) setState(lapsed)
            else forgetEntitlements()
            return null
          },
          () => {
            if (!controller.signal.aborted && epoch.current === started) forgetEntitlements()
            return null
          },
        )
        .finally(() => {
          if (refreshing.current?.promise === promise) refreshing.current = null
        })
      refreshing.current = { promise, controller }
      return promise
    },
    [confirmLeave, explainPersonalFallback, forgetEntitlements, hasUnsavedChanges, setState],
  )

  useEffect(
    () =>
      onEntitlementDenied(() => {
        if (currentState.current.status === 'signed-in') void refresh({ fresh: true })
      }),
    [refresh],
  )

  // Coming back to the app (another tab, another window): check who is signed in and in
  // which organization, so the app does not act on what it saw when it started.
  useEffect(() => {
    const onFocus = () => void refresh()
    const onVisibility = () => {
      if (document.visibilityState === 'visible') void refresh()
    }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [refresh])

  const signOut = useCallback(async () => {
    // Before (a check answered while signing out is stale) and after (one started meanwhile).
    invalidate()
    await endSession()
    invalidate()
    setState({ status: 'signed-out', reason: 'signed-out' })
  }, [invalidate, setState])

  const accept = useCallback(
    (me: Me) => {
      // A refresh started before the deliberate switch must not restore the old context.
      epoch.current += 1
      refreshing.current?.controller.abort()
      refreshing.current = null
      declinedContext.current = null
      setNotice((current) => (current?.path === null ? null : current))
      setState((current) =>
        current.status === 'signed-in' && current.me.user.id === me.user.id
          ? { status: 'signed-in', me }
          : current,
      )
    },
    [setState],
  )

  const session = useMemo(
    () => ({
      state,
      profilePending,
      reload,
      confirmReload,
      refresh,
      accept,
      beginContextSwitch,
      signOut,
      notice,
      setNotice,
    }),
    [
      state,
      profilePending,
      reload,
      confirmReload,
      refresh,
      accept,
      beginContextSwitch,
      signOut,
      notice,
    ],
  )
  return <SessionContext value={session}>{children}</SessionContext>
}

export function useSession(): Session {
  const session = useContext(SessionContext)
  if (!session) throw new Error('useSession must be used inside <SessionProvider>')
  return session
}

export function useCurrentOrganization() {
  const session = useContext(SessionContext)
  return session?.state.status === 'signed-in' ? session.state.me.organization : undefined
}

/** The signed-in caller; only for pages behind <RequireSession>. */
export function useMe(): Me {
  const { state } = useSession()
  if (state.status !== 'signed-in') throw new Error('useMe must be used behind <RequireSession>')
  return state.me
}

/** Shows a page-sized status (loading or a failure) while the session is not known. */
export function PageStatus({ children }: { children: ReactNode }) {
  return (
    <div className="page-status" role="status">
      {children}
    </div>
  )
}

/**
 * The gate for signed-in pages: renders them once GET /api/v1/me succeeds, and otherwise
 * sends the visitor to sign in, remembering where they were going.
 */
export function RequireSession() {
  const { t, ui } = useI18n()

  const { state, reload, profilePending } = useSession()
  const location = useLocation()
  if (state.status === 'loading') return <AdminLoading />
  if (state.status === 'error') {
    return (
      <div className="page-status">
        <p role="alert">{ui(state.message)}</p>
        <button type="button" className="button" onClick={reload}>
          {t('Try again')}
        </button>
      </div>
    )
  }
  if (state.status === 'signed-out') {
    const { pathname, search, hash } = location
    const settings = pathname === PATHS.settings || pathname === PATHS.teamSettings
    const keepHash =
      (settings && parseRecoveryNomination(hash)) ||
      ((settings || pathname === PATHS.teamMembers) && settingsAnchor(hash))
    const to =
      state.reason === 'signed-out'
        ? PATHS.signIn
        : signInPath(pathname + search + (keepHash ? hash : ''))
    return <Navigate to={to} replace />
  }
  // Pages keep state for the account and organization they started with (a key list, a key
  // shown once). When either changes, e.g. after signing in as someone else in another tab,
  // everything below starts over rather than showing one account's data under another.
  const { user, organization } = state.me
  const redirect = settingsRedirect(location.pathname, location.hash, organization.personal)
  if (redirect) {
    const { hash, search, state } = location
    return <Navigate replace to={{ pathname: redirect, hash, search }} state={state} />
  }
  return (
    <Fragment key={`${user.id}:${organization.id}`}>
      <CatalogueBoundary awaitingProfile={profilePending} fallback={<AdminLoading />}>
        <Outlet />
      </CatalogueBoundary>
    </Fragment>
  )
}
