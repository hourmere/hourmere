import { describe, expect, it } from 'vitest'
import styles from './styles.css?raw'

function rule(source: string, selector: string) {
  // The formatter may wrap a long selector, so any whitespace matches any other.
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')
  const match = source.match(new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^{}]*)\\}`))
  expect(match, `missing rule: ${selector}`).not.toBeNull()
  return match?.[1] ?? ''
}

// jsdom has no container-query layout engine; inspect each real query's complete body.
function container(condition: string) {
  const query = condition.includes('{') ? condition : `${condition} {`
  const start = styles.indexOf(`@container data-table ${query}`)
  expect(start, `missing container query: ${condition}`).toBeGreaterThanOrEqual(0)
  let depth = 1
  const bodyStart = styles.indexOf('{', start) + 1
  let end = bodyStart
  for (; end < styles.length && depth; end++) {
    if (styles[end] === '{') depth++
    if (styles[end] === '}') depth--
  }
  return styles.slice(bodyStart, end - 1)
}

describe('responsive table CSS contract', () => {
  it('breaks long user content anywhere, but only in cells that opt in', () => {
    expect(rule(styles, '.user-content')).toContain('overflow-wrap: anywhere;')
    expect(rule(styles, '.user-content')).toContain('min-width: 0;')
    // Dates, numbers and headers must never split mid-word: no blanket rule on cells.
    expect(rule(styles, '.table th,\n.table td')).not.toContain('overflow-wrap')
    expect(rule(styles, '.table thead th')).not.toContain('overflow-wrap')
    expect(rule(styles, '.table-value')).toContain('min-width: 0;')
  })

  it.each(['.button', '.badge', '.nowrap'])('keeps short %s labels together', (selector) => {
    expect(rule(styles, selector)).toContain('white-space: nowrap;')
  })

  it('sizes columns by content', () => {
    expect(rule(styles, '.table-container')).toContain('container: data-table / inline-size;')
    expect(rule(styles, '.table-container')).toContain('min-width: 0;')
    expect(rule(styles, '.table')).toContain('table-layout: auto;')
    expect(rule(styles, '.table')).toContain('width: 100%;')
    // No column of a short kind is given a fixed width that could squeeze a date.
    expect(styles).not.toMatch(
      /\.table-[a-z-]+ thead th:nth-child\(\d\) \{\n {2}width: \d+(\.\d+)?rem;/,
    )
  })

  it('fits the activity table by padding and text size between 400 and 640px', () => {
    const compact = container(
      '(min-width: 400px) and (not (min-width: 640px)) {\n  .table-analytics th',
    )
    expect(compact).toContain('padding: var(--space-2) 6px;')
    expect(compact).toContain('font-size: var(--text-xs);')
    // From a tablet's width no heading is broken inside a word.
    expect(container('(min-width: 480px)')).toContain('overflow-wrap: break-word;')
  })

  it('uses aligned title-first cards below 400px', () => {
    const card = container('not (min-width: 400px)')
    expect(rule(card, '.table tbody tr')).toContain('display: flex;')
    expect(rule(card, '.table tbody tr')).toContain('flex-direction: column;')
    expect(rule(card, '.table th[scope="row"]')).toContain('order: -1;')
    expect(rule(card, '.table td[data-label]')).toContain('display: grid;')
    expect(rule(card, '.table td[data-label]')).toContain(
      'grid-template-columns: 6.5rem minmax(0, 1fr);',
    )
    expect(rule(card, '.table td[data-label]::before')).toContain('content: attr(data-label);')
    // A one-line value's label still wraps between words.
    expect(rule(card, '.table td[data-label]::before')).toContain('white-space: normal;')
    expect(rule(card, '.table thead')).toContain('clip-path: inset(50%);')
    expect(rule(card, '.table thead th')).toContain('overflow: hidden;')
    expect(rule(card, '.table thead th')).toContain('clip-path: inset(50%);')
  })

  it('shows audit events in a few lines instead of label and value cards', () => {
    const compact = container('not (min-width: 880px)')
    expect(rule(compact, '.table-audit-log tbody tr')).toContain('display: grid;')
    // The column names are out of sight, but every value keeps its own for assistive technology.
    const label = rule(compact, '.table-audit-log td[data-label]::before')
    expect(label).toContain('content: attr(data-label);')
    expect(label).toContain('clip-path: inset(50%);')
    expect(label).not.toContain('display: none')
    // An identifier takes one line of the width its column has, and never asks for more.
    const id = rule(styles, '.audit-id')
    expect(id).toContain('white-space: nowrap;')
    expect(id).toContain('text-overflow: ellipsis;')
    const column = rule(styles, '.audit-copyable')
    expect(column).toContain('width: 0;')
    expect(column).toContain('min-width: 100%;')
  })

  it('starts captions at the same edge in table and card modes', () => {
    const base = rule(styles, '.table caption')
    expect(base).toContain('text-align: start;')
    expect(base).toContain('margin-bottom: var(--space-2);')
    const caption = rule(container('not (min-width: 640px)'), '.table caption')
    expect(caption).toContain('display: block;')
    expect(caption).toContain('width: 100%;')
    expect(caption).toContain('text-align: start;')
    expect(caption).toContain('margin-bottom: var(--space-2);')
  })

  it('moves whole details of a row to a further line and never splits a date or a time', () => {
    const line = rule(styles, '.row-meta-wrap')
    expect(line).toContain('flex-wrap: wrap;')
    // The separator that would start a line is cut off with the same width it is drawn in.
    expect(line).toContain('margin-inline-start: -1rem;')
    expect(line).toContain('clip-path: inset(0 0 0 1rem);')
    expect(rule(styles, '.row-meta > * + *::before')).toContain('width: 1rem;')
    expect(rule(styles, '.row-meta-wrap > :first-child')).toContain('padding-inline-start: 1rem;')
    expect(rule(styles, '.booking-row .row-meta > time')).toContain('flex: none;')
    expect(rule(styles, '.date-time > span')).toContain('white-space: nowrap;')
  })

  it('keeps the activity table a table from 400px', () => {
    const analytics = document.createElement('table')
    analytics.className = 'table table-analytics'
    // Test the selectors that actually switch tables to block layout in each range.
    const blockSelectors = (source: string) =>
      [...source.matchAll(/([^{}]+)\{\s*display: block;/g)].map((match) => match[1]?.trim() ?? '')
    expect(
      blockSelectors(container('not (min-width: 400px)')).some((selector) =>
        analytics.matches(selector),
      ),
    ).toBe(true)
    expect(
      blockSelectors(container('not (min-width: 880px)')).some((selector) =>
        analytics.matches(selector),
      ),
    ).toBe(false)
    expect(
      blockSelectors(container('not (min-width: 640px)')).some((selector) =>
        analytics.matches(selector),
      ),
    ).toBe(false)
    expect(
      rule(
        container('(min-width: 400px) and (not (min-width: 640px))'),
        '.table-analytics caption',
      ),
    ).toContain('display: table-caption;')
  })
})
