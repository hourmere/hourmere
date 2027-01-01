import { type AuditPageId, openAuditPage } from '../audit-pages.ts'
import { expect, test } from '../fixtures.ts'
import { pseudoLayoutViewportTag } from '../layout-shards.ts'
import { measurePseudoLayout } from '../pseudo-layout.ts'
import { pseudoLayoutViewports } from '../pseudo-layout-matrix.ts'
import { pseudoLocales, setPseudoLocale } from '../pseudo-locale.ts'

for (const locale of pseudoLocales) {
  test(`finds unmarked copy alongside marked data in ${locale}`, {
    tag: pseudoLayoutViewportTag(768),
  }, async ({ page }) => {
    await page.setContent(`
      <!doctype html><html lang="${locale}" dir="${locale === 'ar-XB' ? 'rtl' : 'ltr'}">
      <body><section class="user-content">
        <h2>[!! Àççöûñţ !!]</h2>
        <p><strong data-l10n-value="name">Synthetic App</strong>
          <span class="heading">Hard-coded heading</span></p>
        <p data-l10n-value="identifier">sample.<wbr>reference</p>
        <p data-l10n-value="date">Wednesday, Jan 9, 2030</p>
        <p data-l10n-value="brand">Synthetic Brand</p>
        <p data-l10n-value="content">Example workflow content</p>
        <p data-l10n-value="name"><span class="nested">Hard-coded child</span></p>
        <p class="invalid" data-l10n-value="unknown">Unknown metadata</p>
        <button class="short" type="button">No</button>
        <button class="non-latin" type="button">确认</button>
        <button class="attribute" type="button" data-l10n-value="name"
          aria-label="是">Synthetic App</button>
        <input class="placeholder" placeholder="Go">
      </section></body></html>`)

    const findings = await page.evaluate(measurePseudoLayout, undefined)
    expect(findings.filter(({ code }) => code === 'unmarked-copy')).toEqual(
      [
        'span.heading',
        'span.nested',
        'p.invalid',
        'button.short',
        'button.non-latin',
        'button.attribute',
        'input.placeholder',
      ].map((selector) => ({ code: 'unmarked-copy', selector })),
    )
  })
}

const mixedStates = [
  ['host', '.event-card-title[data-l10n-value="name"]'],
  ['booking-form', '.chosen-time strong[data-l10n-value="date"]'],
  ['oauth-consent', 'strong[data-l10n-value="name"]'],
  ['calendars', '.calendar-list h4 > [data-l10n-value="name"]'],
  ['api-keys', 'strong[data-l10n-value="name"]'],
  ['settings', '.preview[data-l10n-value="identifier"]'],
  ['scim-mapping-list', 'dd[data-l10n-value="identifier"]'],
  ['sso-delegation-active', '.row-name[data-l10n-value="name"]'],
  ['sso-delegation-api-key', '.row-name > [data-l10n-value="name"]'],
  ['sso-domain-challenge', 'code[data-l10n-value="identifier"]:not([data-private])'],
  ['sso-provider-create', '.choice-grid [data-l10n-value="identifier"]'],
  ['sso-providers', 'h3[data-l10n-value="name"]'],
  ['routing-manager-list', '.row-meta [data-l10n-value="identifier"]'],
  ['workflows', '.row-name[data-l10n-value="name"]'],
  ['workflow-preview', '.workflow-preview-text[data-l10n-value="content"]'],
] as const satisfies readonly (readonly [AuditPageId, string])[]

for (const viewport of pseudoLayoutViewports) {
  const mobile = viewport.width <= 390
  test.describe(`${viewport.width}px`, () => {
    test.use({
      viewport,
      isMobile: mobile,
      hasTouch: mobile,
      colorScheme: 'light',
      pseudoAudit: true,
    })

    test('recognizes names, dates and identifiers without exempting adjacent copy', {
      tag: pseudoLayoutViewportTag(viewport.width),
    }, async ({ page, app }) => {
      for (const [id, marker] of mixedStates) {
        await test.step(id, async () => {
          await openAuditPage(page, app, id)
          const field = page.locator(marker).first()
          const original = await field.evaluateAll(([element]) => element?.textContent?.trim())
          for (const locale of pseudoLocales) {
            await setPseudoLocale(page, locale)
            const displayed = await field.evaluateAll(([element]) => element?.textContent?.trim())
            expect
              .soft(
                Boolean(original) && displayed === original && (await field.isVisible()),
                `${id} ${locale} preserves a visible data field`,
              )
              .toBe(true)
            const findings = await page.evaluate(measurePseudoLayout, viewport.width)
            expect
              .soft(
                findings.filter(({ code }) => code === 'unmarked-copy'),
                `${id} ${locale} untranslated scan`,
              )
              .toEqual([])
          }
          await setPseudoLocale(page)
        })
      }
    })
  })
}
