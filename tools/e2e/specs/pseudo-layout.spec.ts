import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { type AuditPageId, openAuditPage } from '../audit-pages.ts'
import { expect, test } from '../fixtures.ts'
import { measureLayout } from '../layout.ts'
import { pseudoLayoutViewportTag } from '../layout-shards.ts'
import { measurePseudoLayout, type PseudoLayoutFinding } from '../pseudo-layout.ts'
import {
  pseudoLayoutBatchTitle,
  pseudoLayoutPageBatches,
  pseudoLayoutViewports,
  pseudoLocales,
} from '../pseudo-layout-matrix.ts'
import { setPseudoLocale } from '../pseudo-locale.ts'
import { type AuditFinding, safeAuditReport } from '../reports.ts'

function report(
  page: AuditPageId,
  locale: (typeof pseudoLocales)[number],
  width: number,
  findings:
    | { overflow: AuditFinding[]; extra: PseudoLayoutFinding[] }
    | { scanError: 'prepare' | 'measure' },
) {
  const directory =
    process.env.HOURMERE_UI_REPORT_DIR ??
    fileURLToPath(new URL('../../../temp/ui-audit-reports/', import.meta.url))
  return mkdir(directory, { recursive: true }).then(() =>
    writeFile(
      join(directory, `pseudo-${width}-${locale}-${page}.json`),
      `${JSON.stringify({ page, locale, width, findings }, null, 2)}\n`,
    ),
  )
}

test('detects clipped, overlapping, off-screen and unmarked text without recording copy', {
  tag: pseudoLayoutViewportTag(1280),
}, async ({ page }) => {
  await page.setContent(`
  <!doctype html><html lang="en-XA" dir="ltr"><body><main class="user-content">
    <div class="truncated" style="width: 40px; overflow: hidden; white-space: nowrap">[!! Àççéñţéđ ţéẋţ !!]</div>
    <div class="front" style="position: absolute; top: 50px">[!! Àçţïöñ !!]</div>
    <div class="back" style="position: absolute; top: 50px">[!! Bùţţöñ !!]</div>
    <div class="offscreen" style="position: absolute; top: 120px; left: -40px">[!! Đèţàïľš !!]</div>
    <button class="plain" aria-label="Hard-coded label">[!! Çöñţïñùé !!]</button>
    <select aria-label="Hard-coded select"><option>[!! Çħööšé !!]</option></select>
    <span style="position: absolute; height: 1px; width: 1px; clip-path: inset(50%); overflow: hidden">Screen reader label</span>
    <p class="person">someone@example.invalid</p>
  </main></body></html>
  `)
  expect(await page.evaluate(measurePseudoLayout, undefined)).toEqual([
    { code: 'clipping', selector: 'div.truncated' },
    { code: 'inline-overflow', selector: 'div.offscreen' },
    { code: 'unmarked-copy', selector: 'button.plain' },
    { code: 'unmarked-copy', selector: 'select' },
    { code: 'overlap', selector: 'div.front' },
    { code: 'overlap', selector: 'div.back' },
  ])
})

test('compares only the parts of text exposed by a scrollport', {
  tag: pseudoLayoutViewportTag(1280),
}, async ({ page }) => {
  await page.setContent(`
    <!doctype html><html lang="en-XA"><body>
      <style>
        body { margin: 0; font: 16px/20px sans-serif; }
        .scrollport { width: 230px; height: 20px; overflow: auto; border: 4px solid; }
        .spacer { height: 12px; }
        .outside, .inside { position: absolute; left: 4px; }
        .outside { top: 36px; }
        .inside { top: 4px; }
      </style>
      <div class="scrollport">
        <div>[!! Vïšïƀľè ţéẋţ !!]</div>
        <div class="spacer"></div>
        <div class="scroll-item">[!! Šçŕöľľ ţéẋţ !!]</div>
      </div>
      <div class="inside">[!! Pàïñţèđ övèŕľàý !!]</div>
      <div class="outside">[!! Ƒööţèŕ ţéẋţ !!]</div>
    </body></html>
  `)
  const overlaps = async () =>
    (await page.evaluate(measurePseudoLayout, undefined))
      .filter(({ code }) => code === 'clipping' || code === 'overlap')
      .map(({ selector }) => selector)
      .sort()
  expect(await overlaps()).toEqual(['div', 'div.inside'])
  await page.locator('.scrollport').evaluate((element) => {
    element.scrollTop = element.scrollHeight
  })
  expect(await overlaps()).toEqual(['div.inside', 'div.scroll-item'])
})

