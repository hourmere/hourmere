import { type SpawnSyncReturns, spawnSync } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { a11yPageBatches } from './a11y-batches.ts'
import { type AuditLocale, auditLocales, auditPages } from './audit-pages.ts'
import { layoutViewports } from './layout.ts'
import { auditShardArgs } from './layout-shards.ts'
import {
  type AuditFinding,
  type AuditReport,
  type FindingCode,
  safeAuditReport,
} from './reports.ts'

export type BlockingSuite = 'layout' | 'a11y' | 'cross-engine'
export type ReportIdentity = Pick<AuditReport, 'kind' | 'page' | 'theme' | 'locale' | 'viewport'>
export interface AuditExecution {
  suite: string
  exitCode: number
  blocking: boolean
}
export interface UiCheckException extends Omit<ReportIdentity, 'kind'> {
  suite: 'layout' | 'a11y'
  category: FindingCode
  rule?: string
  reason: string
  expires: string
}

const layoutCategories = new Set([
  'document-overflow',
  'element-overflow',
  'oversized-fixed',
  'small-input-font',
  'small-target',
  'obscured-focus',
  'outside-viewport-focus',
  'keyboard-limit',
])
const axeCategories = new Set(['axe-serious', 'axe-critical'])
const locales = new Set(['en-US', 'zh-CN', 'en-GB'])
const themes = new Set(['light', 'dark'])
const positiveInteger = (value: unknown): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value > 0
const exceptionKeys = new Set([
  'suite',
  'page',
  'viewport',
  'locale',
  'theme',
  'category',
  'rule',
  'reason',
  'expires',
])

function unknownExceptionKeys(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false
  return (
    Object.keys(value).some((key) => !exceptionKeys.has(key)) ||
    ('viewport' in value &&
      value.viewport !== null &&
      typeof value.viewport === 'object' &&
      Object.keys(value.viewport).some((key) => key !== 'width' && key !== 'height'))
  )
}

export function reportIdentity(report: ReportIdentity): string {
  return [
    report.kind,
    report.page,
    report.viewport.width,
    report.viewport.height,
    report.locale,
    report.theme,
  ].join(':')
}

function exceptionIdentity(exception: UiCheckException): string {
  return reportIdentity({ ...exception, kind: exception.suite })
}

function validException(value: unknown): value is UiCheckException {
  if (!value || typeof value !== 'object' || unknownExceptionKeys(value)) return false
  const entry = value as UiCheckException
  return (
    (entry.suite === 'layout' || entry.suite === 'a11y') &&
    auditPages.some(({ id }) => id === entry.page) &&
    Boolean(entry.viewport) &&
    positiveInteger(entry.viewport.width) &&
    positiveInteger(entry.viewport.height) &&
    locales.has(entry.locale) &&
    themes.has(entry.theme) &&
    (entry.suite === 'layout' ? layoutCategories : axeCategories).has(entry.category) &&
    (entry.suite !== 'a11y' || typeof entry.rule === 'string') &&
    (entry.rule === undefined ||
      (typeof entry.rule === 'string' && /^[a-z][a-z0-9-]{0,79}$/.test(entry.rule))) &&
    typeof entry.reason === 'string' &&
    entry.reason.trim().length > 0 &&
    typeof entry.expires === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(entry.expires) &&
    Number.isFinite(Date.parse(`${entry.expires}T00:00:00Z`)) &&
    new Date(`${entry.expires}T00:00:00Z`).toISOString().startsWith(entry.expires)
  )
}

function matches(exception: UiCheckException, report: AuditReport, finding: AuditFinding) {
  return (
    exceptionIdentity(exception) === reportIdentity(report) &&
    exception.category === finding.code &&
    (exception.rule === undefined || exception.rule === finding.rule)
  )
}

