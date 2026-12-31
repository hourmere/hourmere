import { useEffect, useRef, useState } from 'react'
import { useAdminTimePreferences } from '../../admin-time-preferences.ts'
import { Field, type FieldErrors } from '../../components/forms.tsx'
import { browserLocale } from '../../format.ts'
import { useI18n } from '../../i18n/runtime.tsx'
import { dateMessage, literal, msg, type UiText } from '../../i18n/translate.ts'
import { IntervalsEditor } from './IntervalsEditor.tsx'
import {
  type IntervalDraft,
  intervalDraft,
  intervalField,
  intervalLabels,
  scheduleTimeZoneLabel,
  todayIn,
  toIntervals,
  validateIntervals,
} from './weekly-hours.ts'

export type Override = { date: string; intervals: { start: string; end: string }[] }
export type OverrideDraft = {
  key: string
  date: string
  originalDate: string
  intervals: IntervalDraft[]
  removed: boolean
}
export const overrideDraft = (value: Override): OverrideDraft => ({
  key: intervalDraft().key,
  date: value.date,
  originalDate: value.date,
  intervals: value.intervals.map((i) => intervalDraft(i.start, i.end)),
  removed: false,
})
export const overridesBody = (drafts: OverrideDraft[]) =>
  drafts
    .filter((d) => !d.removed)
    .map((d) => ({ date: d.date, intervals: toIntervals(d.intervals) }))
    .sort((a, b) => a.date.localeCompare(b.date))
export const comparableOverrides = (drafts: OverrideDraft[]) =>
  JSON.stringify(overridesBody(drafts))

function overrideDateText(date: string) {
  // Keep invalid drafts, including years beyond four digits, renderable for validation.
  return Number.isNaN(Date.parse(`${date}T00:00:00Z`)) ? literal(date) : dateMessage(date)
}

export function overrideErrors(drafts: OverrideDraft[]): FieldErrors {
  const errors: FieldErrors = {}
  const dates = new Set<string>()
  for (const d of drafts.filter((d) => !d.removed)) {
    const dateId = `override-${d.key}-date`
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(d.date) ||
      d.date.startsWith('0000') ||
      Number.isNaN(Date.parse(`${d.date}T00:00:00Z`)) ||
      new Date(`${d.date}T00:00:00Z`).toISOString().slice(0, 10) !== d.date
    )
      errors[dateId] = 'Choose a date in the years 0001 to 9999.'
    else if (dates.has(d.date)) errors[dateId] = 'Each date can have only one override.'
    dates.add(d.date)
    Object.assign(errors, validateIntervals(`override-${d.key}`, d.intervals))
  }
  return errors
}
export function overrideLabels(drafts: OverrideDraft[]): Record<string, UiText> {
  const labels: Record<string, UiText> = {}
  for (const d of drafts) {
    const prefix = `override-${d.key}`
    const date = d.date ? overrideDateText(d.date) : undefined
    const label = date ?? msg('That date')
    labels[`${prefix}-date`] = date ?? 'Date'
    labels[prefix] = date ?? 'Hours'
    d.intervals.forEach((i, n) => {
      labels[intervalField(prefix, i, 'start')] = msg('{label}, hours {count}, from', {
        label,
        count: n + 1,
      })
      labels[intervalField(prefix, i, 'end')] = msg('{label}, hours {count}, until', {
        label,
        count: n + 1,
      })
    })
  }
  return labels
}

