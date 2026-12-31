import { useEffect, useRef, useState } from 'react'
import { Link, useMatch, useOutletContext } from 'react-router'
import { api, unwrap } from '../../api/client.ts'
import type { AppShellContext } from '../../components/AppShell.tsx'
import { Field } from '../../components/forms.tsx'
import { useInstance } from '../../components/LegalLinks.tsx'
import { Logo } from '../../components/Logo.tsx'
import { PageHeader } from '../../components/PageHeader.tsx'
import { PageSkeleton } from '../../components/PageSkeleton.tsx'
import { usePageTitle } from '../../hooks.ts'
import { CatalogueBoundary, LanguageSwitcher, useI18n } from '../../i18n/runtime.tsx'
import { PATHS } from '../../paths.ts'
import { useMe, useSession } from '../../session.tsx'
import { AppNotFoundPage, NotFoundPage } from '../NotFound.tsx'
import { type Receipt, type Status, useReceipt } from './receipt.ts'
import {
  AccountProof,
  type Action,
  Deadlines,
  RecoveryEffects,
  TeamProof,
  useAction,
} from './Shared.tsx'

export function DeletionStatusPage() {
  const team = useMatch(PATHS.teamDeletion)
  return team ? (
    <TeamStatus />
  ) : (
    <CatalogueBoundary fallback={<PageSkeleton />}>
      <AccountStatus />
    </CatalogueBoundary>
  )
}

function TeamStatus() {
  const { accountDeletionEnabled } = useOutletContext<AppShellContext>()
  const me = useMe()
  if (accountDeletionEnabled === undefined) return <PageSkeleton />
  if (!accountDeletionEnabled || me.principal.kind !== 'session') return <AppNotFoundPage />
  return <ReceiptPage userId={me.user.id} />
}

function AccountStatus() {
  const instance = useInstance()
  const { state, reload } = useSession()
  const handoff = useReceipt()
  const [revoked, setRevoked] = useState(() => handoff.current?.userId === null)
  useEffect(() => {
    if (!revoked) return
    // The destructive POST already ended the session. Recheck outside RequireSession.
    setRevoked(false)
    reload()
  }, [revoked, reload])
  const { t } = useI18n()
  if (revoked || instance.status === 'loading' || state.status === 'loading')
    return <PageSkeleton />
  if (instance.status !== 'ready' || !instance.data.accountDeletionEnabled) return <NotFoundPage />
  return (
    <main className="centered">
      <div className="card stack deletion">
        <header className="card-header">
          <Logo size={32} />
          <LanguageSwitcher />
        </header>
        <ReceiptPage
          key={state.status === 'signed-in' ? state.me.user.id : 'anonymous'}
          userId={null}
          allowHandoff={state.status !== 'signed-in'}
        />
        {state.status === 'signed-in' ? (
          <Link to={PATHS.settings}>{t('Settings')}</Link>
        ) : (
          <Link to={PATHS.signIn}>{t('Sign in')}</Link>
        )}
      </div>
    </main>
  )
}

function ReceiptPage({
  userId,
  allowHandoff = true,
}: {
  userId: string | null
  allowHandoff?: boolean
}) {
  const { t } = useI18n()
  const team = userId !== null
  const title = team ? 'Team deletion status' : 'Account deletion status'
  usePageTitle(title)
  const handoff = useReceipt()
  const [result, setResult] = useState<Receipt | Status | undefined>(() =>
    allowHandoff && handoff.current?.userId === userId ? handoff.current.value : undefined,
  )
  const [receipt, setReceipt] = useState(result?.receipt ?? '')
  const action = useAction()
  const { run, mounted, busy, feedback } = action
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    handoff.current = null
    heading.current?.focus()
  }, [handoff])
  function show(value: Receipt | Status) {
    if (!mounted.current) return
    setResult(value)
    setReceipt(value.receipt)
  }
  async function check() {
    const body = { receipt: receipt.trim() }
    const value = team
      ? await unwrap(api.POST('/api/v1/team/deletion/status', { body }))
      : await unwrap(api.POST('/api/v1/account/deletion/status', { body }))
    show(value)
  }
  return (
    <div className="deletion stack">
      <PageHeader title={t(title)} headingRef={heading} />
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault()
          void run(check)
        }}
      >
        <Field id="deletion-receipt" label={t('Private receipt')}>
          {(control) => (
            <input
              {...control}
              type="password"
              autoComplete="off"
              data-private
              maxLength={64}
              required
              readOnly={busy}
              value={receipt}
              onChange={(e) => {
                setReceipt(e.currentTarget.value)
                setResult(undefined)
              }}
            />
          )}
        </Field>
        <div>
          <button type="submit" className="button" disabled={busy}>
            {t('Check status')}
          </button>
        </div>
        {feedback}
      </form>
      {result ? (
        <Outcome
          action={action}
          key={result.receipt}
          value={result}
          team={team}
          onComplete={show}
        />
      ) : (
        !team && <Recovery action={action} onComplete={show} />
      )}
    </div>
  )
}

