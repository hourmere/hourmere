import type { Page } from '@playwright/test'
import { settleAuditLayout } from './audit-pages.ts'

export const pseudoLocales = ['en-XA', 'ar-XB'] as const
type PseudoLocale = (typeof pseudoLocales)[number]

export async function setPseudoLocale(page: Page, locale?: PseudoLocale) {
  await page.evaluate((selected) => {
    const setLocale = Reflect.get(window, '__hourmereSetPseudoLocale')
    if (typeof setLocale !== 'function') throw new Error('Pseudo-locale build is required')
    setLocale(selected)
  }, locale)
  if (!locale) return
  await page.waitForFunction(
    ({ lang, dir }) =>
      document.documentElement.lang === lang && document.documentElement.dir === dir,
    { lang: locale, dir: locale === 'ar-XB' ? 'rtl' : 'ltr' },
  )
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.evaluate(settleAuditLayout)
}