export function evaluateUiGate({
  suite,
  reports,
  executions,
  unreadable = 0,
  expected,
  allExpected = expected,
  exceptions,
  today = new Date().toISOString().slice(0, 10),
}: {
  suite: BlockingSuite
  reports: AuditReport[]
  executions: AuditExecution[]
  unreadable?: number
  expected: ReportIdentity[]
  allExpected?: ReportIdentity[]
  exceptions: unknown
  today?: string
}) {
  const failures: string[] = []
  const laneExecutions = executions.filter((execution) => execution.suite === suite)
  if (laneExecutions.length !== 1) failures.push('Expected exactly one browser execution report')
  for (const execution of laneExecutions)
    if (execution.exitCode !== 0)
      failures.push(
        `Browser execution failed (exit ${execution.exitCode}); see the Run ${suite} measurement step log`,
      )
  if (unreadable) failures.push(`Unreadable reports: ${unreadable}`)

  const expectedIds = new Set(expected.map(reportIdentity))
  const allExpectedIds = new Set(allExpected.map(reportIdentity))
  const seen = new Set<string>()
  let duplicate = 0
  let unexpected = 0
  for (const report of reports) {
    const identity = reportIdentity(report)
    if (seen.has(identity)) duplicate++
    seen.add(identity)
    if (!expectedIds.has(identity)) unexpected++
  }
  const missing = [...expectedIds].filter((identity) => !seen.has(identity)).length
  if (missing) failures.push(`Missing reports: ${missing}`)
  if (duplicate) failures.push(`Duplicate reports: ${duplicate}`)
  if (unexpected) failures.push(`Unexpected reports: ${unexpected}`)
  if (reports.some((report) => (report.exempted ?? 0) > 0))
    failures.push('Legacy axe exemptions must move to ui-check-exceptions.json')

  const active: UiCheckException[] = []
  if (!Array.isArray(exceptions)) failures.push('Invalid UI check exceptions file')
  else
    for (const [index, entry] of exceptions.entries()) {
      if (!validException(entry)) {
        failures.push(
          `Invalid UI check exception: ${index + 1}${unknownExceptionKeys(entry) ? ' (unknown keys; allowed: suite, page, viewport, locale, theme, category, rule, reason, expires; viewport allows only width, height)' : ''}`,
        )
        continue
      }
      if (entry.expires < today) {
        failures.push(`Expired UI check exception: ${index + 1}`)
        continue
      }
      // Exact selectors assign each entry to one report, hence one measurement shard.
      // Missing selectors fail everywhere; valid selectors are stale-checked by
      // their owning shard only, rather than falsely failing unrelated shards.
      if (entry.suite !== suite) continue
      const identity = exceptionIdentity(entry)
      if (!allExpectedIds.has(identity)) {
        failures.push(`Stale UI check exception: ${index + 1}`)
        continue
      }
      if (!expectedIds.has(identity)) continue
      if (
        !reports.some((report) =>
          report.findings.some((finding) => matches(entry, report, finding)),
        )
      )
        failures.push(`Stale UI check exception: ${index + 1}`)
      else active.push(entry)
    }

  let exemptedFindings = 0
  let blockingFindings = 0
  const blockingFindingDetails: (Omit<ReportIdentity, 'kind'> & {
    category: FindingCode
    rule?: string
    selector?: string
  })[] = []
  for (const input of reports) {
    const report = safeAuditReport(input)
    for (const finding of report.findings) {
      if (active.some((entry) => matches(entry, report, finding))) exemptedFindings++
      else {
        blockingFindings++
        if (blockingFindingDetails.length < 20)
          blockingFindingDetails.push({
            page: report.page,
            viewport: report.viewport,
            locale: report.locale,
            theme: report.theme,
            category: finding.code,
            ...(finding.rule ? { rule: finding.rule } : {}),
            ...(finding.element?.selector ? { selector: finding.element.selector } : {}),
          })
      }
    }
  }
  if (blockingFindings) failures.push(`Unexcepted findings: ${blockingFindings}`)
  return {
    suite,
    passed: failures.length === 0,
    expectedReports: expected.length,
    actualReports: reports.length,
    exemptedFindings,
    blockingFindings,
    blockingFindingDetails,
    failures,
  }
}

export function uiGateFindingsSummary(gate: ReturnType<typeof evaluateUiGate>): string {
  return [
    `Blocking findings / 阻断问题：${gate.blockingFindings}`,
    ...(gate.blockingFindingDetails.length
      ? [
          '',
          '| Page | Viewport | Locale | Theme | Code / category | Axe rule ID | Selector hint |',
          '| --- | --- | --- | --- | --- | --- | --- |',
          ...gate.blockingFindingDetails.map(
            (finding) =>
              `| ${finding.page} | ${finding.viewport.width}x${finding.viewport.height} | ${finding.locale} | ${finding.theme} | ${finding.category} | ${finding.rule ?? '—'} | ${finding.selector ?? '—'} |`,
          ),
        ]
      : []),
    ...(gate.blockingFindings > gate.blockingFindingDetails.length
      ? [
          `… ${gate.blockingFindings - gate.blockingFindingDetails.length} more blocking findings / 更多阻断问题`,
        ]
      : []),
  ].join('\n')
}

