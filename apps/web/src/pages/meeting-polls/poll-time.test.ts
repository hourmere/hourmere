import { describe, expect, it } from 'vitest'
import { zoned } from '../../format.ts'
import { pollColumnTimePieces, pollTimePieces, pollTimeRange } from './poll-time.ts'

const spaces = (text: string) => text.replace(/[\u202f\u00a0]/g, ' ')
const pieces = (zone: string, locale: string, start: string, end: string) =>
  pollTimePieces(zoned(zone, locale), start, end).map(spaces)

describe('a meeting poll candidate time', () => {
  it('writes the date once when it starts and ends on the same day', () => {
    const times = ['2026-12-31T18:00:00Z', '2026-12-31T18:30:00Z'] as const
    expect(pieces('America/Los_Angeles', 'zh-CN', ...times)).toEqual([
      '2026年12月31日周四',
      '10:00–10:30 GMT-8',
    ])
    expect(pieces('America/Los_Angeles', 'en-US', ...times)).toEqual([
      'Thu, Dec 31, 2026',
      '10:00 AM – 10:30 AM GMT-8',
    ])
    expect(spaces(pollTimeRange(zoned('UTC', 'en-US'), ...times))).toBe(
      'Thu, Dec 31, 2026 6:00 PM – 6:30 PM GMT+0',
    )
  })

  it('keeps both dates across midnight in the poll’s time zone', () => {
    const times = ['2026-12-31T23:45:00Z', '2027-01-01T00:15:00Z'] as const
    expect(pieces('UTC', 'en-US', ...times)).toEqual([
      'Thu, Dec 31, 2026',
      '11:45 PM –',
      'Fri, Jan 1, 2027',
      '12:15 AM GMT+0',
    ])
    expect(pieces('Asia/Shanghai', 'zh-CN', ...times)).toEqual([
      '2027年1月1日周五',
      '07:45–08:15 GMT+8',
    ])
  })

  it('writes the offset on each end when the clocks change in between', () => {
    expect(
      pieces('America/New_York', 'en-US', '2030-11-03T05:30:00Z', '2030-11-03T06:30:00Z'),
    ).toEqual(['Sun, Nov 3, 2030', '1:30 AM GMT-4 –', '1:30 AM GMT-5'])
  })

  it('separates the offset in a column of its own width, with the same words', () => {
    const column = (zone: string, locale: string, start: string, end: string) =>
      pollColumnTimePieces(zoned(zone, locale), start, end).map(spaces)
    const times = ['2026-12-31T18:00:00Z', '2026-12-31T18:30:00Z'] as const
    expect(column('Asia/Kolkata', 'zh-CN', '2026-12-31T08:30:00Z', '2026-12-31T09:00:00Z')).toEqual(
      ['2026年12月31日周四', '14:00–14:30', 'GMT+5:30'],
    )
    expect(column('America/Los_Angeles', 'en-US', ...times)).toEqual([
      'Thu, Dec 31, 2026',
      '10:00 AM – 10:30 AM',
      'GMT-8',
    ])
    expect(
      column('America/New_York', 'en-US', '2030-11-03T05:30:00Z', '2030-11-03T06:30:00Z'),
    ).toEqual(['Sun, Nov 3, 2030', '1:30 AM', 'GMT-4 –', '1:30 AM', 'GMT-5'])
  })
})
