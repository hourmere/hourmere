import { type FormEvent, Fragment, useRef, useState } from 'react'
import { useAdminTimePreferences } from '../admin-time-preferences.ts'
import { isOrganizationContextChanged } from '../api/errors.ts'
import { ConfirmationDialog } from '../components/ConfirmationDialog.tsx'
import { CopyButton } from '../components/CopyButton.tsx'
import { Field } from '../components/forms.tsx'
import { OrganizationContextConflict } from '../components/OrganizationContextConflict.tsx'
import { browserTimeZone, zoned } from '../format.ts'
import { useI18n } from '../i18n/runtime.tsx'
import type { MessageKey } from '../i18n/translate.ts'
import { IDENTIFIER_INPUT } from '../identifier-input.ts'
import { useSession } from '../session.tsx'
import { type Change, type Domain, useBookingDomain } from './use-booking-domain.ts'
import './BookingDomainSettings.css'

export function BookingDomainSettings({
  organizationId,
  grant,
}: {
  organizationId: string
  grant: boolean | undefined
}) {
  const { t } = useI18n()
  const { refresh } = useSession()
  const { view, notice, busy, inspect, change, dismiss, setNotice } = useBookingDomain(
    organizationId,
    grant,
  )
  const heading = useRef<HTMLHeadingElement>(null)
  if (view.status === 'off') return null

  function retry() {
    setNotice(undefined)
    void refresh()
    void inspect()
  }

  return (
    <section className="panel booking-domain" aria-labelledby="booking-domain-heading">
      <h2 id="booking-domain-heading" tabIndex={-1} ref={heading}>
        {t('Custom booking domain')}
      </h2>
      <p role="status">
        {busy
          ? t('Working…')
          : notice
            ? t(notice)
            : view.status === 'ready' && view.disconnected
              ? t('Domain disconnected. Remove the TXT and CNAME records.')
              : null}
      </p>
      {typeof grant !== 'boolean' || view.status === 'unavailable' ? (
        view.status === 'unavailable' && isOrganizationContextChanged(view.error) ? (
          <OrganizationContextConflict error={view.error} />
        ) : (
          <>
            <p role="status">
              {typeof grant !== 'boolean'
                ? t('Domain access is unknown. Refresh to check this space’s permissions.')
                : t('Domain status is temporarily unavailable.')}
            </p>
            <button type="button" className="button" onClick={retry}>
              {t('Retry')}
            </button>
          </>
        )
      ) : view.status === 'loading' ? (
        <p role="status">{t('Checking domain status…')}</p>
      ) : (
        view.status === 'ready' && (
          <>
            {view.allowed ? (
              <p>
                {t(
                  'Use one dedicated subdomain for this space. Your main booking links keep working.',
                )}
              </p>
            ) : (
              <div className="alert" role="status">
                <p>
                  {t(
                    'On Hourmere Cloud, upgrade to Pro or Team or ask your administrator to check plan restrictions. Self-hosted installations need no paid plan.',
                  )}
                </p>
                {!view.domain && (
                  <p>
                    {t(
                      'If a plan change disconnected your domain, share the main booking links and remove both DNS records. Reconnecting requires fresh proof.',
                    )}
                  </p>
                )}
                {view.domain && liveClaim(view.domain) && (
                  <p>
                    {t(
                      'After a downgrade or restriction, share the main booking links. You can still inspect or disconnect this domain. Reactivation requires a fresh TXT proof.',
                    )}
                  </p>
                )}
              </div>
            )}
            {view.domain && (
              <>
                <DomainStatus domain={view.domain} allowed={view.allowed} />
                {liveClaim(view.domain) && (
                  <Records
                    allowed={view.allowed}
                    key={`${view.domain.id}:${view.domain.revision}`}
                    domain={view.domain}
                    proof={view.proof}
                    dismiss={dismiss}
                  />
                )}
              </>
            )}
            <DomainActions
              key={`${view.domain?.id}:${view.domain?.revision}:${view.allowed}`}
              domain={view.domain}
              allowed={view.allowed}
              busy={busy}
              retry={retry}
              onChange={(action) => {
                heading.current?.focus()
                void change(action)
              }}
            />
          </>
        )
      )}
    </section>
  )
}

