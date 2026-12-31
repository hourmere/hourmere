import type { Page } from '@playwright/test'

// A popup embed has intermittently stayed blank on the merge gate: the dialog opens and its
// frame never shows the booking page. A failed visibility check says nothing about why, so
// record what the page's subframes did and append it to that failure. Only paths, statuses
// and counts are kept: no query strings, bodies or page text.
export function watchEmbeds(page: Page) {
  const events: string[] = []
  const started = Date.now()
  const brief = (address: string) => {
    try {
      const url = new URL(address)
      const id = url.searchParams.get('embedId')
      return `${url.protocol === 'http:' || url.protocol === 'https:' ? url.pathname : url.protocol}${id ? `#${id.slice(0, 6)}` : ''}`
    } catch {
      return 'unparsed'
    }
  }
  const note = (what: string) => events.push(`+${Date.now() - started}ms ${what}`)
  page.on('request', (request) => {
    if (request.isNavigationRequest() && request.frame() !== page.mainFrame())
      note(`request ${brief(request.url())}`)
  })
  page.on('response', (response) => {
    const request = response.request()
    if (request.isNavigationRequest() && request.frame() !== page.mainFrame())
      note(`response ${response.status()} ${brief(response.url())}`)
  })
  page.on('requestfailed', (request) => {
    if (request.frame() !== page.mainFrame() || request.isNavigationRequest())
      note(`failed ${brief(request.url())} ${request.failure()?.errorText ?? ''}`)
  })
  page.on('framenavigated', (frame) => {
    if (frame !== page.mainFrame()) note(`navigated ${brief(frame.url())}`)
  })
  page.on('pageerror', (error) => note(`pageerror ${error.name}`))

  const state = async () => {
    const soon = <T>(work: Promise<T>) =>
      Promise.race([
        work.then(
          (value) => JSON.stringify(value),
          () => 'unavailable',
        ),
        new Promise<string>((resolve) => setTimeout(() => resolve('timed out'), 2000)),
      ])
    const frame = page.getByRole('dialog').locator('iframe')
    return [
      `dialogs=${await soon(page.getByRole('dialog').count())}`,
      `popupFrame=${await soon(
        frame.evaluate((element) => {
          const iframe = element as HTMLIFrameElement
          const bounds = iframe.getBoundingClientRect()
          return {
            connected: iframe.isConnected,
            loading: iframe.getAttribute('loading'),
            hasSrc: iframe.src.length > 0,
            inert: iframe.inert,
            width: Math.round(bounds.width),
            height: Math.round(bounds.height),
          }
        }),
      )}`,
      `popupDocument=${await soon(
        frame
          .contentFrame()
          .locator('html')
          .evaluate(() => ({
            path: location.pathname,
            readyState: document.readyState,
            scripts: document.scripts.length,
            rootChildren: document.getElementById('root')?.childElementCount ?? -1,
            headings: document.querySelectorAll('h1, h2').length,
          })),
      )}`,
      `frames=${JSON.stringify(
        page
          .frames()
          .filter((entry) => entry !== page.mainFrame())
          .map((entry) => brief(entry.url())),
      )}`,
      `events=${JSON.stringify(events)}`,
    ].join(' ')
  }

  return {
    /** Run a check; if it fails, fail with the same error plus the embed record. */
    async explain<T>(check: () => Promise<T>): Promise<T> {
      try {
        return await check()
      } catch (error) {
        const record = await state()
        if (error instanceof Error) {
          error.message = `${error.message}\n\nEmbed record: ${record}`
          throw error
        }
        throw new Error(`${String(error)}\n\nEmbed record: ${record}`)
      }
    },
  }
}
