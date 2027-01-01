import { useEffect, useRef, useState } from 'react'
import { api, unwrap } from '../../api/client.ts'
import { RequestError } from '../../api/errors.ts'
import type { operations } from '../../api/schema.d.ts'
import { Field } from '../../components/forms.tsx'
import { useMounted } from '../../hooks.ts'
import { useI18n } from '../../i18n/runtime.tsx'
import type { MessageKey } from '../../i18n/translate.ts'
import { IDENTIFIER_INPUT } from '../../identifier-input.ts'
import { SsoFreshProof } from '../sso/SsoFreshProof.tsx'
import { type SsoProofChallenge, SsoProofRequired, unwrapSsoWrite } from '../sso/setup.ts'
import type { Receipt } from './receipt.ts'
import './Deletion.css'

type TeamConfirmation =
  operations['challengeTeamDeletion']['requestBody']['content']['application/json']
export type Complete = (receipt: Receipt) => void

export function Deadlines({
  dates,
  cancelled = false,
  team,
}: {
  dates: Pick<Receipt, 'cancelBefore' | 'purgeBefore'>
  cancelled?: boolean
  team: boolean
}) {
  const { t } = useI18n()
  return (
    <>
      <dl className="details">
        <dt>
          {t(
            cancelled
              ? 'Previous cancellation deadline'
              : team
                ? 'Eligible owners can cancel before (28 days)'
                : 'Cancel before (28 days)',
          )}
        </dt>
        <dd>
          <time dir="ltr" dateTime={dates.cancelBefore}>
            {dates.cancelBefore} UTC
          </time>
        </dd>
        <dt>
          {t(cancelled ? 'Previous deletion deadline' : 'Live data deleted before (30 days)')}
        </dt>
        <dd>
          <time dir="ltr" dateTime={dates.purgeBefore}>
            {dates.purgeBefore} UTC
          </time>
        </dd>
      </dl>
      {!cancelled && <p>{t('Backup copies expire within a further 30 days.')}</p>}
    </>
  )
}

export function RecoveryEffects() {
  const { t } = useI18n()
  return (
    <p>
      {t(
        'After recovery, sign in again, reconnect services, send new invitations and republish. Revoked keys stay inactive. Meeting cancellations and refund obligations stand.',
      )}
    </p>
  )
}

function failure(error: unknown): MessageKey {
  if (error instanceof RequestError) {
    if (error.status === 429) return 'Too many requests. Wait a minute and try again.'
    if (error.code === 'scim_mapping_detach_required')
      return 'Detach active directory mappings before deleting this team.'
    if (error.code === 'deletion_preview_changed' || error.code === 'organization_context_changed')
      return 'The preview changed. Review the latest details and verify again.'
    if (error.code === 'deletion_owner_required') return 'Resolve team ownership first'
  }
  return 'Could not confirm this action. Check your access, receipt or verification and try again.'
}

export function useAction() {
  const { t } = useI18n()
  const mounted = useMounted()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<MessageKey>()
  const running = useRef(false)
  async function run(action: () => Promise<void>) {
    if (running.current) return
    running.current = true
    setBusy(true)
    setError(undefined)
    try {
      await action()
    } catch (e) {
      if (mounted.current) setError(failure(e))
    } finally {
      running.current = false
      if (mounted.current) setBusy(false)
    }
  }
  const feedback = busy ? (
    <p role="status">{t('Working…')}</p>
  ) : error ? (
    <p className="alert alert-error" role="alert">
      {t(error)}
    </p>
  ) : null
  return { run, busy, feedback, mounted }
}

export type Action = ReturnType<typeof useAction>

