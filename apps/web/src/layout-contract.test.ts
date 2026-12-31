// @vitest-environment node
import { globSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { build, loadConfigFromFile } from 'vite'
import { describe, expect, it } from 'vitest'

const sourceRoot = resolve('apps/web/src')
const sheets = globSync('**/*.css', { cwd: sourceRoot }).map((path) => ({
  path,
  source: readFileSync(resolve(sourceRoot, path), 'utf8'),
}))
const styles = sheets.find(({ path }) => path === 'styles.css')?.source ?? ''

type Block = { selector: string; body: string; parents: string[] }

// Walk balanced blocks, including nested media/supports rules. Strings may contain braces.
function blocks(source: string, parents: string[] = []): Block[] {
  const clean = source.replace(/\/\*[\s\S]*?\*\//g, '')
  const result: Block[] = []
  let start = 0
  for (let cursor = 0; cursor < clean.length; cursor++) {
    if (clean[cursor] !== '{') continue
    const selector = clean.slice(start, cursor).split(';').at(-1)?.trim() ?? ''
    const bodyStart = cursor + 1
    let depth = 1
    let quote = ''
    for (cursor++; cursor < clean.length && depth; cursor++) {
      const char = clean[cursor]
      if (char === '\\') {
        cursor++
      } else if (quote) {
        if (char === quote) quote = ''
      } else if (char === '"' || char === "'") {
        quote = char
      } else if (char === '{') {
        depth++
      } else if (char === '}') {
        depth--
      }
    }
    const body = clean.slice(bodyStart, cursor - 1)
    result.push({ selector, body, parents })
    if (selector.startsWith('@')) result.push(...blocks(body, [...parents, selector]))
    start = cursor
  }
  return result
}

const parsed = blocks(styles)
function rule(selector: string, parent?: string) {
  const match = parsed.find(
    (block) =>
      block.selector === selector &&
      (parent ? block.parents.includes(parent) : block.parents.length === 0),
  )
  expect(match, `missing ${parent ?? 'base'} rule: ${selector}`).toBeDefined()
  return match?.body ?? ''
}

describe('responsive shell and shared CSS contract', () => {
  it('insets the event list caption inside narrow table cards', () => {
    const caption = rule('.table caption', '@container data-table not (min-width: 640px)')
    expect(caption).toContain('padding-inline: var(--space-3);')
    expect(caption).toContain('width: 100%;')
    expect(rule('*,\n*::before,\n*::after')).toContain('box-sizing: border-box;')
  })

  it('uses only whitelisted mobile-first viewport widths in every web stylesheet', () => {
    for (const { path, source } of sheets) {
      const media = blocks(source).filter(({ selector }) => selector.startsWith('@media'))
      for (const { selector } of media) {
        if (!/\bwidth\b/i.test(selector)) continue
        expect(selector, path).toMatch(/\(min-width:\s*(480|640|760|960|1280|1600)px\)/)
        expect(selector, path).not.toMatch(/max-width|\bwidth\s*[<>=]|[<>=]\s*width\b/i)
        expect(
          selector.replace(/\(min-width:\s*(480|640|760|960|1280|1600)px\)/g, ''),
          path,
        ).not.toMatch(/\bwidth\b/i)
        const widths = [...selector.matchAll(/\bmin-width:\s*([^)]*)\)/gi)]
        expect(widths.length, `${path}: ${selector}`).toBeGreaterThan(0)
        for (const width of widths)
          expect(width[1], path).toMatch(/^(480|640|760|960|1280|1600)px$/)
      }
    }
    // Component container queries retain their own content-driven thresholds.
    expect(styles).toContain('@container data-table not (min-width: 640px)')
  })

  it('gates every hover selector behind actual hover capability', () => {
    for (const { path, source } of sheets) {
      for (const { selector, parents } of blocks(source)) {
        if (!selector.includes(':hover')) continue
        expect(parents, `${path}: ${selector}`).toContain('@media (hover: hover)')
      }
    }
    // Selection is also available without a pointer hovering over it.
    expect(rule('.combobox-option[aria-selected="true"]')).toContain(
      'background: var(--accent-soft);',
    )
  })

  it('defines centered list and editor container tokens', () => {
    const tokens = rule(':root')
    for (const [token, value] of [
      ['content-narrow', '720px'],
      ['content', '960px'],
      ['content-wide', '1200px'],
    ]) {
      expect(tokens).toContain(`--${token}: ${value};`)
    }
    // The sidebar starts at the window's edge, so only the page beside it is centered.
    expect(rule('.layout')).not.toContain('max-width')
    expect(rule('main')).toContain('margin-inline: auto;')
    expect(rule('.main-content')).toContain('max-width: var(--content);')
    expect(rule('.main-content-wide')).toContain('max-width: var(--content-wide);')
  })

  it('keeps one sticky top bar on phones and none beside the sidebar', () => {
    const wide = '@media (min-width: 760px)'
    expect(rule(':root')).toContain('--topbar-height: 52px;')
    expect(rule(':root', wide)).toContain('--topbar-height: 0px;')
    expect(rule('.sidebar')).toContain('position: sticky;')
    expect(
      rule('.sidebar[data-compact="true"][data-open="false"]', '@media (max-height: 500px)'),
    ).toContain('position: static;')
    expect(rule('html')).not.toContain('scroll-padding-top:')
    expect(rule('html:has(:is(.app, .shell) .topbar)')).toContain(
      'scroll-padding-top: calc(var(--topbar-height) + 1px + var(--space-2));',
    )
    expect(rule('.topbar')).toContain('display: flex;')
    expect(rule('.topbar')).toContain('block-size: var(--topbar-height);')
    expect(rule('.topbar')).not.toContain('flex-wrap: wrap;')
    expect(rule('.topbar-title')).toContain('text-overflow: ellipsis;')
    expect(rule('.language-picker')).toContain('white-space: nowrap;')
    expect(rule('.card-header .language-picker > span')).toContain('clip-path: inset(50%);')
  })

  it('bounds the sidebar and drawer so navigation can scroll above the account entry', () => {
    const wide = '@media (min-width: 760px)'
    const dynamic = '@supports (height: 100dvh)'
    const dynamicRule = (selector: string, parents: string[]) =>
      parsed.find(
        (block) =>
          block.selector === selector &&
          block.parents.length === parents.length &&
          parents.every((parent) => block.parents.includes(parent)),
      )?.body
    expect(rule('.layout', wide)).toContain(
      'grid-template-columns: var(--sidebar-width) minmax(0, 1fr);',
    )
    expect(rule('.sidebar', wide)).toContain('flex-direction: column;')
    expect(dynamicRule('.sidebar', [wide, dynamic])).toContain('block-size: 100dvh;')
    expect(dynamicRule('.sidebar-inner:not([hidden])', [dynamic])).toContain(
      'block-size: calc(100dvh - var(--topbar-height));',
    )
    expect(rule('.sidebar-inner:not([hidden])')).toContain('flex-direction: column;')
    expect(rule('.sidebar-inner:not([hidden])', wide)).toContain('min-block-size: 0;')
    expect(rule('.sidenav')).toContain('flex: 1;')
    expect(rule('.sidenav')).toContain('overflow-y: auto;')
    expect(rule('.sidenav::after')).toContain('position: sticky;')
    expect(rule('.account-menu')).toContain('flex: none;')
    expect(rule('.account-panel')).toContain('inset-block-end: calc(100% + var(--space-1));')
  })

  it('gives compact navigation controls 44px targets independently of the pointer', () => {
    expect(rule('.topbar .navigation-toggle')).toContain('min-inline-size: 44px;')
    expect(rule('.topbar .navigation-toggle')).toContain('min-block-size: 44px;')
    expect(rule('.integration-toggle,\n.account-toggle')).toContain('min-block-size: 44px;')
    const controls = rule(
      '.sidebar[data-compact="true"]\n  :is(.sidenav a, .account-panel select, .account-panel :is(a, button))',
    )
    expect(controls).toContain('min-inline-size: 44px;')
    expect(controls).toContain('min-block-size: 44px;')
  })

  it('respects the body text preference and keeps every editable field at least 16px', () => {
    expect(rule('body')).toContain('font-size: var(--text-md);')
    for (const selector of [
      'input,\nselect,\ntextarea',
      'input.mono,\nselect.mono,\ntextarea.mono',
      '.language-picker select',
    ]) {
      expect(rule(selector)).toContain('font-size: max(16px, var(--text-md));')
    }
    expect(rule('input,\nselect,\ntextarea')).toContain('min-width: 0;')
  })

  it('gives compact buttons, checkbox labels and small links 44px touch targets', () => {
    const coarse = '@media (pointer: coarse)'
    const controls = rule(
      'input:not([type="checkbox"]):not([type="radio"]),\n  select,\n  .sidenav a,\n  .account-link,\n  .tabs a,\n  .topbar .brand,\n  .checkbox,\n  label.choice',
      coarse,
    )
    expect(controls).toContain('min-height: 44px;')
    expect(controls).toContain('min-width: 44px;')
    // Buttons are drawn at 38 or 32px; a transparent layer extends the target to 44px.
    expect(rule('.button')).toContain('position: relative;')
    expect(rule('.button', coarse)).toContain('min-width: 44px;')
    expect(rule('.button::after', coarse)).toContain(
      'inset-block: min(0px, calc((100% - 44px) / 2));',
    )
    const links = rule(
      '.breadcrumb a,\n  .fine-print a,\n  .public-footer a,\n  .public-signup a,\n  .legal-links a',
      coarse,
    )
    expect(links).toContain('min-height: 44px;')
    expect(links).toContain('min-width: 44px;')
    expect(links).toContain('display: inline-flex;')
    const bookingLinks = rule('.booking-link a', coarse)
    expect(bookingLinks).toContain('min-height: 44px;')
    expect(bookingLinks).toContain('min-width: 44px;')
    expect(bookingLinks).not.toMatch(/display:\s*(inline-)?flex/)
  })

  it('keeps viewport height fallbacks for the sidebar, the centered and public fallbacks', () => {
    expect(rule('.centered')).toContain('min-height: 100vh;')
    expect(rule('.centered', '@supports (height: 100svh)')).toContain('min-height: 100svh;')
    expect(rule('.sidebar', '@media (min-width: 760px)')).toContain('block-size: 100vh;')
    const publicSheet = sheets.find(({ path }) => path === 'public/public.css')?.source ?? ''
    const publicRules = blocks(publicSheet)
    expect(publicRules.find(({ selector }) => selector === '.public')?.body).toContain(
      'min-height: 100vh;',
    )
    expect(
      publicRules.find(
        ({ selector, parents }) =>
          selector === '.public' && parents.includes('@supports (height: 100svh)'),
      )?.body,
    ).toContain('min-height: 100svh;')
  })

  it('allows centered cards and their headers to reflow inside a 320px viewport', () => {
    expect(rule('.centered')).toContain('grid-template-columns: minmax(0, 1fr);')
    expect(rule('.card')).toContain('min-width: 0;')
    expect(rule('.card')).toContain('overflow-wrap: anywhere;')
    const header = rule('.card-header')
    expect(header).toContain('display: flex;')
    expect(header).toContain('flex-wrap: wrap;')
    expect(header).toContain('justify-content: space-between;')
    expect(header).toContain('gap: var(--space-3);')
    expect(rule('.details')).toContain('grid-template-columns: minmax(0, 1fr);')
    expect(rule('.details', '@media (min-width: 480px)')).toContain(
      'grid-template-columns: max-content minmax(0, 1fr);',
    )
  })

  it('emits legacy media syntax through the configured production CSS pipeline', async () => {
    const loaded = await loadConfigFromFile(
      { command: 'build', mode: 'production' },
      resolve('apps/web/vite.config.ts'),
    )
    expect(loaded).not.toBeNull()
    const result = await build({
      ...loaded?.config,
      root: resolve('apps/web'),
      configFile: false,
      publicDir: false,
      logLevel: 'silent',
      plugins: [
        {
          name: 'layout-contract-fixture',
          resolveId(id) {
            if (id.startsWith('virtual:layout-contract')) return `\0${id}`
          },
          load(id) {
            if (id === '\0virtual:layout-contract') return "import 'virtual:layout-contract.css'"
            if (id === '\0virtual:layout-contract.css') {
              return '@media (min-width: 640px) { .fixture { display: grid; } }'
            }
          },
        },
      ],
      build: {
        ...loaded?.config.build,
        write: false,
        cssCodeSplit: false,
        rolldownOptions: { input: 'virtual:layout-contract' },
      },
    })
    const bundles = Array.isArray(result) ? result : [result]
    const css = bundles.flatMap((bundle) => {
      if (!('output' in bundle)) throw new Error('unexpected watch build')
      return bundle.output
        .filter((entry) => entry.type === 'asset' && entry.fileName.endsWith('.css'))
        .map((entry) => (entry.type === 'asset' ? String(entry.source) : ''))
    })
    expect(css).toHaveLength(1)
    expect(css[0]).toMatch(/@media\s*\(min-width:\s*640px\)/)
    expect(css[0]).not.toMatch(/\bwidth\s*[<>=]|[<>=]\s*width\b/)
  })
})
