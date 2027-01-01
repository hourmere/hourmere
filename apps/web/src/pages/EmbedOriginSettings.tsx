import { embedOrigin } from '@hourmere/core/embed'
import { type FormEvent, useState } from 'react'
import { api, unwrap } from '../api/client.ts'
import { errorMessage, isOrganizationContextChanged, RequestError } from '../api/errors.ts'
import { ErrorSummary, Field } from '../components/forms.tsx'
import { EntitlementHint } from '../EntitlementHint.tsx'
import { useMounted } from '../hooks.ts'
import { useI18n } from '../i18n/runtime.tsx'
import type { UiText } from '../i18n/translate.ts'
import { IDENTIFIER_INPUT } from '../identifier-input.ts'
import { useUnsavedChanges } from '../unsaved-changes.tsx'
import { useEmbedConfiguration } from './use-embed-configuration.ts'

export function EmbedOriginSettings({ organizationId }: { organizationId: string }) {
  const { t } = useI18n()
  const [state, reload] = useEmbedConfiguration(organizationId)
  if (state.status === 'loading') return null
  // Self-hosted and unassigned spaces use the operator's list directly.
  if (state.status === 'ready' && state.data.embedMaxOrigins === undefined) return null
  return (
    <section className="panel" aria-labelledby="embed-heading">
      <h2 id="embed-heading">{t('Booking embeds')}</h2>
      <EntitlementHint keys={['embed.widget']} />
      {state.status === 'ready' &&
      state.data.embedAllowedOrigins &&
      state.data.embedMaxOrigins !== undefined ? (
        <OriginForm
          organizationId={organizationId}
          initial={state.data.embedAllowedOrigins}
          max={state.data.embedMaxOrigins}
        />
      ) : (
        <>
          <p role="status">{t('Could not load embedding settings.')}</p>
          <button type="button" className="button" onClick={reload}>
            {t('Try again')}
          </button>
        </>
      )}
    </section>
  )
}

function OriginForm({
  organizationId,
  initial,
  max,
}: {
  organizationId: string
  initial: string[]
  max: number
}) {
  const { t } = useI18n()
  const mounted = useMounted()
  const [saved, setSaved] = useState(initial.join('\n'))
  const [draft, setDraft] = useState(saved)
  const [busy, setBusy] = useState(false)
  const [stale, setStale] = useState(false)
  const [success, setSuccess] = useState(false)
  const [error, setError] = useState<UiText>('')
  const [attempt, setAttempt] = useState(0)
  useUnsavedChanges(draft !== saved)

  async function submit(event: FormEvent) {
    event.preventDefault()
    if (busy || stale) return
    setSuccess(false)
    setError('')
    setAttempt((previous) => previous + 1)
    const origins = new Set<string>()
    for (const line of draft.split('\n')) {
      if (!line.trim()) continue
      const origin = embedOrigin(line.trim())
      if (!origin) {
        setError(
          'Enter exact HTTPS origins without paths or wildcards. HTTP is allowed only on loopback addresses.',
        )
        return
      }
      origins.add(origin)
    }
    if (origins.size > max) {
      setError('The list exceeds the limit for this space.')
      return
    }
    setBusy(true)
    try {
      const result = await unwrap(
        api.PUT('/api/v1/organizations/{organizationId}/embed-origins', {
          params: {
            path: { organizationId },
            header: { 'x-expected-organization-id': organizationId },
          },
          body: { origins: [...origins] },
        }),
      )
      if (!mounted.current) return
      const next = result.origins.join('\n')
      setSaved(next)
      setDraft(next)
      setSuccess(true)
    } catch (cause) {
      if (!mounted.current) return
      if (isOrganizationContextChanged(cause)) setStale(true)
      setError(
        cause instanceof RequestError && cause.code === 'embed_origin_not_allowed'
          ? 'This instance does not allow one or more of these origins. Check with the operator.'
          : errorMessage(cause),
      )
    } finally {
      if (mounted.current) setBusy(false)
    }
  }

  return (
    <form className="stack" onSubmit={submit}>
      <ErrorSummary errors={{}} message={error} attempt={attempt} />
      <fieldset className="form-fieldset stack" disabled={busy || stale}>
        <Field
          id="embed-origins"
          label={t('Allowed website origins')}
          hint={
            <>
              <span>{t('The instance limit for this space is {max}.', { max })}</span>
              <br />
              {t(
                'Enter one approved origin per line, such as https://example.com. Saving replaces the entire list. An empty list blocks all embeds.',
              )}
            </>
          }
        >
          {(props) => (
            <textarea
              {...props}
              rows={4}
              className="mono"
              dir="ltr"
              {...IDENTIFIER_INPUT}
              value={draft}
              onChange={(event) => {
                setDraft(event.target.value)
                setSuccess(false)
                setError('')
              }}
            />
          )}
        </Field>
        <div>
          <button type="submit" className="button button-primary button-wrap">
            {busy ? t('Saving…') : t('Save origins')}
          </button>
        </div>
      </fieldset>
      <p role="status">
        {success ? t('Origins saved.') : draft !== saved ? t('Unsaved changes') : ''}
      </p>
    </form>
  )
}
