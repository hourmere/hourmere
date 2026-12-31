import { screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { chooseLanguage } from './i18n/store.ts'
import { fakeApi, json, ME, organizations, profile, renderApp, signedIn } from './test/fake-api.tsx'
import { booking, eventType, schedule } from './test/fixtures.ts'

function expectCardMarkup(table: HTMLElement, variant: string, labels: string[]) {
  expect(table.parentElement?.className).toBe('table-container')
  expect(table.classList.contains(`table-${variant}`)).toBe(true)
  const row = table.querySelector('tbody tr')
  expect(row).not.toBeNull()
  expect(row?.querySelector('th[scope="row"]')?.getAttribute('data-label')).toBeTruthy()
  const values = Array.from(row?.querySelectorAll('td[data-label]') ?? [])
  expect(values.map((cell) => cell.getAttribute('data-label'))).toEqual(labels)
  for (const value of values) {
    // Anonymous text or multiple children would become extra grid items after the label.
    expect(value.children).toHaveLength(1)
    expect(value.firstElementChild?.classList.contains('table-value')).toBe(true)
    expect(value.childNodes).toHaveLength(1)
  }
}

/**
 * Which cells of a row (by position) may break long user content anywhere, which keep a short
 * value on one line, and which columns shrink to that value. Action cells always shrink.
 */
function expectCellKinds(
  table: HTMLElement,
  kinds: { userContent: number[]; nowrap: number[]; fit: number[] },
) {
  const cells = Array.from(table.querySelectorAll('tbody tr:first-child > *'))
  const headers = Array.from(table.querySelectorAll('thead th'))
  const indexes = (test: (cell: Element) => boolean) =>
    cells.map((cell, index) => (test(cell) ? index : -1)).filter((index) => index >= 0)
  expect(indexes((cell) => cell.classList.contains('user-content'))).toEqual(kinds.userContent)
  expect(indexes((cell) => cell.classList.contains('nowrap'))).toEqual(kinds.nowrap)
  expect(
    indexes((cell) => cell.classList.contains('fit') || cell.classList.contains('actions')),
  ).toEqual(kinds.fit)
  for (const cell of cells) {
    // Breaking anywhere and never breaking contradict each other.
    expect(cell.classList.contains('user-content') && cell.classList.contains('nowrap')).toBe(false)
  }
  for (const [index, header] of headers.entries()) {
    // Headers break only between words, and a shrunk column's header shrinks with it.
    expect(header.classList.contains('user-content')).toBe(false)
    expect(header.classList.contains('fit')).toBe(kinds.fit.includes(index))
  }
}

const longName = '会议'.repeat(100)
const longEmail = `${'invitee'.repeat(20)}@example.test`

describe.each(['en', 'zh-CN'] as const)('table card markup in %s', (language) => {
  const zh = language === 'zh-CN'

  it('names a booking row by its invitee and keeps the title, date and email in it', async () => {
    chooseLanguage(language)
    const data = booking()
    fakeApi({
      ...signedIn,
      ...profile(),
      'GET /api/v1/bookings': () =>
        json(200, {
          data: [
            booking({
              title: longName,
              attendees: data.attendees.map((attendee) => ({ ...attendee, email: longEmail })),
              status: 'cancelled',
              rescheduledToId: 'b0000000-0000-7000-8000-000000000002',
            }),
          ],
          nextCursor: null,
        }),
    })
    renderApp('/app/bookings')
    const event = await screen.findByText(longName)
    const row = event.closest('li') as HTMLElement
    expect(
      within(
        screen.getByRole('list', { name: zh ? '即将到来的预约' : 'Upcoming bookings' }),
      ).getAllByRole('listitem'),
    ).toContain(row)
    // The invitee names the row; the details follow in one line, with the date and time apart.
    const details = [...(row.querySelector('.row-meta')?.children ?? [])]
    expect(details.map((detail) => detail.tagName)).toEqual(['TIME', 'SPAN', 'SPAN'])
    expect(details[0]?.children).toHaveLength(2)
    expect(details[2]?.textContent).toBe(longEmail)
    // Without column headers, each link says which booking it is about.
    const links = within(row).getAllByRole('link')
    expect(links[0]?.textContent).toBe('Grace Hopper')
    expect(within(row).getAllByRole('link', { name: /Grace Hopper/ })).toEqual(links)
    expect(
      within(row).getByRole('link', {
        name: zh ? /^查看改期后的预约/ : /^View rescheduled booking/,
      }),
    ).toBeDefined()
  })

  it('names every control of an event row and shows its details on one line', async () => {
    chooseLanguage(language)
    fakeApi({
      ...signedIn,
      ...profile(),
      'GET /api/v1/event-types': () =>
        json(200, {
          data: [
            eventType({
              title: longName,
              durationMinutes: 1439,
              allowedDurationsMinutes: [30, 1439],
            }),
          ],
        }),
      'GET /api/v1/schedules': () => json(200, { data: [schedule()] }),
    })
    renderApp('/app/event-types')
    const name = await screen.findByRole('link', { name: longName })
    expect(name.classList.contains('user-content')).toBe(true)
    const list = screen.getByRole('list', { name: zh ? '活动类型' : 'Event types' })
    const row = within(list).getByRole('listitem')
    // Without column headers, each control says which record it changes.
    const buttons = within(row).getAllByRole('button')
    expect(within(row).getAllByRole('button', { name: new RegExp(longName) })).toEqual(buttons)
    expect(within(row).getByRole('switch', { name: new RegExp(longName) })).toBeDefined()
    expect([...row.querySelectorAll('.row-actions :is(button, a)')]).toHaveLength(4)
    const [duration, kind] = row.querySelector('.row-meta')?.children ?? []
    expect(duration?.textContent).toBe(zh ? '30 分钟 / 23 小时 59 分钟' : '30 min / 23 h 59 min')
    expect(kind?.textContent).toBe(zh ? '单一主持人' : 'Individual')
    const note = document.getElementById(list.getAttribute('aria-describedby') ?? '')
    expect(note?.textContent).toBe(
      zh
        ? '检查通过不代表一定有空档，请打开预约链接确认。'
        : 'Passing checks don’t guarantee open times. Open the booking link to confirm.',
    )
  })

  it('labels API key metadata and keeps revocation reachable', async () => {
    chooseLanguage(language)
    fakeApi({
      ...signedIn,
      ...organizations(),
      'GET /api/auth/api-key/list': () =>
        json(200, {
          apiKeys: [
            {
              id: 'key-1',
              name: longName,
              start: 'hm_Test',
              enabled: true,
              createdAt: '2026-10-01T09:00:00Z',
              expiresAt: null,
              lastRequest: null,
              metadata: { organizationId: ME.organization.id, scope: 'full' },
            },
          ],
          total: 1,
        }),
    })
    renderApp('/app/api-keys')
    const list = await screen.findByRole('list', { name: zh ? '你的密钥' : 'Your keys' })
    const row = within(list).getByRole('listitem')
    expect(row.querySelector('.row-name')?.textContent).toBe(longName)
    // Each detail keeps the name its column had, for people who cannot tell it from its place.
    expect(
      [...(row.querySelector('.row-meta')?.children ?? [])].map((detail) =>
        detail.firstElementChild?.textContent?.trim(),
      ),
    ).toEqual(
      zh
        ? ['密钥', '权限范围', '组织', '创建时间', '上次使用', '到期时间']
        : ['Key', 'Scope', 'Organization', 'Created', 'Last used', 'Expires'],
    )
    const buttons = within(row).getAllByRole('button')
    expect(within(row).getAllByRole('button', { name: new RegExp(longName) })).toEqual(buttons)
    expect(
      within(row).getByRole('button', { name: new RegExp(zh ? '撤销' : 'Revoke') }),
    ).toBeDefined()
  })

  it('applies the same labeled card pattern to the daily activity table', async () => {
    chooseLanguage(language)
    fakeApi({
      ...signedIn,
      ...profile(),
      'GET /api/v1/analytics/bookings': () =>
        json(200, {
          startDate: '2026-03-29',
          endDate: '2026-03-29',
          timeZone: 'UTC',
          totals: { created: 1, rescheduled: 0, cancelled: 0, noShows: 2 },
          data: [{ date: '2026-03-29', created: 1, rescheduled: 0, cancelled: 0, noShows: 2 }],
        }),
    })
    renderApp('/app/analytics')
    const table = await screen.findByRole('table')
    expectCardMarkup(
      table,
      'analytics',
      zh
        ? ['新建预约', '改期', '取消', '未出席记录']
        : ['Bookings created', 'Reschedules', 'Cancellations', 'No-shows'],
    )
    // Five short columns: every value stays on one line and auto layout spaces them.
    expectCellKinds(table, { userContent: [], nowrap: [0, 1, 2, 3, 4], fit: [] })
  })
})
