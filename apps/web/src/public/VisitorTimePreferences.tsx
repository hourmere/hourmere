import { CLOCK_PREFERENCES, WEEK_START_PREFERENCES } from '@hourmere/core/time-preferences'
import { createContext, type ReactNode, useContext, useId, useState } from 'react'
import { Field } from '../components/forms.tsx'
import { useI18n } from '../i18n/runtime.tsx'
import { AUTO_TIME_PREFERENCES, type TimePreferences } from '../time-preferences.ts'
import { preferredLocale } from './env.ts'
import { shownClock } from './time.ts'

const STORAGE_KEY = 'hourmere-visitor-time-preferences'

function readPreferences(): TimePreferences {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null')
    if (saved && typeof saved === 'object') {
      return {
        clock:
          CLOCK_PREFERENCES.find((option) => 'clock' in saved && saved.clock === option) ?? 'auto',
        weekStart:
          WEEK_START_PREFERENCES.find(
            (option) => 'weekStart' in saved && saved.weekStart === option,
          ) ?? 'auto',
      }
    }
  } catch {
    // Storage can be unavailable or contain stale data.
  }
  return AUTO_TIME_PREFERENCES
}

const VisitorPreferences = createContext<{
  preferences: TimePreferences
  change: (next: TimePreferences) => void
} | null>(null)

export function VisitorTimePreferencesProvider({
  children,
  memoryOnly = false,
}: {
  children: ReactNode
  memoryOnly?: boolean
}) {
  const [preferences, setPreferences] = useState(() =>
    memoryOnly ? AUTO_TIME_PREFERENCES : readPreferences(),
  )

  function change(next: TimePreferences) {
    setPreferences(next)
    if (memoryOnly) return
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
    } catch {
      // The choice can still be used for this visit.
    }
  }

  return <VisitorPreferences value={{ preferences, change }}>{children}</VisitorPreferences>
}

export function useVisitorTimePreferences(): TimePreferences {
  return useContext(VisitorPreferences)?.preferences ?? AUTO_TIME_PREFERENCES
}

export function VisitorTimePreferencesControl() {
  const context = useContext(VisitorPreferences)
  const { t, formatLocale } = useI18n()
  const [browserLocale] = useState(preferredLocale)
  const id = useId()
  if (!context) return null
  const { preferences, change } = context

  return (
    <details className="visitor-time-display">
      <summary className="button">
        <svg
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.5"
          strokeLinecap="round"
          aria-hidden="true"
          focusable="false"
        >
          <circle cx="12" cy="12" r="9" />
          <path d="M12 7v5l3 2" />
        </svg>
        <span className="visually-hidden">
          {t('visitorTimeDisplay.title')}
          {t(': ')}
        </span>
        <span>
          {t(`visitorTimeDisplay.${shownClock(formatLocale ?? browserLocale, preferences.clock)}`)}
        </span>
      </summary>
      <div className="visitor-time-display-options stack">
        <Field id={`${id}-clock`} label={t('visitorTimeDisplay.clock')}>
          {(control) => (
            <select
              {...control}
              value={preferences.clock}
              onChange={(event) => {
                const clock = CLOCK_PREFERENCES.find((value) => value === event.currentTarget.value)
                if (clock) change({ ...preferences, clock })
              }}
            >
              {CLOCK_PREFERENCES.map((option) => (
                <option key={option} value={option}>
                  {t(`visitorTimeDisplay.${option}`)}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field id={`${id}-week-start`} label={t('visitorTimeDisplay.weekStart')}>
          {(control) => (
            <select
              {...control}
              value={preferences.weekStart}
              onChange={(event) => {
                const weekStart = WEEK_START_PREFERENCES.find(
                  (value) => value === event.currentTarget.value,
                )
                if (weekStart) change({ ...preferences, weekStart })
              }}
            >
              {WEEK_START_PREFERENCES.map((option) => (
                <option key={option} value={option}>
                  {t(`visitorTimeDisplay.${option}`)}
                </option>
              ))}
            </select>
          )}
        </Field>
      </div>
    </details>
  )
}