/** Every row is part of the enclosing schedule form, including incomplete new rows. */
export function Overrides({
  drafts,
  onChange,
  errors,
  timeZone,
}: {
  drafts: OverrideDraft[]
  onChange: (drafts: OverrideDraft[]) => void
  errors: FieldErrors
  timeZone: string
}) {
  const { t, ui, locale, formatLocale } = useI18n()
  const { clock } = useAdminTimePreferences()
  const zoneLabel = scheduleTimeZoneLabel(timeZone, locale)
  const today = todayIn(timeZone)
  const isPast = (d: OverrideDraft) => !!d.originalDate && d.originalDate < today
  const past = drafts.filter(isPast)
  const upcoming = drafts
    .filter((d) => !isPast(d))
    .sort((a, b) => a.originalDate.localeCompare(b.originalDate))
  const dateLabel = (date: string) => ui(overrideDateText(date))
  const [focus, setFocus] = useState<string | null>(null)
  const add = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (focus) {
      document.getElementById(focus)?.focus()
      setFocus(null)
    }
  }, [focus])
  function change(key: string, patch: Partial<OverrideDraft>) {
    onChange(drafts.map((d) => (d.key === key ? { ...d, ...patch } : d)))
  }
  return (
    <section className="panel" aria-labelledby="overrides-heading">
      <h2 id="overrides-heading">{t('Date overrides')}</h2>
      <p className="hint">
        {t(
          'Date overrides replace weekly hours on that date. Save changes applies every change on this page.',
        )}
      </p>
      <p className="hint">{t('Times are in {0}.', { '0': zoneLabel })}</p>
      <button
        ref={add}
        type="button"
        className="button"
        onClick={() => {
          const d = overrideDraft({ date: '', intervals: [] })
          onChange([...drafts, d])
          setFocus(`override-${d.key}-date`)
        }}
      >
        {t('Add a date override')}
      </button>
      {drafts.length === 0 && <p>{t('No date overrides.')}</p>}
      {upcoming.map((d, n) => (
        <fieldset key={d.key} id={`override-${d.key}`} tabIndex={-1} className="override-form">
          <legend>{t('Date override {0}', { '0': n + 1 })}</legend>
          {d.removed ? (
            <p>
              {d.date && (
                <>
                  <s>{dateLabel(d.date)}</s>
                  {' — '}
                </>
              )}
              <strong>{t('Removal pending save')}</strong>
            </p>
          ) : (
            <>
              <div className="form-grid">
                <Field
                  id={`override-${d.key}-date`}
                  className="form-span-3"
                  label={t('Date')}
                  error={errors[`override-${d.key}-date`]}
                >
                  {(props) => (
                    <input
                      {...props}
                      type="date"
                      min={today}
                      value={d.date}
                      onChange={(e) => change(d.key, { date: e.target.value })}
                    />
                  )}
                </Field>
                <div className="form-beside form-span-3">
                  <label className="checkbox">
                    <input
                      type="checkbox"
                      id={`override-${d.key}-off`}
                      checked={d.intervals.length === 0}
                      onChange={(e) =>
                        change(d.key, { intervals: e.target.checked ? [] : [intervalDraft()] })
                      }
                    />
                    {t('Unavailable all day')}
                  </label>
                </div>
              </div>
              {d.intervals.length > 0 && (
                <IntervalsEditor
                  prefix={`override-${d.key}`}
                  label={dateLabel(d.date) || t('That date')}
                  intervals={d.intervals}
                  onChange={(intervals) => {
                    change(d.key, { intervals })
                    if (!intervals.length) setFocus(`override-${d.key}-off`)
                  }}
                  errors={errors}
                />
              )}
            </>
          )}
          <button
            type="button"
            className={`button button-small${d.removed ? '' : ' button-quiet-danger'}`}
            aria-label={t(d.removed ? 'Undo removal: {0}' : 'Remove override: {0}', {
              '0': dateLabel(d.date) || n + 1,
            })}
            onClick={() => change(d.key, { removed: !d.removed })}
          >
            {t(d.removed ? 'Undo removal' : 'Remove')}
          </button>
        </fieldset>
      ))}
      {past.length > 0 && (
        <details className="disclosure past-overrides">
          <summary>{t('Past date overrides ({0})', { '0': past.length })}</summary>
          <ul>
            {past.map((d) => (
              <li key={d.key}>
                {dateLabel(d.date)} —{' '}
                {d.intervals.length
                  ? intervalLabels(d.intervals, formatLocale ?? browserLocale(), clock)
                  : t('Unavailable all day')}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  )
}