const states = new Map<string, MessageKey>([
  ['pending', 'Domain pending verification'],
  ['verified', 'Domain verified'],
  ['active', 'Domain active'],
  ['suspended', 'Domain suspended'],
  ['retiring', 'Domain retiring'],
  ['released', 'Domain released'],
])

function liveClaim(domain: Domain) {
  return ['pending', 'verified', 'active', 'suspended'].includes(domain.state)
}

function DomainStatus({ domain, allowed }: { domain: Domain; allowed: boolean }) {
  const { t, formatLocale } = useI18n()
  const { clock } = useAdminTimePreferences()
  const format = zoned(browserTimeZone(), formatLocale, clock)
  const dates: [MessageKey, string | null][] = [
    ['Last check', domain.lastCheckedAt],
    ['Next check', domain.nextCheckAt],
    ['TXT proof deadline', domain.challengeExpiresAt],
    ['Proof valid until', domain.proofExpiresAt],
    ['Rotation due by', domain.generationExpiresAt],
    ['Certificate expiry', domain.tlsNotAfter],
  ]

  return (
    <>
      <h3 className="user-content" dir="ltr" data-l10n-value="identifier">
        {domain.name}
      </h3>
      <dl className="details" aria-live="polite">
        <dt>{t('Domain status')}</dt>
        <dd>{t(states.get(domain.state) ?? 'Domain status unknown')}</dd>
        <dt>{t('DNS check')}</dt>
        <dd>
          {domain.lastCheckOutcome === 'positive'
            ? t('DNS records matched')
            : domain.lastCheckOutcome === 'failed'
              ? t('DNS check failed. Check whether either record was removed or changed.')
              : t('Verification unknown')}
        </dd>
        {dates.map(([label, date]) =>
          date && Number.isFinite(Date.parse(date)) ? (
            <Fragment key={label}>
              <dt>{t(label)}</dt>
              <dd>
                <time dateTime={date}>{format.dateTime(date)}</time>
              </dd>
            </Fragment>
          ) : null,
        )}
      </dl>
      {domain.state === 'pending' && <p>{t('Pending requests do not reserve a hostname.')}</p>}
      {allowed && domain.state === 'suspended' && !domain.challengeExpiresAt && (
        <p className="alert">
          {t(
            'If DNS records were removed, restore both and rotate the proof. Contact the operator if the domain is on hold.',
          )}
        </p>
      )}
      <p className="hint">
        {t(
          'Serving status is unknown. Use the main booking links until availability is confirmed.',
        )}
      </p>
    </>
  )
}

function Records({
  domain,
  allowed,
  proof,
  dismiss,
}: {
  domain: Domain
  allowed: boolean
  proof: string | undefined
  dismiss: () => void
}) {
  const { t } = useI18n()
  const records: [MessageKey, MessageKey, string | undefined][] = [
    ['TXT name', 'Copy TXT name', domain.txtName],
    ['TXT value', 'Copy TXT value', proof],
    ['CNAME name', 'Copy CNAME name', domain.name],
    ['CNAME target', 'Copy CNAME target', domain.cnameTarget],
  ]
  return (
    <>
      <h3>{t('DNS verification')}</h3>
      {allowed && (
        <p>
          {t(
            'Keep both DNS records published. Point the CNAME directly at the target without a proxy.',
          )}
        </p>
      )}
      {proof && <p role="status">{t('Copy the TXT value now. It is shown only once.')}</p>}
      <dl className="details">
        {records
          .filter(([, , value]) => allowed || value)
          .map(([label, copy, value]) => (
            <Fragment key={label}>
              <dt>{t(label)}</dt>
              <dd className="stack">
                {value ? (
                  <>
                    <code
                      className="user-content"
                      dir="ltr"
                      data-l10n-value="identifier"
                      data-private={label === 'TXT value' || undefined}
                    >
                      {value}
                    </code>
                    <CopyButton label={t(copy)} text={value} />
                  </>
                ) : (
                  t('The TXT value is hidden. If you lost it, rotate the proof.')
                )}
              </dd>
            </Fragment>
          ))}
      </dl>
      {proof && (
        <p>
          <button className="button button-small" type="button" onClick={dismiss}>
            {t('Dismiss')}
          </button>
        </p>
      )}
    </>
  )
}