function Outcome({
  value,
  action,
  team,
  onComplete,
}: {
  value: Receipt | Status
  action: Action
  team: boolean
  onComplete: (r: Receipt) => void
}) {
  const { t } = useI18n()
  const banner = useRef<HTMLParagraphElement>(null)
  const cutoff = Date.parse(value.cancelBefore)
  const [closed, setClosed] = useState(() => Date.now() >= cutoff)
  useEffect(() => {
    if (value.state !== 'pending' || closed) return
    // A 28-day window exceeds the browser timer limit. Recheck before closing.
    let timer: ReturnType<typeof setTimeout>
    function update() {
      const remaining = cutoff - Date.now()
      if (remaining > 0) timer = setTimeout(update, Math.min(2_147_483_647, remaining))
      else setClosed(true)
    }
    update()
    return () => clearTimeout(timer)
  }, [value.state, cutoff, closed])
  useEffect(() => {
    if (value) banner.current?.focus()
  }, [value])
  const pending = value.state === 'pending'
  const cancelled = value.state === 'cancelled'
  const message = cancelled
    ? team
      ? 'Team deletion cancelled'
      : 'Account deletion cancelled'
    : value.state === 'purged'
      ? 'Deletion complete'
      : pending
        ? closed
          ? 'The cancellation deadline has passed. Deletion is irreversible.'
          : team
            ? 'Team deletion pending'
            : 'Account deletion pending'
        : 'Deletion in progress. Cancellation is closed.'
  return (
    <>
      <section className="panel stack">
        <p ref={banner} tabIndex={-1} role="status" className="alert alert-info">
          {t(message)}
        </p>
        <p>{t('Keep this receipt private. Use it to check the status later.')}</p>
        <code data-private data-deletion-receipt dir="ltr">
          {value.receipt}
        </code>
        <Deadlines dates={value} team={team} cancelled={cancelled} />
        {'pendingExternalCopies' in value && (
          <dl className="details">
            <dt>{t('External copies awaiting cleanup')}</dt>
            <dd>{value.pendingExternalCopies}</dd>
            <dt>{t('External copies that may remain')}</dt>
            <dd>{value.unresolvedExternalCopies}</dd>
            <dt>{t('Failed meeting cancellation notices')}</dt>
            <dd>{value.failedCancellationNotices}</dd>
          </dl>
        )}
        {cancelled && (
          <>
            <RecoveryEffects />
            {!team && (
              <p>
                {t(
                  'Recovering your account does not cancel team deletion. Sign in again to recover each team separately.',
                )}
              </p>
            )}
          </>
        )}
      </section>
      {pending &&
        !closed &&
        (team ? (
          <section className="panel stack">
            <p>
              {t(
                'Only an original owner who still holds the same membership can recover this team. Recover a pending account first.',
              )}
            </p>
            <RecoveryEffects />
            <TeamProof
              action={action}
              target={{ receipt: value.receipt }}
              onComplete={onComplete}
            />
          </section>
        ) : (
          <Recovery action={action} onComplete={onComplete} />
        ))}
    </>
  )
}

function Recovery({ action, onComplete }: { action: Action; onComplete: (r: Receipt) => void }) {
  const { t } = useI18n()
  return (
    <section className="stack">
      <h2>{t('Cancel account deletion')}</h2>
      <p>
        {t(
          'Recovering your account does not cancel team deletion. Sign in again to recover each team separately.',
        )}
      </p>
      <RecoveryEffects />
      <AccountProof action={action} onComplete={onComplete} />
    </section>
  )
}
