import { useLayoutEffect, useRef, useState } from 'react'
import { Field, type FieldErrors } from '../../components/forms.tsx'
import { useEntitlementDenied } from '../../EntitlementHint.tsx'
import { useI18n } from '../../i18n/runtime.tsx'
import type { MessageKey } from '../../i18n/translate.ts'
import { IDENTIFIER_INPUT } from '../../identifier-input.ts'
import { EVENT_TYPE } from '../../limits.ts'
import {
  type EventTypeDraft,
  LOCATION_KINDS,
  type LocationOption,
  needsMicrosoftCalendar,
  orderedLocations,
} from './event-type-form.ts'

export function OrderedLocationsEditor({
  draft,
  errors,
  set,
  teamsIssue,
}: {
  draft: EventTypeDraft
  errors: FieldErrors
  set: <K extends keyof EventTypeDraft>(name: K, value: EventTypeDraft[K]) => void
  teamsIssue?: MessageKey | undefined
}) {
  const { t, ui } = useI18n()
  const teamsDenied = useEntitlementDenied(['meetings.microsoftTeams'])
  const [addition, setAddition] = useState('')
  const pendingFocus = useRef<string | null>(null)
  useLayoutEffect(() => {
    if (pendingFocus.current) {
      document.getElementById(pendingFocus.current)?.focus()
      pendingFocus.current = null
    }
  })
  const options = orderedLocations(draft)
  const defaultId = (options.find((option) => option.isDefault) ?? options[0])?.id
  const available = LOCATION_KINDS.filter(
    (kind) => kind.value && !options.some((option) => option.kind === kind.value),
  )
  const enabled = available.filter(
    (kind) => kind.value !== 'microsoft_teams' || (!teamsDenied && !teamsIssue),
  )
  const newKind = enabled.find((kind) => kind.value === addition)?.value ?? enabled[0]?.value
  const atLimit = options.length === EVENT_TYPE.maxLocationOptions
  function update(id: string, change: LocationOption) {
    set(
      'locationOptions',
      options.map((option) => (option.id === id ? change : option)),
    )
  }
  function move(index: number, direction: 'up' | 'down') {
    const next = [...options]
    const [option] = next.splice(index, 1)
    if (!option) return
    const nextIndex = index + (direction === 'up' ? -1 : 1)
    next.splice(nextIndex, 0, option)
    const focusDirection =
      nextIndex === 0 ? 'down' : nextIndex === next.length - 1 ? 'up' : direction
    pendingFocus.current = `location-option-${option.id}-move-${focusDirection}`
    // Keep the default explicit if a different option is now first.
    set(
      'locationOptions',
      next.map((item) =>
        next[0]?.id !== defaultId && item.id === defaultId
          ? { ...item, isDefault: true as const }
          : item,
      ),
    )
  }
  function add() {
    const kind = newKind
    if (!kind || atLimit) return
    const id = `location_${Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, '0')).join('')}`
    const option: LocationOption =
      kind === 'phone'
        ? { id, kind, askInvitee: true }
        : kind === 'in_person'
          ? { id, kind, address: '' }
          : kind === 'link'
            ? { id, kind, url: '' }
            : { id, kind }
    pendingFocus.current = `location-option-${id}-label`
    set('locationOptions', [...options, option])
  }
  return (
    <section aria-label={t('Location options')} className="stack">
      {options.map((option, index) => {
        const id = `location-option-${option.id}`
        const primary = option.id === draft.primaryLocationId
        return (
          <fieldset key={option.id} className="question-card">
            <legend className="question-legend">
              {ui(LOCATION_KINDS.find((kind) => kind.value === option.kind)?.label ?? '')}
            </legend>
            {option.kind === 'microsoft_teams' && !teamsDenied && (
              <p className="hint">
                {t(
                  teamsIssue ??
                    'Microsoft Teams creates a meeting link for each booking on the host’s Microsoft 365 work or school calendar.',
                )}
              </p>
            )}
            <div className="form-grid">
              <Field
                id={`${id}-label`}
                label={t('Location label')}
                optional
                error={errors[`${id}-label`]}
                className="form-span-3"
              >
                {(props) => (
                  <input
                    {...props}
                    dir="auto"
                    value={option.label ?? ''}
                    maxLength={100}
                    onChange={(event) => {
                      const { label: _label, ...rest } = option
                      update(
                        option.id,
                        event.target.value ? { ...rest, label: event.target.value } : rest,
                      )
                    }}
                  />
                )}
              </Field>
              {option.kind === 'phone' && (
                <>
                  <label className="checkbox">
                    <input
                      type="checkbox"
                      checked={option.askInvitee === true}
                      onChange={(event) => {
                        if (primary) {
                          set('phoneAskInvitee', event.target.checked)
                          set('phone', '')
                          return
                        }
                        const { number: _number, askInvitee: _ask, ...rest } = option
                        update(
                          option.id,
                          event.target.checked
                            ? { ...rest, askInvitee: true }
                            : { ...rest, number: '' },
                        )
                      }}
                    />
                    {t('Invitee provides a phone number')}
                  </label>
                  {!primary && !option.askInvitee && (
                    <Field
                      id={`${id}-value`}
                      label={t('Phone number')}
                      error={errors[`${id}-value`]}
                      className="form-span-3"
                    >
                      {(props) => (
                        <input
                          {...props}
                          type="tel"
                          value={option.number ?? ''}
                          onChange={(event) =>
                            update(option.id, { ...option, number: event.target.value })
                          }
                        />
                      )}
                    </Field>
                  )}
                </>
              )}
              {!primary && option.kind === 'in_person' && (
                <Field
                  id={`${id}-value`}
                  label={t('Address')}
                  error={errors[`${id}-value`]}
                  className="form-span-3"
                >
                  {(props) => (
                    <input
                      {...props}
                      dir="auto"
                      value={option.address}
                      onChange={(event) =>
                        update(option.id, { ...option, address: event.target.value })
                      }
                    />
                  )}
                </Field>
              )}
              {!primary && option.kind === 'link' && (
                <Field
                  id={`${id}-value`}
                  label={t('Meeting link')}
                  error={errors[`${id}-value`]}
                  className="form-span-3"
                >
                  {(props) => (
                    <input
                      {...props}
                      type="url"
                      {...IDENTIFIER_INPUT}
                      value={option.url}
                      onChange={(event) =>
                        update(option.id, { ...option, url: event.target.value })
                      }
                    />
                  )}
                </Field>
              )}
            </div>
            <label className="checkbox">
              <input
                type="radio"
                name="default-location"
                checked={option.id === defaultId}
                onChange={() =>
                  set(
                    'locationOptions',
                    options.map((item) => {
                      const { isDefault: _default, ...rest } = item
                      return item.id === option.id ? { ...rest, isDefault: true } : rest
                    }),
                  )
                }
              />
              {t('Default location')}
            </label>
            <div className="location-option-actions">
              <button
                id={`${id}-move-up`}
                className="button button-small"
                type="button"
                disabled={index === 0}
                onClick={() => move(index, 'up')}
              >
                {t('Move location up')}
              </button>
              <button
                id={`${id}-move-down`}
                className="button button-small"
                type="button"
                disabled={index === options.length - 1}
                onClick={() => move(index, 'down')}
              >
                {t('Move location down')}
              </button>
              <button
                className="button button-small button-quiet-danger"
                type="button"
                onClick={() => {
                  if (primary) set('locationKind', '')
                  const neighbor = options[index - 1] ?? options[index + 1]
                  pendingFocus.current = neighbor
                    ? `location-option-${neighbor.id}-label`
                    : 'location-option-add-kind'
                  set(
                    'locationOptions',
                    options.filter((item) => item.id !== option.id),
                  )
                }}
              >
                {t('Remove location option')}
              </button>
            </div>
          </fieldset>
        )
      })}
      <div className="form-grid">
        <Field
          className="form-span-4"
          id="location-option-add-kind"
          label={t('Add location option')}
          hint={atLimit && t('Remove a location option before adding another.')}
        >
          {(props) => (
            <div className="field-with-action">
              <select
                {...props}
                disabled={atLimit || enabled.length === 0}
                value={newKind ?? available[0]?.value ?? ''}
                onChange={(event) => setAddition(event.target.value)}
              >
                {available.map((item) => (
                  <option
                    key={item.value}
                    value={item.value}
                    disabled={
                      item.value === 'microsoft_teams' && (teamsDenied || Boolean(teamsIssue))
                    }
                  >
                    {item.value === 'microsoft_teams' &&
                    !teamsDenied &&
                    needsMicrosoftCalendar(teamsIssue)
                      ? t('Microsoft Teams (needs a Microsoft 365 calendar)')
                      : ui(item.label)}
                  </option>
                ))}
              </select>
              <button className="button" type="button" disabled={atLimit || !newKind} onClick={add}>
                {t('Add location option')}
              </button>
            </div>
          )}
        </Field>
      </div>
    </section>
  )
}
