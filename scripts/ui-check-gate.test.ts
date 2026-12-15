import { spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { auditLocales, auditPages } from '../tools/e2e/audit-pages.ts'
import { layoutViewports } from '../tools/e2e/layout.ts'
import { auditShardArgs, layoutShardCount } from '../tools/e2e/layout-shards.ts'
import type { AuditFinding, AuditReport } from '../tools/e2e/reports.ts'
import type { ReportIdentity, UiCheckException } from '../tools/e2e/ui-check-gate.ts'

const gateModule =
  process.env.HOURMERE_UI_GATE_MODULE ??
  new URL('../tools/e2e/ui-check-gate.ts', import.meta.url).href
const {
  evaluateUiGate,
  expectedFromPlaywrightList,
  listExpectedReports,
  listUiMeasurements,
  reportIdentity,
  uiGateFindingsSummary,
}: typeof import('../tools/e2e/ui-check-gate.ts') = await import(gateModule)

const directories: string[] = []
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true })
})

let axeMatrix: Promise<ReportIdentity[]> | undefined
function fullAxeMatrix() {
  axeMatrix ??= listExpectedReports('a11y')
  return axeMatrix
}

const pseudoShardCount = 4
const pseudoListings: ReturnType<typeof listUiMeasurements>[] = []
function pseudoShardListing(shard: number) {
  const listing =
    pseudoListings[shard - 1] ?? listUiMeasurements('pseudo-layout', `${shard}/${pseudoShardCount}`)
  pseudoListings[shard - 1] = listing
  return listing
}

async function copySummary(directory: string, gate: string) {
  const summarySource = await readFile(
    process.env.HOURMERE_UI_SUMMARY_MODULE ??
      new URL('../tools/e2e/reports-summary.ts', import.meta.url),
    'utf8',
  )
  const copiedSummary = join(directory, 'summary.mts')
  await writeFile(
    copiedSummary,
    summarySource
      .replace(
        "'./reports.ts'",
        JSON.stringify(new URL('../tools/e2e/reports.ts', import.meta.url).href),
      )
      .replace("'./ui-check-gate.ts'", JSON.stringify(gate))
      .replace(
        "new URL('./ui-check-exceptions.json', import.meta.url)",
        `new URL(${JSON.stringify(new URL('../tools/e2e/ui-check-exceptions.json', import.meta.url).href)})`,
      ),
  )
  return copiedSummary
}

function report(findings: AuditFinding[] = []): AuditReport {
  return {
    version: 1,
    kind: 'layout',
    page: 'booking',
    viewport: { width: 320, height: 568 },
    locale: 'en-US',
    theme: 'light',
    findings,
  }
}

function exception(overrides: Partial<UiCheckException> = {}): UiCheckException {
  return {
    suite: 'layout',
    page: 'booking',
    viewport: { width: 320, height: 568 },
    locale: 'en-US',
    theme: 'light',
    category: 'element-overflow',
    reason: 'Synthetic reviewed issue',
    expires: '2099-01-01',
    ...overrides,
  }
}

function gate(overrides: Partial<Parameters<typeof evaluateUiGate>[0]> = {}) {
  return evaluateUiGate({
    suite: 'layout',
    reports: [report()],
    executions: [{ suite: 'layout', exitCode: 0, blocking: false }],
    expected: [report()],
    exceptions: [],
    today: '2030-01-02',
    ...overrides,
  })
}