type ListProcess = Pick<SpawnSyncReturns<string>, 'status' | 'signal' | 'stderr'>

// Only --list stderr and fixed diagnostic messages are exposed. JSON parser
// errors can include report contents.
export class UiMatrixEnumerationError extends Error {
  constructor(reason: string, child?: ListProcess) {
    super(
      `Unable to enumerate UI measurement matrix: ${reason}${
        child
          ? ` (exit status: ${child.status ?? 'none'}; signal: ${child.signal ?? 'none'}); stderr tail: ${JSON.stringify((child.stderr ?? '').slice(-4000))}`
          : ''
      }`,
    )
  }
}

interface ListedSuite {
  title: string
  specs?: { title: string; tags?: string[]; tests: { projectName: string }[] }[]
  suites?: ListedSuite[]
}
interface PlaywrightList {
  errors?: unknown[]
  suites: ListedSuite[]
}
type ProjectViewports = Map<string, { width: number; height: number }>
class InvalidUiMatrix extends Error {}

// Expand the tests Playwright actually selected, including its shard algorithm,
// by the same pages/locales the scan loops use. Never infer shard sizes by division.
export function expectedFromPlaywrightList(
  listing: PlaywrightList,
  suite: 'layout' | 'a11y',
  projectViewports: ProjectViewports,
  { allowEmpty = false }: { allowEmpty?: boolean } = {},
): ReportIdentity[] {
  if (!listing || !Array.isArray(listing.suites))
    throw new InvalidUiMatrix('JSON reporter output has no suites array')
  if (listing.errors?.length) throw new InvalidUiMatrix('JSON reporter recorded listing errors')
  const expected: ReportIdentity[] = []
  const visit = (node: ListedSuite, parents: string[]) => {
    const titles = [...parents, node.title]
    for (const spec of node.specs ?? []) {
      const batch = /^scan serious and critical WCAG violations \(batch ([1-9]\d*)\)$/.exec(
        spec.title,
      )
      if (suite === 'layout' ? spec.title !== 'measure every page' : !batch) continue
      const state = titles
        .map((title) =>
          suite === 'layout'
            ? /^(\d+)x(\d+) (light|dark) (en-US|zh-CN)$/.exec(title)
            : /^(light|dark) (en-US|zh-CN|en-GB)$/.exec(title),
        )
        .find((match) => match !== null)
      if (!state) throw new InvalidUiMatrix('Unknown UI measurement test state')
      const theme = state[suite === 'layout' ? 3 : 1] as AuditReport['theme']
      const locale = state[suite === 'layout' ? 4 : 2] as AuditReport['locale']
      const locales: AuditLocale[] =
        suite === 'layout' && locale === 'en-US' ? [locale, 'en-GB'] : [locale]
      const pages = batch ? a11yPageBatches(locale)[Number(batch[1]) - 1] : auditPages
      if (!pages) throw new InvalidUiMatrix('Unknown axe page batch')
      for (const test of spec.tests) {
        const viewport =
          suite === 'layout'
            ? { width: Number(state[1]), height: Number(state[2]) }
            : projectViewports.get(test.projectName)
        if (!viewport || !positiveInteger(viewport.width) || !positiveInteger(viewport.height))
          throw new InvalidUiMatrix('Unknown UI measurement project viewport')
        for (const page of pages)
          for (const measuredLocale of locales)
            if (auditLocales(page.id).includes(measuredLocale))
              expected.push({ kind: suite, page: page.id, theme, locale: measuredLocale, viewport })
      }
    }
    for (const child of node.suites ?? []) visit(child, titles)
  }
  for (const node of listing.suites) visit(node, [])
  if (
    (!expected.length && !allowEmpty) ||
    new Set(expected.map(reportIdentity)).size !== expected.length
  )
    throw new InvalidUiMatrix('Empty or duplicate UI measurement matrix')
  return expected
}

