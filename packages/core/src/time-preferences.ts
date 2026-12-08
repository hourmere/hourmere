export const CLOCK_PREFERENCES = ['auto', '12h', '24h'] as const
export const WEEK_START_PREFERENCES = ['auto', 'monday', 'sunday', 'saturday'] as const

export type ClockPreference = (typeof CLOCK_PREFERENCES)[number]
export type WeekStartPreference = (typeof WEEK_START_PREFERENCES)[number]