export function AccountProof({
  revision,
  onComplete,
  action,
}: {
  action: Action
  revision?: string
  onComplete: Complete
}) {
  const { t } = useI18n()
  const { busy, run, mounted } = action
  const [sent, setSent] = useState(false)
  const email = useRef<HTMLInputElement>(null)
  const code = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (sent) code.current?.focus()
  }, [sent])
  async function send() {
    if (revision)
      await unwrap(api.POST('/api/v1/account/deletion/challenge', { body: { revision } }))
    else
      await unwrap(
        api.POST('/api/v1/account/deletion/recovery', {
          body: { email: email.current?.value.trim() ?? '' },
        }),
      )
    if (mounted.current) setSent(true)
  }
  async function confirm() {
    const value = code.current?.value.trim() ?? ''
    if (code.current) code.current.value = ''
    const result = revision
      ? await unwrap(
          api.POST('/api/v1/account/deletion', { body: { revision, code: value, confirm: true } }),
        )
      : await unwrap(
          api.POST('/api/v1/account/deletion/cancel', { body: { code: value, confirm: true } }),
        )
    if (mounted.current) onComplete(result)
  }
  return (
    <form
      className="stack"
      onSubmit={(e) => {
        e.preventDefault()
        void run(sent ? confirm : send)
      }}
    >
      {!revision && (
        <Field id="deletion-email" label={t('Email')}>
          {(control) => (
            <input
              {...control}
              ref={email}
              data-private
              type="email"
              autoComplete="email"
              maxLength={320}
              required
              readOnly={sent || busy}
            />
          )}
        </Field>
      )}
      {sent && (
        <Field
          id="deletion-code"
          label={t(revision ? 'Confirmation code' : 'Recovery code')}
          hint={t(
            revision
              ? 'Paste the single-use code from your email within 10 minutes.'
              : 'If recovery is available, a single-use code will be sent to that address. Paste it within 10 minutes.',
          )}
        >
          {(control) => (
            <input
              {...control}
              ref={code}
              type="password"
              data-private
              autoComplete="off"
              required
              maxLength={128}
              readOnly={busy}
            />
          )}
        </Field>
      )}
      <div className="form-actions">
        {sent ? (
          <>
            <button
              type="submit"
              disabled={busy}
              className={revision ? 'button button-danger' : 'button button-primary'}
            >
              {t(revision ? 'Confirm account deletion' : 'Cancel account deletion')}
            </button>
            <button
              type="button"
              className="button"
              disabled={busy}
              onClick={() => {
                setSent(false)
                email.current?.focus()
              }}
            >
              {t('Go back')}
            </button>
          </>
        ) : (
          <button type="submit" className="button button-primary" disabled={busy}>
            {t(revision ? 'Send confirmation code' : 'Send recovery code')}
          </button>
        )}
      </div>
    </form>
  )
}

export function TeamProof({
  target,
  onComplete,
  action,
}: {
  action: Action
  target: TeamConfirmation | { receipt: string }
  onComplete: Complete
}) {
  const { t } = useI18n()
  const { busy, run, mounted } = action
  const [challenge, setChallenge] = useState<SsoProofChallenge>()
  const [slug, setSlug] = useState('')
  const deleting = 'slug' in target
  async function submit() {
    try {
      let value: Receipt
      if ('receipt' in target) {
        value = await unwrapSsoWrite(
          api.POST('/api/v1/team/deletion/cancel', {
            body: {
              receipt: target.receipt,
              confirm: true,
              ...(challenge && { proofAttemptId: challenge.attemptId }),
            },
          }),
        )
      } else {
        if (slug !== target.slug) return
        const { organizationId, revision } = target
        const body = { organizationId, revision, slug }
        if (!challenge) {
          await unwrapSsoWrite(api.POST('/api/v1/team/deletion/challenge', { body }))
          return
        }
        value = await unwrapSsoWrite(
          api.POST('/api/v1/team/deletion', {
            body: { ...body, confirm: true, proofAttemptId: challenge.attemptId },
          }),
        )
      }
      if (mounted.current) onComplete(value)
    } catch (error) {
      if (!(error instanceof SsoProofRequired)) throw error
      if (mounted.current) setChallenge(error.challenge)
    }
  }
  return (
    <>
      {challenge ? (
        <SsoFreshProof
          key={challenge.attemptId}
          organizationId={deleting ? target.organizationId : null}
          challenge={challenge}
          title={
            deleting
              ? 'Verify your identity to delete this team.'
              : 'Verify your identity to recover this team.'
          }
          action={deleting ? 'Confirm team deletion' : 'Cancel team deletion'}
          stepUpProviders={(challenge.providerIds ?? []).map((id) => ({ id, displayName: id }))}
          busy={busy}
          onRetry={() => void run(submit)}
          onCancel={() => {
            setChallenge(undefined)
            setSlug('')
          }}
        />
      ) : deleting ? (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault()
            void run(submit)
          }}
        >
          <Field
            id="deletion-slug"
            label={t('Team public address')}
            hint={t('Enter the exact team address shown above.')}
          >
            {(control) => (
              <input
                {...control}
                required
                autoComplete="off"
                {...IDENTIFIER_INPUT}
                value={slug}
                disabled={busy}
                onChange={(e) => setSlug(e.currentTarget.value)}
              />
            )}
          </Field>
          <div>
            <button
              type="submit"
              className="button button-primary"
              disabled={busy || slug !== target.slug}
            >
              {t('Confirm team address')}
            </button>
          </div>
        </form>
      ) : (
        <button
          className="button button-primary"
          type="button"
          disabled={busy}
          onClick={() => void run(submit)}
        >
          {t('Cancel team deletion')}
        </button>
      )}
    </>
  )
}