describe('blocking UI gate', () => {
  it('passes a complete clean scan', () => {
    expect(gate().passed).toBe(true)
  })

  it('passes recovered navigation and still blocks a finding from the completed scan', () => {
    const flaky: AuditFinding = {
      code: 'scan-flaky',
      phase: 'navigate',
      errors: [{ step: 'wait-for-heading', message: 'locator.waitFor: Timeout 5000ms exceeded.' }],
    }
    const recovered = gate({ reports: [report([flaky])] })
    expect(recovered.passed).toBe(true)
    expect(recovered.blockingFindings).toBe(0)
    const defect = gate({ reports: [report([flaky, { code: 'element-overflow' }])] })
    expect(defect.passed).toBe(false)
    expect(defect.blockingFindingDetails.map(({ category }) => category)).toEqual([
      'element-overflow',
    ])
  })

  it.each([
    'document-overflow',
    'element-overflow',
    'oversized-fixed',
    'small-input-font',
    'small-target',
    'obscured-focus',
    'outside-viewport-focus',
    'keyboard-limit',
    'scan-error',
  ] as const)('fails layout category %s', (code) => {
    const result = gate({ reports: [report([{ code }])] })
    expect(result.passed).toBe(false)
    expect(result.blockingFindings).toBe(1)
  })

  it.each(['axe-serious', 'axe-critical'] as const)('fails %s', (code) => {
    const input = { ...report([{ code, rule: 'button-name' }]), kind: 'a11y' as const }
    const result = gate({
      suite: 'a11y',
      reports: [input],
      expected: [input],
      executions: [{ suite: 'a11y', exitCode: 0, blocking: false }],
    })
    expect(result.passed).toBe(false)
    expect(result.blockingFindings).toBe(1)
  })

  it('passes informational incomplete, moderate and minor axe results', () => {
    const input = {
      ...report(),
      kind: 'a11y' as const,
      axe: {
        passes: 10,
        incomplete: 3,
        moderate: 2,
        minor: 1,
        moderateRules: ['region'],
        minorRules: ['landmark-one-main'],
      },
    }
    expect(
      gate({
        suite: 'a11y',
        reports: [input],
        expected: [input],
        executions: [{ suite: 'a11y', exitCode: 0, blocking: false }],
      }).passed,
    ).toBe(true)
  })

  it('fails missing reports', () => {
    expect(gate({ reports: [] }).failures).toContain('Missing reports: 1')
    expect(gate({ reports: [] }).passed).toBe(false)
  })

  it('rejects duplicates replacing a lost scan even when totals match', () => {
    const expected = [report(), { ...report(), theme: 'dark' as const }]
    const result = gate({ expected, reports: [report(), report()] })
    expect(result.passed).toBe(false)
    expect(result.failures).toContain('Missing reports: 1')
    expect(result.failures).toContain('Duplicate reports: 1')
  })

  it('rejects unexpected states', () => {
    const result = gate({ reports: [report(), { ...report(), theme: 'dark' }] })
    expect(result.passed).toBe(false)
    expect(result.failures).toContain('Unexpected reports: 1')
  })

  it('fails unreadable reports', () => {
    const result = gate({ unreadable: 1 })
    expect(result.passed).toBe(false)
    expect(result.failures).toContain('Unreadable reports: 1')
  })

  it('fails missing browser execution metadata', () => {
    expect(gate({ executions: [] }).passed).toBe(false)
  })

  it('fails duplicate browser execution metadata', () => {
    const execution = { suite: 'layout', exitCode: 0, blocking: false }
    expect(gate({ executions: [execution, execution] }).passed).toBe(false)
  })

  it.each(['layout', 'a11y', 'cross-engine', 'pseudo-layout'] as const)(
    'fails nonzero %s browser exit',
    (suite) => {
      const result = gate({
        suite,
        reports: [],
        expected: [],
        executions: [{ suite, exitCode: 7, blocking: false }],
      })
      expect(result.passed).toBe(false)
      expect(result.failures).toContain(
        `Browser execution failed (exit 7); see the Run ${suite} measurement step log`,
      )
    },
  )

  it('passes a successful cross-engine execution', () => {
    expect(
      gate({
        suite: 'cross-engine',
        reports: [],
        expected: [],
        executions: [{ suite: 'cross-engine', exitCode: 0, blocking: true }],
      }).passed,
    ).toBe(true)
  })

  it('rejects scan-time legacy axe suppression', () => {
    const result = gate({ reports: [{ ...report(), exempted: 1 }] })
    expect(result.passed).toBe(false)
    expect(result.failures).toContain('Legacy axe exemptions must move to ui-check-exceptions.json')
  })
})

