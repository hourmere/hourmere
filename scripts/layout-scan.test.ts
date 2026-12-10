import type { Page } from '@playwright/test'
import { describe, expect, it, vi } from 'vitest'
import { type AuditPageId, openAuditPage } from '../tools/e2e/audit-pages.ts'
import type { FixtureApp } from '../tools/e2e/fixtures.ts'
import { scanLayoutPage } from '../tools/e2e/layout-scan.ts'

function fixture(id: AuditPageId = 'not-found', path = '/audit/not/a/real/page') {
  const ready = {
    waitFor: vi.fn().mockResolvedValue(undefined),
    press: vi.fn().mockResolvedValue(undefined),
    locator: vi.fn(),
    getByRole: vi.fn(),
  }
  ready.locator.mockReturnValue(ready)
  ready.getByRole.mockReturnValue(ready)
  const page = {
    addInitScript: vi.fn().mockResolvedValue({}),
    goto: vi.fn().mockResolvedValue(undefined),
    locator: vi.fn().mockReturnValue(ready),
    getByRole: vi.fn().mockReturnValue(ready),
    waitForFunction: vi.fn().mockResolvedValue(undefined),
    url: () => `http://127.0.0.1:4000${path}`,
    evaluate: vi.fn().mockResolvedValue(undefined),
    route: vi.fn().mockResolvedValue(undefined),
    unroute: vi.fn().mockResolvedValue(undefined),
  }
  const app = {
    url: 'http://127.0.0.1:4000',
    auditState: vi.fn().mockResolvedValue({ text: {} }),
    auditSignIn: vi.fn().mockResolvedValue(undefined),
  }
  return {
    ready,
    page,
    navigate: () =>
      openAuditPage(page as unknown as Page, app as unknown as FixtureApp, id, {
        clockFixed: true,
      }),
  }
}

describe('layout page scan', () => {
  it('retries navigation once, records the first exception, and measures the recovered page', async () => {
    const { page, navigate } = fixture()
    page.goto.mockRejectedValueOnce(
      new Error('page.goto: net::ERR_CONNECTION_RESET at http://127.0.0.1:4000/#private'),
    )
    const layout = vi.fn().mockResolvedValue([{ code: 'document-overflow' }])
    const keyboard = vi.fn().mockResolvedValue([{ code: 'keyboard-limit' }])

    expect(await scanLayoutPage(navigate, layout, keyboard)).toEqual([
      {
        code: 'scan-flaky',
        phase: 'navigate',
        errors: [{ step: 'goto', message: 'page.goto: net::ERR_CONNECTION_RESET' }],
      },
      { code: 'document-overflow' },
      { code: 'keyboard-limit' },
    ])
    expect(page.goto).toHaveBeenCalledTimes(2)
    expect(layout).toHaveBeenCalledTimes(1)
    expect(keyboard).toHaveBeenCalledTimes(1)
  })

  it('records two navigation errors in order and skips measurement when both attempts fail', async () => {
    const { ready, page, navigate } = fixture()
    page.goto.mockRejectedValueOnce(new Error('page.goto: Timeout 15000ms exceeded.'))
    ready.waitFor.mockRejectedValueOnce(
      new Error('locator.waitFor: Timeout 10000ms exceeded.\nCall log: private fixture text'),
    )
    const layout = vi.fn()
    const keyboard = vi.fn()

    expect(await scanLayoutPage(navigate, layout, keyboard)).toEqual([
      {
        code: 'scan-error',
        phase: 'navigate',
        errors: [
          { step: 'goto', message: 'page.goto: Timeout 15000ms exceeded.' },
          { step: 'wait-for-heading', message: 'locator.waitFor: Timeout 10000ms exceeded.' },
        ],
      },
    ])
    expect(page.goto).toHaveBeenCalledTimes(2)
    expect(layout).not.toHaveBeenCalled()
    expect(keyboard).not.toHaveBeenCalled()
  })

  it('does not retry navigation or measurement when keyboard measurement fails', async () => {
    const navigate = vi.fn().mockResolvedValue(undefined)
    const layout = vi.fn().mockResolvedValue([{ code: 'document-overflow' }])
    const keyboard = vi.fn().mockRejectedValue(new Error('keyboard scan failed'))

    expect(await scanLayoutPage(navigate, layout, keyboard)).toEqual([
      { code: 'document-overflow' },
      { code: 'scan-error', phase: 'keyboard' },
    ])
    expect(navigate).toHaveBeenCalledTimes(1)
    expect(layout).toHaveBeenCalledTimes(1)
    expect(keyboard).toHaveBeenCalledTimes(1)
  })

  it('removes an unused route mock before reinstalling it on retry', async () => {
    const { page, navigate } = fixture('bookings-routing-export', '/app/bookings')
    const activeHandlers = new Set<unknown>()
    page.route.mockImplementation(async (_url: string, handler: unknown) => {
      expect(activeHandlers.size).toBe(0)
      activeHandlers.add(handler)
    })
    page.unroute.mockImplementation(async (_url: string, handler: unknown) => {
      activeHandlers.delete(handler)
    })
    page.goto.mockRejectedValueOnce(new Error('page.goto: net::ERR_CONNECTION_RESET'))
    const measure = async () => []

    const findings = await scanLayoutPage(navigate, measure, measure)
    expect(findings.map(({ code }) => code)).toEqual(['scan-flaky'])
    expect(page.route).toHaveBeenCalledTimes(2)
    expect(activeHandlers.size).toBe(0)
  })
})
