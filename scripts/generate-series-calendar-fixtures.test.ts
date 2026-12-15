import ICAL from 'ical.js'
import { describe, expect, it } from 'vitest'
import { generateSeriesCalendarFixtures } from './generate-series-calendar-fixtures.ts'

const files = await generateSeriesCalendarFixtures()

function read(filename: string, method: string | null = null) {
  const source = files[filename]
  if (!source) throw new Error(`Missing calendar fixture ${filename}`)
  return parseCalendar(source, method)
}

function parseCalendar(source: string, method: string | null) {
  const calendar = new ICAL.Component(ICAL.parse(source))
  expect(calendar.getFirstPropertyValue('method')).toBe(method)
  return calendar.getAllSubcomponents('vevent').map((event) => ({
    uid: event.getFirstPropertyValue('uid'),
    sequence: event.getFirstPropertyValue('sequence'),
    stamp: event.getFirstPropertyValue('dtstamp')?.toString(),
    start: event.getFirstPropertyValue('dtstart')?.toString(),
    end: event.getFirstPropertyValue('dtend')?.toString(),
    status: event.getFirstPropertyValue('status'),
    description: event.getFirstPropertyValue('description'),
    organizer: event.getFirstPropertyValue('organizer'),
  }))
}

describe('synthetic series calendar files', () => {
  it('makes a twelve-entry import with two link updates and one ordinary move', () => {
    const confirmation = read('confirmation.ics')
    expect(confirmation).toHaveLength(12)
    expect(new Set(confirmation.map(({ uid }) => uid)).size).toBe(12)
    for (const [index, entry] of confirmation.entries()) {
      const start = Temporal.Instant.from('2030-01-07T10:00Z').add({ hours: 168 * index })
      expect(entry).toMatchObject({
        sequence: 0,
        stamp: '2030-01-06T08:00:00Z',
        start: start.toString(),
        end: start.add({ minutes: 30 }).toString(),
        status: 'CONFIRMED',
        description: [1, 4].includes(index)
          ? 'Meeting link pending'
          : `https://calendar-check.invalid/meet/${index + 1}`,
      })
    }
    expect(read('link-update.ics')).toEqual(
      [1, 4].map((index) => ({
        ...confirmation[index],
        stamp: '2030-01-06T09:00:00Z',
        description: `https://calendar-check.invalid/meet/${index + 1}`,
      })),
    )
    expect(read('single-move.ics', 'REQUEST')).toEqual([
      expect.objectContaining({
        uid: confirmation[5]?.uid,
        sequence: 1,
        stamp: '2030-01-06T10:00:00Z',
        start: '2030-02-11T12:00:00Z',
        end: '2030-02-11T12:30:00Z',
        status: 'CONFIRMED',
      }),
    ])
  })

  it('models a tail cancellation with the previously absent date in the body only', () => {
    const confirmation = read('tail-confirmation.ics')
    expect(confirmation).toHaveLength(11)
    expect(read('tail-cancel.ics')).toEqual(
      confirmation.slice(9).map((entry) => ({
        ...entry,
        sequence: 1,
        stamp: '2030-01-06T11:00:00Z',
        status: 'CANCELLED',
        description: 'Cancelled',
      })),
    )
    const cancelledDates = files['tail-cancel.txt']?.split('Unchanged dates')[0]
    expect(cancelledDates).toContain(
      'March 25, 2030, 10:00 AM – 10:30 AM (UTC, GMT+00:00)\n  Cancelled',
    )
    expect(files['tail-confirmation.ics']).not.toContain('DTSTART:20300325')
    expect(files['tail-cancel.ics']).not.toContain('DTSTART:20300325')
    expect(files['tail-cancel.txt']).toContain('“Remove from calendar” in each cancellation email')
  })

  it('writes one iMIP CANCEL per delivered affected date, with the same file attached', () => {
    const cancelled = read('tail-cancel.ics')
    const names = Object.keys(files).filter((name) => name.endsWith('.eml'))
    expect(names).toEqual(['tail-cancel-10.eml', 'tail-cancel-11.eml'])
    for (const [index, name] of names.entries()) {
      const source = files[name]
      if (!source) throw new Error(`Missing mail fixture ${name}`)
      expect(source).toMatch(/^From: Test Host <calendar@calendar-check\.invalid>\r$/m)
      expect(source).toMatch(/^Content-Type: multipart\/mixed;/m)
      const body = source.match(
        /^Content-Type: multipart\/alternative;\r\n boundary="([^"]+)"\r\n\r\n([\s\S]*?)\r\n--\1--/m,
      )?.[2]
      if (!body) throw new Error(`Missing multipart/alternative body in ${name}`)
      expect(body.match(/^Content-Type: text\/calendar;/gm)).toHaveLength(1)
      const cancel = body.match(
        /^Content-Type: text\/calendar; charset=utf-8; method=CANCEL\r\nContent-Transfer-Encoding: 7bit\r\n\r\n([\s\S]+)$/m,
      )?.[1]
      if (!cancel) throw new Error(`Missing iMIP CANCEL alternative in ${name}`)
      expect(parseCalendar(cancel, 'CANCEL')).toEqual([cancelled[index]])
      const attached = source.match(
        /^Content-Type: application\/ics; name=cancel\.ics\r\nContent-Disposition: attachment; filename=cancel\.ics\r\nContent-Transfer-Encoding: base64\r\n\r\n([\s\S]+?)\r\n--/m,
      )?.[1]
      if (!attached) throw new Error(`Missing .ics attachment in ${name}`)
      expect(cancel).toBe(Buffer.from(attached, 'base64').toString('utf8'))
    }
  })
})