describe('checked-in exceptions', () => {
  it('starts empty', async () => {
    expect(JSON.parse(await readFile('tools/e2e/ui-check-exceptions.json', 'utf8'))).toEqual([])
  })

  it('passes an exact matching layout exception', () => {
    const result = gate({
      reports: [report([{ code: 'element-overflow' }])],
      exceptions: [exception()],
    })
    expect(result.passed).toBe(true)
    expect(result.exemptedFindings).toBe(1)
  })

  it.each([
    { selector: 'div.grid' },
    { viewport: { width: 320, height: 568, selector: 'div.grid' } },
  ])('rejects unknown exception keys instead of silently broadening scope %#', (extra) => {
    const result = gate({
      reports: [report([{ code: 'element-overflow' }])],
      exceptions: [{ ...exception(), ...extra }],
    })
    expect(result.passed).toBe(false)
    expect(result.exemptedFindings).toBe(0)
    expect(result.blockingFindings).toBe(1)
    expect(result.failures).toContain(
      'Invalid UI check exception: 1 (unknown keys; allowed: suite, page, viewport, locale, theme, category, rule, reason, expires; viewport allows only width, height)',
    )
  })

  it.each([
    { page: 'host' },
    { viewport: { width: 360, height: 800 } },
    { locale: 'zh-CN' },
    { theme: 'dark' },
  ] as const)('does not except a second report with a different selector %#', (selector) => {
    const first = report([{ code: 'element-overflow' }])
    const second = { ...first, ...selector }
    const result = gate({
      expected: [first, second],
      reports: [first, second],
      exceptions: [exception()],
    })
    expect(result.passed).toBe(false)
    expect(result.exemptedFindings).toBe(1)
    expect(result.blockingFindings).toBe(1)
  })

  it('does not except another finding category on the same report', () => {
    const result = gate({
      reports: [report([{ code: 'element-overflow' }, { code: 'document-overflow' }])],
      exceptions: [exception()],
    })
    expect(result.passed).toBe(false)
    expect(result.exemptedFindings).toBe(1)
    expect(result.blockingFindings).toBe(1)
  })

  it('matches an axe exception only to its named rule', () => {
    const input = {
      ...report([{ code: 'axe-serious', rule: 'button-name' }]),
      kind: 'a11y' as const,
    }
    const options = {
      suite: 'a11y' as const,
      reports: [input],
      expected: [input],
      executions: [{ suite: 'a11y', exitCode: 0, blocking: false }],
      exceptions: [exception({ suite: 'a11y', category: 'axe-serious', rule: 'button-name' })],
    }
    expect(gate(options).passed).toBe(true)
    expect(
      gate({
        ...options,
        reports: [{ ...input, findings: [{ code: 'axe-serious', rule: 'label' }] }],
      }).passed,
    ).toBe(false)
  })

  it('requires an axe rule instead of allowing a whole severity', () => {
    const result = gate({ exceptions: [exception({ suite: 'a11y', category: 'axe-serious' })] })
    expect(result.passed).toBe(false)
    expect(result.failures).toContain('Invalid UI check exception: 1')
  })

  it('fails an expired matching exception', () => {
    const result = gate({
      reports: [report([{ code: 'element-overflow' }])],
      exceptions: [exception({ expires: '2030-01-01' })],
    })
    expect(result.passed).toBe(false)
    expect(result.failures).toContain('Expired UI check exception: 1')
  })

  it('validates expiry globally across lanes', () => {
    const result = gate({
      exceptions: [
        exception({ suite: 'a11y', category: 'axe-serious', rule: 'label', expires: '2030-01-01' }),
      ],
    })
    expect(result.passed).toBe(false)
    expect(result.failures).toContain('Expired UI check exception: 1')
  })

  it('fails a stale exception that no longer matches a finding', () => {
    const result = gate({ exceptions: [exception()] })
    expect(result.passed).toBe(false)
    expect(result.failures).toContain('Stale UI check exception: 1')
  })

  it('fails selectors absent from the full matrix', () => {
    const result = gate({ exceptions: [exception({ viewport: { width: 999, height: 999 } })] })
    expect(result.passed).toBe(false)
    expect(result.failures).toContain('Stale UI check exception: 1')
  })

  it('leaves another shard to validate its own exact selector', () => {
    const anotherShard = { ...report(), theme: 'dark' as const }
    const result = gate({
      allExpected: [report(), anotherShard],
      exceptions: [exception({ theme: 'dark' })],
    })
    expect(result.passed).toBe(true)
  })

  it.each([
    undefined,
    {},
    [exception({ reason: '' })],
    [exception({ expires: '2030-02-30' })],
    [exception({ category: 'scan-error' })],
    [exception({ category: 'invalid-exemption' })],
    [exception({ category: 'expired-exemption' })],
    [exception({ theme: '*' as 'light' })],
    [exception({ page: 'nonexistent-page' })],
    [exception({ rule: true as unknown as string })],
  ])('fails invalid exception input %#', (exceptions) => {
    expect(gate({ exceptions }).passed).toBe(false)
  })

  it('never excepts scan errors or structural failures', () => {
    const result = gate({
      reports: [report([{ code: 'scan-error' }])],
      exceptions: [exception({ category: 'scan-error' })],
    })
    expect(result.passed).toBe(false)
    expect(result.blockingFindings).toBe(1)
  })
})