function DomainActions({
  domain,
  allowed,
  busy,
  retry,
  onChange,
}: {
  domain: Domain | null
  allowed: boolean
  busy: boolean
  retry: () => void
  onChange: (change: Change) => void
}) {
  const { t } = useI18n()
  const [name, setName] = useState('')
  const [invalid, setInvalid] = useState(false)
  const [action, setAction] = useState<Change>()
  const input = useRef<HTMLInputElement>(null)
  const live = domain && liveClaim(domain)

  function review(event: FormEvent) {
    event.preventDefault()
    // Check ASCII before case folding. Leave public suffixes and reserved zones to the server.
    if (!/^(?:(?!xn--)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){2,}[a-z]{2,63}$/i.test(name)) {
      setInvalid(true)
      input.current?.focus()
      return
    }
    setAction({ kind: 'connect', name: name.toLowerCase() })
  }

  return (
    <>
      {!domain && allowed && (
        <form className="stack" onSubmit={review}>
          <Field
            id="booking-hostname"
            label={t('Booking hostname')}
            hint={t(
              'Choose a previously unused subdomain, such as meet.example.org. Leave out https:// and the path.',
            )}
            error={
              invalid
                ? 'Enter a valid, unreserved ASCII subdomain without a port or trailing dot.'
                : undefined
            }
          >
            {(props) => (
              <input
                {...props}
                ref={input}
                autoComplete="off"
                {...IDENTIFIER_INPUT}
                dir="ltr"
                required
                disabled={busy}
                maxLength={253 - '_hourmere-booking.'.length}
                value={name}
                onChange={(event) => {
                  setName(event.target.value)
                  setInvalid(false)
                }}
              />
            )}
          </Field>
          <div className="form-actions">
            <button type="submit" className="button button-primary button-wrap" disabled={busy}>
              {t('Review hostname')}
            </button>
          </div>
        </form>
      )}
      <div className="form-actions">
        <button type="button" className="button button-wrap" disabled={busy} onClick={retry}>
          {t('Refresh status')}
        </button>
        {live && allowed && (
          <button
            type="button"
            className="button button-wrap"
            disabled={busy}
            onClick={() => setAction({ kind: 'rotate', domain })}
          >
            {t('Rotate proof')}
          </button>
        )}
        {live && (
          <button
            type="button"
            className="button button-wrap button-quiet-danger"
            disabled={busy}
            onClick={() => setAction({ kind: 'disconnect', domain })}
          >
            {t('Disconnect domain')}
          </button>
        )}
      </div>
      {action && (
        <ConfirmationDialog
          {...confirmation(action, t)}
          onCancel={() => setAction(undefined)}
          onConfirm={() => {
            setAction(undefined)
            onChange(action)
          }}
        />
      )}
    </>
  )
}

function confirmation(action: Change, t: ReturnType<typeof useI18n>['t']) {
  if (action.kind === 'connect') {
    return {
      heading: t('Connect this hostname?'),
      description: `${action.name} — ${t('Parent-domain cookies may reach the booking server. The hostname will be public in certificate logs.')}`,
      confirmLabel: t('Connect domain'),
    }
  }

  const { name, state } = action.domain
  if (action.kind === 'rotate') {
    const warning =
      state === 'pending'
        ? t(
            'This replaces the pending proof immediately. Update the TXT record with the new value.',
          )
        : t('Replace the TXT value in place before the deadline.')
    return {
      heading: t('Rotate TXT proof?'),
      description: `${name} — ${warning}`,
      confirmLabel: t('Confirm rotation'),
      destructive: true,
    }
  }

  const warning = t(
    'Share the main links first. After disconnecting, remove both DNS records. Redirects are not guaranteed.',
  )
  const hold =
    state === 'pending'
      ? ''
      : t('A verified hostname stays reserved for at least seven days after disconnection.')
  return {
    heading: t('Disconnect this domain?'),
    description: `${name} — ${warning} ${hold}`.trim(),
    confirmLabel: t('Confirm disconnect'),
    destructive: true,
  }
}
