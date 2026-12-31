import type { Page } from '@playwright/test'

/** The app's content security policy blocks style elements, but not constructed sheets. */
export async function addStyles(page: Page, css: string) {
  await page.evaluate((text) => {
    const sheet = new CSSStyleSheet()
    sheet.replaceSync(text)
    document.adoptedStyleSheets.push(sheet)
  }, css)
}

/** Fonts differ between systems: stands in for one wider than this machine's. Lasts until reload. */
export const widenText = (page: Page) => addStyles(page, '* { letter-spacing: 0.1em !important }')