describe('blocking finding details', () => {
  it('lists at most 20 unexcepted findings with all exception fields and the remainder', () => {
    const result = gate({
      reports: [
        report([
          { code: 'element-overflow' },
          ...Array.from({ length: 23 }, () => ({
            code: 'axe-serious' as const,
            rule: 'button-name',
            element: { tag: 'button', index: 3, selector: 'button.grid[data-testid="submit"]' },
          })),
        ]),
      ],
      exceptions: [exception()],
    })
    expect(result.blockingFindings).toBe(23)
    expect(result.exemptedFindings).toBe(1)
    expect(result.blockingFindingDetails).toHaveLength(20)
    expect(result.blockingFindingDetails[0]).toEqual({
      page: 'booking',
      viewport: { width: 320, height: 568 },
      locale: 'en-US',
      theme: 'light',
      category: 'axe-serious',
      rule: 'button-name',
      selector: 'button.grid[data-testid="submit"]',
    })
    const summary = uiGateFindingsSummary(result)
    expect(summary).toContain(
      '| booking | 320x568 | en-US | light | axe-serious | button-name | button.grid[data-testid="submit"] |',
    )
    expect(summary.match(/\| booking \|/g)).toHaveLength(20)
    expect(summary).toContain('3 more blocking findings')
    expect(summary).not.toContain('element-overflow')
  })

  it('keeps DOM content, unknown fields and unsafe selectors out of details', () => {
    const input = report([
      {
        code: 'element-overflow',
        element: {
          tag: 'div',
          index: 1,
          selector: 'div[data-email="UI_GATE_PRIVACY_CANARY_NONSECRET"]',
        },
      },
    ])
    Object.assign(input.findings[0] ?? {}, { html: 'UI_GATE_PRIVACY_CANARY_NONSECRET' })
    const result = gate({ reports: [input] })
    const summary = uiGateFindingsSummary(result)
    expect(JSON.stringify(result.blockingFindingDetails)).not.toContain(
      'UI_GATE_PRIVACY_CANARY_NONSECRET',
    )
    expect(summary).not.toContain('UI_GATE_PRIVACY_CANARY_NONSECRET')
    expect(summary).toContain('| element-overflow | — | — |')
    expect(uiGateFindingsSummary(gate())).toBe('Blocking findings / 阻断问题：0')
  })
})