export async function listUiMeasurements(suite: 'layout' | 'a11y', shard?: string) {
  const root = fileURLToPath(new URL('../../', import.meta.url))
  const shardArgs = shard ? auditShardArgs(suite, shard) : []
  const directory = await mkdtemp(join(tmpdir(), 'hourmere-ui-list-'))
  const report = join(directory, 'list.json')
  try {
    // Playwright awaits writing the JSON reporter file. A private path keeps
    // the listing independent of stdout capture and inherited reporter settings.
    const result = spawnSync(
      process.execPath,
      [
        fileURLToPath(import.meta.resolve('@playwright/test/cli')),
        'test',
        '--config',
        'tools/e2e/playwright.audit.config.ts',
        '--list',
        '--reporter=json',
        ...shardArgs,
      ],
      {
        cwd: root,
        env: {
          ...process.env,
          HOURMERE_UI_SUITE: suite,
          PLAYWRIGHT_JSON_OUTPUT_FILE: report,
        },
        stdio: ['ignore', 'ignore', 'pipe'],
        encoding: 'utf8',
        maxBuffer: 8 * 1024 * 1024,
        timeout: 60_000,
      },
    )
    const { status, signal, stderr, error } = result
    const child = { status, signal, stderr }
    if (error)
      throw new UiMatrixEnumerationError(
        `Playwright process error (${(error as NodeJS.ErrnoException).code ?? 'unknown'})`,
        child,
      )
    if (status !== 0) throw new UiMatrixEnumerationError('Playwright listing failed', child)
    let contents: string
    try {
      contents = await readFile(report, 'utf8')
    } catch (error) {
      throw new UiMatrixEnumerationError(
        `Cannot read JSON reporter file (${(error as NodeJS.ErrnoException).code ?? 'unknown'})`,
        child,
      )
    }
    if (!contents.trim()) throw new UiMatrixEnumerationError('JSON reporter file is empty', child)
    try {
      return { listing: JSON.parse(contents) as PlaywrightList, child }
    } catch {
      throw new UiMatrixEnumerationError(
        `Invalid JSON reporter output (${Buffer.byteLength(contents)} bytes)`,
        child,
      )
    }
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}

export async function listExpectedReports(suite: 'layout' | 'a11y', shard?: string) {
  // Custom local shard counts can still select only focused checks via Playwright's
  // native sharding. Every CI layout shard must contain its full viewport matrix.
  const { listing, child } = await listUiMeasurements(suite, shard)
  const previousSuite = process.env.HOURMERE_UI_SUITE
  process.env.HOURMERE_UI_SUITE = suite
  let projectViewports: ProjectViewports
  try {
    const configurationUrl = new URL('./playwright.audit.config.ts', import.meta.url)
    configurationUrl.searchParams.set('suite', suite)
    const configuration = await import(configurationUrl.href)
    projectViewports = new Map(
      configuration.default.projects.map(
        (project: { name: string; use: { viewport: { width: number; height: number } } }) => [
          project.name,
          project.use.viewport,
        ],
      ),
    )
  } finally {
    if (previousSuite === undefined) delete process.env.HOURMERE_UI_SUITE
    else process.env.HOURMERE_UI_SUITE = previousSuite
  }
  let expected: ReportIdentity[]
  try {
    expected = expectedFromPlaywrightList(listing, suite, projectViewports, {
      allowEmpty: Boolean(shard),
    })
  } catch (error) {
    throw new UiMatrixEnumerationError(
      error instanceof InvalidUiMatrix ? error.message : 'Invalid JSON reporter matrix structure',
      child,
    )
  }
  if (!shard) {
    const pageLocales = auditPages.reduce((total, page) => total + auditLocales(page.id).length, 0)
    const viewports = suite === 'layout' ? layoutViewports.length : projectViewports.size
    if (expected.length !== pageLocales * themes.size * viewports)
      throw new UiMatrixEnumerationError(`Incomplete ${suite} measurement matrix`, child)
  }
  return expected
}

export async function loadExpectedReports(suite: BlockingSuite, shard?: string) {
  if (suite === 'cross-engine') return { expected: [], allExpected: [] }
  const expected = shard ? await listExpectedReports(suite, shard) : undefined
  const allExpected = await listExpectedReports(suite)
  if (!expected) return { expected: allExpected, allExpected }
  const allIds = new Set(allExpected.map(reportIdentity))
  if (expected.some((identity) => !allIds.has(reportIdentity(identity))))
    throw new UiMatrixEnumerationError('Selected reports are outside the full measurement matrix')
  return { expected, allExpected }
}