test('keeps positioned text that paints outside an intervening scrollport', {
  tag: pseudoLayoutViewportTag(1280),
}, async ({ page }) => {
  await page.setContent(`
    <!doctype html><html lang="en-XA"><body>
      <style>
        body { margin: 0; font: 16px/20px sans-serif; }
        .anchor { position: relative; }
        .scrollport { height: 30px; overflow: auto; }
        .absolute, .absolute-overlay { position: absolute; top: 48px; left: 4px; }
        .fixed, .fixed-overlay { position: fixed; top: 80px; left: 4px; }
      </style>
      <div class="anchor">
        <div class="scrollport">
          <span class="absolute">[!! Àƀšöľùţè ţéẋţ !!]</span>
          <span class="fixed">[!! Ƒïẋèđ ţéẋţ !!]</span>
        </div>
        <span class="absolute-overlay">[!! Pàïñţèđ övèŕľàý !!]</span>
      </div>
      <span class="fixed-overlay">[!! Pàïñţèđ övèŕľàý !!]</span>
    </body></html>
  `)
  const findings = await page.evaluate(measurePseudoLayout, undefined)
  expect(findings.filter(({ code }) => code === 'overlap').map(({ selector }) => selector)).toEqual(
    ['span.absolute', 'span.absolute-overlay', 'span.fixed', 'span.fixed-overlay'],
  )
})

const phoneWrapRegressions = new Set<AuditPageId>([
  'admin-integrations',
  'api-keys',
  'host-poll-create',
  'host-poll-create-stale',
  'host-poll-create-times-error',
  'host-poll-create-invited',
  'host-poll-create-link',
  'host-poll-roster-link',
  'manage-reschedule',
  'routing-continuation',
  'routing-manager-edit',
  'routing-manager-new',
  'routing-manager-rules',
  'sign-in',
  'team-workflow-edit',
  'workflow-edit-built-in',
  'workflow-preview',
  'workflows-updating',
])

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
    for (const [index, batch] of pseudoLayoutPageBatches.entries()) {
      test(pseudoLayoutBatchTitle(batch, index), {
        tag: pseudoLayoutViewportTag(viewport.width),
      }, async ({ page, app }) => {
        const failures: string[] = []
        for (const { id } of batch) {
          await test.step(id, async () => {
            try {
              await openAuditPage(page, app, id)
            } catch {
              failures.push(`${id}: prepare`)
              for (const locale of pseudoLocales) {
                await report(id, locale, viewport.width, { scanError: 'prepare' })
              }
              return
            }
            for (const locale of pseudoLocales) {
              try {
                await setPseudoLocale(page, locale)
                const layout = await page.evaluate(measureLayout, viewport)
                const extra = await page.evaluate(measurePseudoLayout, viewport.width)
                const overflow = safeAuditReport({
                  version: 1,
                  kind: 'layout',
                  page: id,
                  locale: 'en-US',
                  theme: 'light',
                  viewport,
                  findings: layout.filter((finding) => finding.code.endsWith('overflow')),
                }).findings
                await report(id, locale, viewport.width, { overflow, extra })
                if (['sign-in', 'event-types', 'not-found'].includes(id)) {
                  const marked = await page
                    .locator('h1')
                    .first()
                    .evaluate((heading) => heading.textContent?.includes('[!!') ?? false)
                  if (!marked) failures.push(`${id}: ${locale} missing pseudo-localised heading`)
                }
                if (viewport.width === 320 && phoneWrapRegressions.has(id) && overflow.length) {
                  failures.push(`${id}: ${locale} horizontal overflow regression`)
                }
                if (
                  (id === 'availability-editor' || id === 'sso-delegation-api-key') &&
                  overflow.length
                ) {
                  failures.push(`${id}: ${locale} horizontal overflow regression`)
                }
                if (
                  viewport.width === 1280 &&
                  (id === 'event-types' || id === 'admin-account-menu')
                ) {
                  const linksFit = await page
                    .locator('.booking-link')
                    .evaluateAll(
                      (links) =>
                        links.length > 0 &&
                        links.every((link) => link.scrollWidth <= link.clientWidth + 1),
                    )
                  if (!linksFit)
                    failures.push(`${id}: ${locale} booking link control overflow regression`)
                }
                if (
                  viewport.width === 320 &&
                  (id === 'event-type-editor' || id === 'event-type-editor-expanded') &&
                  overflow.some((finding) =>
                    finding.element?.selector?.includes('.event-type-preview-action'),
                  )
                ) {
                  failures.push(`${id}: ${locale} preview control overflow regression`)
                }
              } catch {
                failures.push(`${id}: ${locale}`)
                await report(id, locale, viewport.width, { scanError: 'measure' })
              }
            }
            await setPseudoLocale(page)
          })
        }
        expect(failures).toEqual([])
      })
    }
  })
}
