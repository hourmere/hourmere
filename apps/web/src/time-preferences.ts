import type { ClockPreference, WeekStartPreference } from '@hourmere/core/time-preferences'

export type { ClockPreference, WeekStartPreference } from '@hourmere/core/time-preferences'

export interface TimePreferences {
  clock: ClockPreference
  weekStart: WeekStartPreference
}

export const AUTO_TIME_PREFERENCES: TimePreferences = { clock: 'auto', weekStart: 'auto' }

const MAX_CACHED_FORMATTERS = 200
const formatters = new Map<string, Intl.DateTimeFormat>()

/** Keep the caller's locale, zone, and date pattern while applying its chosen clock. */
export function dateTimeFormatter(
  locale: string | undefined,
  options: Intl.DateTimeFormatOptions,
  clock: ClockPreference = 'auto',
  autoClock: 'locale' | 'chinese-24h' = 'locale',
): Intl.DateTimeFormat {
  // Some existing surfaces display Chinese times as HH:mm in automatic mode.
  const chinese24Hour = autoClock === 'chinese-24h' && locale?.startsWith('zh')
  const resolved = { ...options }
  if (clock !== 'auto' || chinese24Hour) {
    delete resolved.hour12 // Intl gives hour12 precedence over hourCycle.
    resolved.hourCycle = clock === '12h' ? 'h12' : 'h23'
    if (chinese24Hour && clock !== '12h' && resolved.hour) resolved.hour = '2-digit'
  }
  // A formatter captures the runtime defaults when it is created.
  if (!locale || !resolved.timeZone) return new Intl.DateTimeFormat(locale, resolved)
  const key = JSON.stringify([locale, resolved])
  const cached = formatters.get(key)
  if (cached) {
    // Map iteration follows insertion order. Move this entry to the newest end.
    formatters.delete(key)
    formatters.set(key, cached)
    return cached
  }
  const formatter = new Intl.DateTimeFormat(locale, resolved)
  formatters.set(key, formatter)
  if (formatters.size > MAX_CACHED_FORMATTERS) {
    const oldest = formatters.keys().next()
    if (!oldest.done) formatters.delete(oldest.value)
  }
  return formatter
}

// Regions whose weeks start on Sunday or Saturday, for browsers without Intl week info.
const SUNDAY_FIRST = new Set(
  'US CA MX BR JP KR TW HK IL IN PH ZA AU SA PE CO VE GT HN NI PA DO PR SV PY BO KE ET TH ID'.split(
    ' ',
  ),
)
const SATURDAY_FIRST = new Set('AE AF BH DJ DZ EG IQ IR JO KW LY OM QA SD SY'.split(' '))
const WEEK_STARTS = { sunday: 0, monday: 1, saturday: 6 } as const

/** 0 = Sunday, 1 = Monday, 6 = Saturday. */
export function firstDayOfWeek(locale: string, weekStart: WeekStartPreference = 'auto'): number {
  if (weekStart !== 'auto') return WEEK_STARTS[weekStart]
  try {
    const intl = new Intl.Locale(locale) as Intl.Locale & {
      getWeekInfo?: () => { firstDay: number }
      weekInfo?: { firstDay: number }
    }
    const info = intl.getWeekInfo?.() ?? intl.weekInfo
    if (info) return info.firstDay % 7
    const region = intl.maximize().region ?? ''
    if (SUNDAY_FIRST.has(region)) return 0
    if (SATURDAY_FIRST.has(region)) return 6
  } catch {
    // A locale Intl does not accept: fall through to Monday.
  }
  return 1
}