describe('matrix-derived report completeness', () => {
  it('expands selected states using the page-specific locale matrix', () => {
    const selected = expectedFromPlaywrightList(
      {
        suites: [
          {
            title: '320x568 light en-US',
            specs: [{ title: 'measure every page', tests: [{ projectName: 'layout' }] }],
          },
        ],
      },
      'layout',
      new Map(),
    )
    expect(selected.filter(({ locale }) => locale === 'en-GB').map(({ page }) => page)).toEqual(
      auditPages.filter(({ id }) => auditLocales(id).includes('en-GB')).map(({ id }) => id),
    )
    expect(selected.filter(({ locale }) => locale === 'en-US').map(({ page }) => page)).toEqual(
      auditPages.filter(({ id }) => auditLocales(id).includes('en-US')).map(({ id }) => id),
    )
  })

  it('takes axe viewports from configured projects and selects only the listed batch', () => {
    const viewport = { width: 777, height: 999 }
    const selected = expectedFromPlaywrightList(
      {
        suites: [
          {
            title: 'dark en-US',
            specs: [
              {
                title: 'scan serious and critical WCAG violations (batch 2)',
                tests: [{ projectName: 'probe' }],
              },
            ],
          },
        ],
      },
      'a11y',
      new Map([['probe', viewport]]),
    )
    expect(selected.map((identity: ReportIdentity) => identity.page)).toEqual(
      auditPages
        .filter(({ id }) => auditLocales(id).includes('en-US'))
        .slice(32, 64)
        .map(({ id }) => id),
    )
    expect(selected.every((identity: ReportIdentity) => identity.viewport === viewport)).toBe(true)
  })

  it('rejects failed, empty or duplicate test enumerations', () => {
    expect(() =>
      expectedFromPlaywrightList({ suites: [], errors: [{}] }, 'layout', new Map()),
    ).toThrow()
    expect(() => expectedFromPlaywrightList({ suites: [] }, 'layout', new Map())).toThrow()
    // A selected shard may hold only preparation tests; failures and duplicates still throw.
    expect(
      expectedFromPlaywrightList({ suites: [] }, 'layout', new Map(), { allowEmpty: true }),
    ).toEqual([])
    expect(() =>
      expectedFromPlaywrightList({ suites: [], errors: [{}] }, 'layout', new Map(), {
        allowEmpty: true,
      }),
    ).toThrow()
    expect(() =>
      expectedFromPlaywrightList(
        {
          suites: [
            {
              title: '320x568 light en-US',
              specs: [
                {
                  title: 'measure every page',
                  tests: [{ projectName: 'layout' }, { projectName: 'layout' }],
                },
              ],
            },
          ],
        },
        'layout',
        new Map(),
      ),
    ).toThrow()
  })

  it('gives each layout shard one complete viewport and partitions the full matrix', async () => {
    const { listing } = await listUiMeasurements('layout')
    const allExpected = expectedFromPlaywrightList(listing, 'layout', new Map())
    const filters = layoutViewports.map((_, index) => {
      const args = auditShardArgs('layout', `${index + 1}/${layoutShardCount}`)
      expect(args).toHaveLength(1)
      const [argument = ''] = args
      expect(argument).toMatch(/^--grep=/)
      return new RegExp(argument.slice('--grep='.length), 'i')
    })
    // Layout shards match explicit tags. Apply the production filters to the
    // real inventory, including focused checks that emit no matrix reports.
    type ListedSuite = (typeof listing.suites)[number]
    type ListedSpec = NonNullable<ListedSuite['specs']>[number]
    // The JSON reporter strips the @ that Playwright includes in its grep title.
    const grepTags = (spec: ListedSpec) => (spec.tags ?? []).map((tag) => `@${tag}`).join(' ')
    function select(node: ListedSuite, filter: RegExp): ListedSuite {
      const specs = node.specs?.filter((spec) => filter.test(grepTags(spec)))
      return {
        ...node,
        specs,
        suites: node.suites?.map((suite) => select(suite, filter)),
      }
    }
    function checkTags(node: ListedSuite) {
      for (const spec of node.specs ?? []) {
        expect(
          filters.filter((filter) => filter.test(grepTags(spec))),
          spec.title,
        ).toHaveLength(1)
      }
      for (const suite of node.suites ?? []) checkTags(suite)
    }
    for (const suite of listing.suites) checkTags(suite)
    const shards = filters.map((filter) =>
      expectedFromPlaywrightList(
        { ...listing, suites: listing.suites.map((suite) => select(suite, filter)) },
        'layout',
        new Map(),
      ),
    )
    const selected = shards.flat()
    const reportsPerViewportAndTheme = auditPages.reduce(
      (total, page) => total + auditLocales(page.id).length,
      0,
    )
    expect(allExpected).toHaveLength(layoutViewports.length * 2 * reportsPerViewportAndTheme)
    expect(new Set(selected.map(reportIdentity)).size).toBe(selected.length)
    expect(new Set(selected.map(reportIdentity))).toEqual(new Set(allExpected.map(reportIdentity)))
    for (const [index, viewport] of layoutViewports.entries()) {
      const shard = shards[index] ?? []
      expect(shard).toHaveLength(2 * reportsPerViewportAndTheme)
      expect(
        shard.every(
          (report) =>
            report.viewport.width === viewport.width && report.viewport.height === viewport.height,
        ),
      ).toBe(true)
    }
  }, 30_000)

  it('lists layout and axe shards with isolated suite selection', async () => {
    // Give the CLI check its own test so the full layout listing does not share its deadline.
    const previousSuite = process.env.HOURMERE_UI_SUITE
    const [axeShard, firstShard] = await Promise.all([
      listExpectedReports('a11y', '1/4'),
      listExpectedReports('layout', `1/${layoutShardCount}`),
    ])
    expect(process.env.HOURMERE_UI_SUITE).toBe(previousSuite)
    expect(axeShard.length).toBeGreaterThan(0)
    const viewport = layoutViewports[0]
    const expected = auditPages.flatMap(({ id: page }) =>
      auditLocales(page).flatMap((locale) =>
        (['light', 'dark'] as const).map((theme) =>
          reportIdentity({ kind: 'layout', page, viewport, locale, theme }),
        ),
      ),
    )
    expect(firstShard.map(reportIdentity).sort()).toEqual(expected.sort())
  }, 30_000)

  it('partitions the full axe matrix across CI shards without running browsers', async () => {
    const allExpected = await fullAxeMatrix()
    const shards: ReportIdentity[][] = []
    // Keep using Playwright's native sharding for axe.
    for (let shard = 1; shard <= 4; shard++)
      shards.push(await listExpectedReports('a11y', `${shard}/4`))
    const selected = shards.flat()
    const expected = auditPages.flatMap(({ id }) =>
      auditLocales(id).flatMap((locale) =>
        (['light', 'dark'] as const).flatMap((theme) =>
          [
            { width: 1280, height: 720 },
            { width: 390, height: 844 },
          ].map((viewport) => reportIdentity({ kind: 'a11y', page: id, locale, theme, viewport })),
        ),
      ),
    )
    expect(shards.every((shard) => shard.length > 0)).toBe(true)
    expected.sort()
    expect(allExpected.map(reportIdentity).sort()).toEqual(expected)
    expect(selected.map(reportIdentity).sort()).toEqual(expected)
  }, 120_000)

  it('partitions both pseudo-locales at every viewport across all four shards', async () => {
    const full = await listExpectedReports('pseudo-layout')
    const { listing: fullListing } = await listUiMeasurements('pseudo-layout')
    const shards: ReportIdentity[][] = []
    const viewportMatrix = [
      { width: 320, height: 568 },
      { width: 390, height: 844 },
      { width: 768, height: 1024 },
      { width: 1280, height: 720 },
    ]
    const expected = viewportMatrix.flatMap((viewport) =>
      auditPages.flatMap(({ id: page }) =>
        (['en-XA', 'ar-XB'] as const).map((locale) =>
          reportIdentity({ kind: 'pseudo-layout', page, locale, viewport, theme: 'light' }),
        ),
      ),
    )
    type ListedSuite = Awaited<ReturnType<typeof listUiMeasurements>>['listing']['suites'][number]
    function specs(node: ListedSuite): NonNullable<ListedSuite['specs']> {
      return [...(node.specs ?? []), ...(node.suites ?? []).flatMap(specs)]
    }
    const shardIds: Array<Array<string | undefined>> = []
    for (const [index, viewport] of viewportMatrix.entries()) {
      const shard = index + 1
      const { listing } = await pseudoShardListing(shard)
      const reports = expectedFromPlaywrightList(listing, 'pseudo-layout', new Map())
      expect(reports).toHaveLength(auditPages.length * 2)
      expect(
        reports.every(
          (report) =>
            report.viewport.width === viewport.width && report.viewport.height === viewport.height,
        ),
      ).toBe(true)
      shards.push(reports)
      shardIds.push(listing.suites.flatMap(specs).map(({ id }) => id))
    }
    const fullSpecs = fullListing.suites.flatMap(specs)
    expect(new Set(fullSpecs.map(({ file }) => file))).toEqual(
      new Set([
        'pseudo-layout.spec.ts',
        'pseudo-layout-bookings.spec.ts',
        'pseudo-layout-copy.spec.ts',
        'pseudo-layout-detail.spec.ts',
        'pseudo-layout-sidebar.spec.ts',
      ]),
    )
    expect(shardIds.flat().sort()).toEqual(fullSpecs.map(({ id }) => id).sort())
    const shardSizes = shardIds.map((ids) => ids.length)
    expect(Math.max(...shardSizes) - Math.min(...shardSizes)).toBeLessThanOrEqual(1)
    expect(shards.every((shard) => shard.length > 0)).toBe(true)
    expect(full.map(reportIdentity).sort()).toEqual(expected.sort())
    expect(shards.flat().map(reportIdentity).sort()).toEqual(expected)

    const withoutDetail = {
      ...fullListing,
      suites: fullListing.suites.filter(({ title }) => title !== 'pseudo-layout-detail.spec.ts'),
    }
    expect(() =>
      expectedFromPlaywrightList(withoutDetail, 'pseudo-layout', new Map(), {
        requireAllPseudoChecks: true,
      }),
    ).toThrow('Incomplete pseudo-layout regression test inventory')

    const focusedCheck = fullSpecs.find(({ file }) => file === 'pseudo-layout-detail.spec.ts')
    if (!focusedCheck) throw new Error('Expected a routing details regression test')
    expect(() =>
      expectedFromPlaywrightList(
        { suites: [{ title: 'detail actions', specs: [{ ...focusedCheck, tags: [] }] }] },
        'pseudo-layout',
        new Map(),
        { allowEmpty: true },
      ),
    ).toThrow('Pseudo-layout test must select exactly one viewport shard')
  }, 120_000)

  it('blocks a pseudo-localised shard with a missing report or scan error', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'hourmere-ui-pseudo-summary-'))
    directories.push(directory)
    const { listing } = await pseudoShardListing(1)
    const expected = expectedFromPlaywrightList(listing, 'pseudo-layout', new Map())
    const fixtureGate = join(directory, 'gate.mts')
    await writeFile(
      fixtureGate,
      `export * from ${JSON.stringify(gateModule)}
const expected = ${JSON.stringify(expected)}
export async function loadExpectedReports(suite, shard) {
  if (suite !== 'pseudo-layout' || shard !== '1/4') throw new Error('Expected the pseudo-layout shard')
  return { expected, allExpected: expected }
}
`,
    )
    const summary = await copySummary(directory, fixtureGate)
    for (const { page, locale, viewport } of expected) {
      const path = join(directory, `pseudo-${viewport.width}-${locale}-${page}.json`)
      await writeFile(
        path,
        JSON.stringify({
          page,
          locale,
          width: viewport.width,
          findings: {
            overflow: [{ code: 'document-overflow' }],
            extra: [{ code: 'unmarked-copy', selector: 'UI_GATE_PRIVACY_CANARY_NONSECRET' }],
          },
        }),
      )
    }
    await writeFile(
      join(directory, 'pseudo-layout-execution.json'),
      JSON.stringify({
        kind: 'execution',
        schemaVersion: 1,
        suite: 'pseudo-layout',
        exitCode: 0,
        blocking: false,
      }),
    )
    const summarize = () =>
      spawnSync(process.execPath, [summary, directory, '--suite=pseudo-layout', '--shard=1/4'], {
        encoding: 'utf8',
        env: { ...process.env, GITHUB_STEP_SUMMARY: '' },
      })
    const clean = summarize()
    expect(clean.status, clean.stderr).toBe(0)
    expect(clean.stdout).toContain(`Expected reports / 预期报告：${expected.length}`)
    expect(clean.stdout).not.toContain('UI_GATE_PRIVACY_CANARY_NONSECRET')
    const report = expected.find(({ locale }) => locale === 'ar-XB')
    if (!report) throw new Error('Expected an RTL pseudo-localisation report')
    const { page, locale, viewport } = report
    const path = join(directory, `pseudo-${viewport.width}-${locale}-${page}.json`)
    await rm(path)
    const missing = summarize()
    expect(missing.status, missing.stderr).toBe(1)
    expect(missing.stdout).toContain('Missing reports: 1')
    await writeFile(
      path,
      JSON.stringify({ page, locale, width: viewport.width, findings: { scanError: 'measure' } }),
    )
    const scanError = summarize()
    expect(scanError.status, scanError.stderr).toBe(1)
    expect(scanError.stdout).toContain(
      `| ${page} | ${viewport.width}x${viewport.height} | ar-XB | light | scan-error | — | — |`,
    )
  }, 30_000)

  it('makes the terminal summary red for regression, loss, unreadable JSON and browser exit', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'hourmere-ui-gate-summary-'))
    directories.push(directory)
    const expected = await fullAxeMatrix()
    // Exercise the CLI in fresh processes with the same real matrix in every case.
    const fixtureGate = join(directory, 'gate.mts')
    await writeFile(
      fixtureGate,
      `export * from ${JSON.stringify(gateModule)}
const expected = ${JSON.stringify(expected)}
export async function loadExpectedReports(suite) {
  if (suite !== 'a11y') throw new Error('Expected the axe suite')
  return { expected, allExpected: expected }
}
`,
    )
    const summary = await copySummary(directory, fixtureGate)
    for (const [index, identity] of expected.entries())
      await writeFile(
        join(directory, `report-${index}.json`),
        JSON.stringify({
          ...identity,
          version: 1,
          findings: [],
          axe: { passes: 10, incomplete: 1 },
        }),
      )
    const execution = join(directory, 'a11y-execution.json')
    await writeFile(
      execution,
      JSON.stringify({
        schemaVersion: 1,
        kind: 'execution',
        suite: 'a11y',
        exitCode: 0,
        blocking: false,
      }),
    )
    const summarize = () =>
      spawnSync(process.execPath, [summary, directory, '--suite=a11y'], {
        encoding: 'utf8',
        env: { ...process.env, GITHUB_STEP_SUMMARY: '' },
      })
    const clean = summarize()
    expect(clean.status, clean.stderr).toBe(0)
    expect(clean.stdout).toContain('blocking / 阻断')
    expect(clean.stdout).toContain(`incomplete ${expected.length}`)
    expect(clean.stdout).toContain('Blocking findings / 阻断问题：0')
    const first = join(directory, 'report-0.json')
    const original = await readFile(first, 'utf8')
    const failingReport = JSON.parse(original) as AuditReport
    failingReport.findings = [
      {
        code: 'axe-serious',
        rule: 'button-name',
        element: { tag: 'button', index: 1, selector: 'button.submit' },
      },
    ]
    Object.assign(failingReport.findings[0] ?? {}, { html: 'UI_GATE_PRIVACY_CANARY_NONSECRET' })
    await writeFile(first, JSON.stringify(failingReport))
    const regression = summarize()
    expect(regression.status).toBe(1)
    expect(regression.stdout).toContain(
      `| ${failingReport.page} | ${failingReport.viewport.width}x${failingReport.viewport.height} | ${failingReport.locale} | ${failingReport.theme} | axe-serious | button-name | button.submit |`,
    )
    expect(regression.stdout).not.toContain('UI_GATE_PRIVACY_CANARY_NONSECRET')
    await writeFile(first, original)
    await rm(first)
    const missing = summarize()
    expect(missing.status).toBe(1)
    expect(missing.stdout).toContain('Missing reports: 1')
    await writeFile(first, 'UI_GATE_PRIVACY_CANARY_NONSECRET')
    const unreadable = summarize()
    expect(unreadable.status).toBe(1)
    expect(unreadable.stdout).not.toContain('UI_GATE_PRIVACY_CANARY_NONSECRET')
    await writeFile(first, original)
    await writeFile(
      execution,
      JSON.stringify({
        schemaVersion: 1,
        kind: 'execution',
        suite: 'a11y',
        exitCode: 7,
        blocking: false,
      }),
    )
    const failedBrowser = summarize()
    expect(failedBrowser.status).toBe(1)
    expect(failedBrowser.stdout).toContain(
      'Browser execution failed (exit 7); see the Run a11y measurement step log',
    )
  }, 30_000)

  it.each([
    { mode: 'exit', reason: 'Playwright listing failed' },
    { mode: 'signal', reason: 'Playwright listing failed' },
    { mode: 'missing-file', reason: 'Cannot read JSON reporter file (ENOENT)' },
    { mode: 'empty-file', reason: 'JSON reporter file is empty' },
    { mode: 'invalid-json', reason: 'Invalid JSON reporter output' },
    { mode: 'empty-matrix', reason: 'Empty or duplicate UI measurement matrix' },
  ])(
    'prints the enumeration failure for $mode and the bounded stderr tail',
    async ({ mode, reason }) => {
      const directory = await mkdtemp(join(tmpdir(), 'hourmere-ui-list-error-'))
      directories.push(directory)
      const child = join(directory, 'list.mjs')
      await writeFile(
        child,
        `import { writeFileSync } from 'node:fs';
      process.stderr.write('LIST_DIAGNOSTIC_HEAD' + 'x'.repeat(5000) + 'LIST_DIAGNOSTIC_TAIL');
      if (${JSON.stringify(mode)} === 'exit') process.exitCode = 9;
      if (${JSON.stringify(mode)} === 'signal') process.kill(process.pid, 'SIGTERM');
      const contents = {
        'empty-file': '',
        'invalid-json': 'UI_GATE_PRIVACY_CANARY_NONSECRET',
        'empty-matrix': '{"suites":[]}',
      }[${JSON.stringify(mode)}];
      if (contents !== undefined) writeFileSync(process.env.PLAYWRIGHT_JSON_OUTPUT_FILE, contents);
    `,
      )
      const root = new URL('../', import.meta.url)
      const gateSource = await readFile(
        process.env.HOURMERE_UI_GATE_MODULE ??
          new URL('../tools/e2e/ui-check-gate.ts', import.meta.url),
        'utf8',
      )
      const copiedGate = join(directory, 'gate.mts')
      await writeFile(
        copiedGate,
        gateSource
          .replace(
            "'./a11y-batches.ts'",
            JSON.stringify(new URL('tools/e2e/a11y-batches.ts', root).href),
          )
          .replace(
            "'./audit-pages.ts'",
            JSON.stringify(new URL('tools/e2e/audit-pages.ts', root).href),
          )
          .replace(
            "'./audit-projects.ts'",
            JSON.stringify(new URL('tools/e2e/audit-projects.ts', root).href),
          )
          .replace("'./layout.ts'", JSON.stringify(new URL('tools/e2e/layout.ts', root).href))
          .replace(
            "'./layout-shards.ts'",
            JSON.stringify(new URL('tools/e2e/layout-shards.ts', root).href),
          )
          .replace(
            "'./pseudo-layout-matrix.ts'",
            JSON.stringify(new URL('tools/e2e/pseudo-layout-matrix.ts', root).href),
          )
          .replace("'./reports.ts'", JSON.stringify(new URL('tools/e2e/reports.ts', root).href))
          .replace(
            "fileURLToPath(new URL('../../', import.meta.url))",
            JSON.stringify(root.pathname),
          )
          .replace(
            "fileURLToPath(import.meta.resolve('@playwright/test/cli'))",
            JSON.stringify(child),
          ),
      )
      const copiedSummary = await copySummary(directory, copiedGate)
      const result = spawnSync(process.execPath, [copiedSummary, directory, '--suite=layout'], {
        encoding: 'utf8',
        env: { ...process.env, GITHUB_STEP_SUMMARY: '' },
      })
      expect(result.status, result.stderr).toBe(1)
      expect(result.stdout).toContain(`Unable to enumerate UI measurement matrix: ${reason}`)
      expect(result.stdout).toContain(
        mode === 'exit'
          ? 'exit status: 9; signal: none'
          : mode === 'signal'
            ? 'exit status: none; signal: SIGTERM'
            : 'exit status: 0; signal: none',
      )
      expect(result.stdout).toContain('LIST_DIAGNOSTIC_TAIL')
      expect(result.stdout).not.toContain('LIST_DIAGNOSTIC_HEAD')
      expect(result.stdout).not.toContain('UI_GATE_PRIVACY_CANARY_NONSECRET')
    },
  )
})
