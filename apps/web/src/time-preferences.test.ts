import { WEEK_START_PREFERENCES } from '@hourmere/core/time-preferences'
import { describe, expect, it } from 'vitest'
import { zoned } from './format.ts'
import { formatTime, formatTimeRange } from './public/time.ts'
import { dateTimeFormatter, firstDayOfWeek } from './time-preferences.ts'

const options = { timeZone: 'UTC', hour: 'numeric', minute: '2-digit' } as const
const afternoon = new Date('2026-11-02T14:05:00Z')
const midnight = new Date('2026-11-02T00:05:00Z')
const parts = (format: Intl.DateTimeFormat, date: Date) =>
  Object.fromEntries(format.formatToParts(date).map(({ type, value }) => [type, value]))

describe('time display preferences', () => {
  it.each([
    ['en-US', 0],
    ['en-GB', 1],
    ['de-DE', 1],
    ['es-ES', 1],
    ['fr-FR', 1],
    ['pt-BR', 0],
    ['zh-CN', 1],
  ])('resolves all clock and week start choices in %s', (locale, localeStart) => {
    expect(dateTimeFormatter(locale, options).format(afternoon)).toBe(
      new Intl.DateTimeFormat(locale, options).format(afternoon),
    )
    const twelve = dateTimeFormatter(locale, options, '12h')
    const twentyFour = dateTimeFormatter(locale, options, '24h')
    expect(parts(twelve, afternoon)).toMatchObject({ hour: '2', minute: '05' })
    expect(parts(twelve, afternoon).dayPeriod).toBeTruthy()
    expect(parts(twelve, midnight).hour).toBe('12')
    expect(parts(twentyFour, afternoon)).toMatchObject({ hour: '14', minute: '05' })
    expect(parts(twentyFour, midnight).hour).toMatch(/^0{1,2}$/)
    expect(parts(twentyFour, afternoon).dayPeriod).toBeUndefined()
    expect(WEEK_START_PREFERENCES.map((choice) => firstDayOfWeek(locale, choice))).toEqual([
      localeStart,
      1,
      0,
      6,
    ])
  })

  it('preserves Chinese HH:mm automatic formatting and lets an explicit clock override it', () => {
    const locale = 'zh-CN-u-hc-h12'
    const legacy = zoned('UTC', locale)
    const twelve = zoned('UTC', locale, '12h')
    expect(legacy.time(midnight.toISOString())).toBe('00:05')
    expect(twelve.time(afternoon.toISOString())).toContain('下午2:05')
    expect(twelve.dateTime(afternoon.toISOString())).toContain('下午2:05')
  })

  it('keeps 200 formatters and evicts the least recently used entry', () => {
    const formatter = (index: number) => dateTimeFormatter(`en-US-x-cache-${index}`, options)
    const frequentlyUsed = formatter(0)
    const leastRecentlyUsed = formatter(1)
    for (let i = 2; i < 200; i++) formatter(i)

    expect(formatter(0)).toBe(frequentlyUsed)
    formatter(200)

    expect(formatter(0)).toBe(frequentlyUsed)
    expect(formatter(1)).not.toBe(leastRecentlyUsed)
  })

  it.each(['auto', '12h', '24h'] as const)(
    'keeps spring gaps and fall repeated times in their local zone with %s',
    (clock) => {
      const zone = 'America/New_York'
      const locale = 'en-US'
      const beforeGap = Date.parse('2026-03-08T06:30:00Z')
      const afterGap = Date.parse('2026-03-08T07:30:00Z')
      const first = Date.parse('2026-11-01T05:30:00Z')
      const second = Date.parse('2026-11-01T06:30:00Z')
      const range = formatTimeRange(beforeGap, afterGap, zone, locale, clock)
      expect(range).toMatch(/0?1:30.*0?3:30/)
      expect(formatTime(first, zone, locale, { clock })).toBe(
        formatTime(second, zone, locale, { clock }),
      )
      expect(formatTime(first, zone, locale, { clock, withZone: true })).toMatch(/EDT$/)
      expect(formatTime(second, zone, locale, { clock, withZone: true })).toMatch(/EST$/)
    },
  )
})
