import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export type AuditTheme = 'light' | 'dark'
export type AuditLocale = 'en-US' | 'zh-CN' | 'en-GB'
export type FindingCode =
  | 'document-overflow'
  | 'element-overflow'
  | 'oversized-fixed'
  | 'small-input-font'
  | 'small-target'
  | 'obscured-focus'
  | 'outside-viewport-focus'
  | 'keyboard-limit'
  | 'axe-serious'
  | 'axe-critical'
  | 'expired-exemption'
  | 'invalid-exemption'
  | 'scan-error'
  | 'scan-flaky'
export interface AuditErrorDetail {
  step: string
  message: string
}
export interface AuditFinding {
  code: FindingCode
  element?: { tag: string; index: number; selector?: string }
  actual?: number
  expected?: number
  rule?: string
  count?: number
  phase?: 'navigate' | 'layout' | 'keyboard' | 'axe' | 'exemptions'
  errors?: readonly AuditErrorDetail[]
}
export interface AuditReport {
  version: 1
  kind: 'layout' | 'a11y'
  page: string
  theme: AuditTheme
  locale: AuditLocale
  viewport: { width: number; height: number }
  findings: AuditFinding[]
  exempted?: number
  axe?: {
    passes: number
    incomplete: number
    incompleteRules?: string[]
    moderate?: number
    moderateRules?: string[]
    minor?: number
    minorRules?: string[]
  }
}

const codes = new Set<FindingCode>([
  'document-overflow',
  'element-overflow',
  'oversized-fixed',
  'small-input-font',
  'small-target',
  'obscured-focus',
  'outside-viewport-focus',
  'keyboard-limit',
  'axe-serious',
  'axe-critical',
  'expired-exemption',
  'invalid-exemption',
  'scan-error',
  'scan-flaky',
])
const phases = new Set(['navigate', 'layout', 'keyboard', 'axe', 'exemptions'])
const finite = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0

const navigationSteps: ReadonlySet<string> = new Set([
  'cleanup',
  'expand-settings',
  'goto',
  'open-account-menu',
  'open-booking-detail',
  'open-booking-form',
  'open-integrations',
  'open-manage',
  'open-oauth-consent',
  'open-page',
  'open-time-zone',
  'prepare-route',
  'scroll-to-top',
  'seed-fixture',
  'set-clock',
  'set-locale',
  'settle-layout',
  'sign-in',
  'submit-booking',
  'verify-content',
  'verify-route',
  'verify-time-zone',
  'wait-for-branding',
  'wait-for-calendar',
  'wait-for-heading',
  'wait-for-loading',
])
const browserOperation =
  /^(?:page|locator|browserContext|apiRequestContext|clock|route)\.(?:goto|evaluate|waitFor|waitForFunction|waitForRequest|waitForResponse|waitForLoadState|waitForURL|click|press|fill|selectOption|count|scrollIntoViewIfNeeded|addInitScript|setFixedTime|addCookies|clearCookies|route|unroute|unrouteAll|fetch|fulfill|get|post): /i
const navigationReasons = [
  /^(?:Timeout|Test timeout of) \d{1,8}ms exceeded\.?/i,
  /^net::ERR_[A-Z0-9_]{1,48}\b/,
  /^Target page, context or browser has been closed\b/,
  /^Execution context was destroyed, most likely because of a navigation\b/,
  /^Error: strict mode violation\b/,
  /^(?:Error: )?Audit (?:layout did not settle|fonts did not load)\b/,
  /^Synthetic audit state opened an unexpected route\b/,
  /^(?:Error: )?Event settings disclosures are missing\b/,
  /^Missing synthetic rule for preview\b/,
  /^Could not read the synthetic audit member\b/,
  /^Synthetic audit member was outside the fixture team\b/,
  /^OAuth audit requires the UI audit fixture\b/,
  /^(?:Could not prepare synthetic connector|Unexpected synthetic connector continuation)\b/,
  /^(?:connect |read )?(?:ECONNREFUSED|ECONNRESET|ETIMEDOUT|EPIPE)\b/,
  /^(?:TypeError: )?fetch failed\b/,
]

// The first line can contain URLs or DOM data too. Copy only recognized exception
// fragments and a known load-state name from the call log. Never publish the raw log.
export function safeAuditErrorMessage(message: string): string {
  const line = message.trimStart().split('\n', 1)[0] ?? ''
  const operation = line.match(browserOperation)?.[0] ?? ''
  const reason = line.slice(operation.length)
  const waitState = message.match(
    /(?:waiting until "(load|domcontentloaded|networkidle|commit)"|Waiting for (load|domcontentloaded|networkidle|commit)\.)/,
  )
  for (const pattern of navigationReasons) {
    const match = reason.match(pattern)
    if (match)
      return `${operation}${match[0]}${waitState ? ` Waiting for ${waitState[1] ?? waitState[2]}.` : ''}`
  }
  if (/^Navigation to .+ is interrupted by another navigation to /.test(reason))
    return `${operation}Navigation interrupted by another navigation.`
  if (reason === 'Navigation interrupted by another navigation.') return `${operation}${reason}`
  return `${operation}Navigation error details omitted`
}

// Rebuild field by field. Selectors accept only tag/class/test-id tokens and
// navigation diagnostics retain only safe step and exception fragments.
export function safeAuditReport(report: AuditReport): AuditReport {
  if (
    report.version !== 1 ||
    !['layout', 'a11y'].includes(report.kind) ||
    !/^[a-z][a-z-]{0,40}$/.test(report.page) ||
    !['light', 'dark'].includes(report.theme) ||
    !['en-US', 'zh-CN', 'en-GB'].includes(report.locale) ||
    !finite(report.viewport.width) ||
    !finite(report.viewport.height)
  )
    throw new Error('Invalid UI audit report metadata')
  return {
    version: 1,
    kind: report.kind,
    page: report.page,
    theme: report.theme,
    locale: report.locale,
    viewport: { width: report.viewport.width, height: report.viewport.height },
    findings: report.findings.map((finding) => {
      const safe: AuditFinding = { code: codes.has(finding.code) ? finding.code : 'scan-error' }
      if (
        finding.element &&
        /^[a-z][a-z0-9]{0,20}$/.test(finding.element.tag) &&
        finite(finding.element.index)
      ) {
        safe.element = { tag: finding.element.tag, index: finding.element.index }
        const selector = finding.element.selector
        if (
          selector &&
          !/(?:token|secret|canary)/i.test(selector) &&
          /^[a-z][a-z0-9]{0,20}(?:\.[a-zA-Z_][a-zA-Z0-9_-]{0,63}){0,8}(?:\[data-testid="[a-zA-Z_][a-zA-Z0-9_-]{0,63}"\])?$/.test(
            selector,
          ) &&
          selector.split(/[.[]/, 1)[0] === finding.element.tag
        )
          safe.element.selector = selector
      }
      if (finite(finding.actual)) safe.actual = Math.round(finding.actual * 100) / 100
      if (finite(finding.expected)) safe.expected = Math.round(finding.expected * 100) / 100
      if (finite(finding.count)) safe.count = finding.count
      // Axe rule ids are scanner constants, never node targets or page content.
      if (finding.rule && /^[a-z][a-z0-9-]{0,79}$/.test(finding.rule)) safe.rule = finding.rule
      if (finding.phase && phases.has(finding.phase)) safe.phase = finding.phase
      if (
        report.kind === 'layout' &&
        safe.phase === 'navigate' &&
        (safe.code === 'scan-error' || safe.code === 'scan-flaky') &&
        Array.isArray(finding.errors)
      ) {
        safe.errors = finding.errors
          .slice(0, safe.code === 'scan-flaky' ? 1 : 2)
          .flatMap((error) =>
            typeof error?.message === 'string'
              ? [
                  {
                    step:
                      navigationSteps.has(error.step) || error.step === `open-${report.page}`
                        ? error.step
                        : 'open-page',
                    message: safeAuditErrorMessage(error.message),
                  },
                ]
              : [],
          )
      }
      if (safe.code === 'scan-flaky' && !safe.errors?.length) safe.code = 'scan-error'
      return safe
    }),
    ...(finite(report.exempted) ? { exempted: report.exempted } : {}),
    ...(report.axe && finite(report.axe.passes) && finite(report.axe.incomplete)
      ? {
          axe: {
            passes: report.axe.passes,
            incomplete: report.axe.incomplete,
            ...(Array.isArray(report.axe.incompleteRules)
              ? {
                  incompleteRules: [
                    ...new Set(
                      report.axe.incompleteRules.filter(
                        (rule) => typeof rule === 'string' && /^[a-z][a-z0-9-]{0,79}$/.test(rule),
                      ),
                    ),
                  ].sort(),
                }
              : {}),
            ...(finite(report.axe.moderate) ? { moderate: report.axe.moderate } : {}),
            ...(Array.isArray(report.axe.moderateRules)
              ? {
                  moderateRules: [
                    ...new Set(
                      report.axe.moderateRules.filter(
                        (rule) => typeof rule === 'string' && /^[a-z][a-z0-9-]{0,79}$/.test(rule),
                      ),
                    ),
                  ].sort(),
                }
              : {}),
            ...(finite(report.axe.minor) ? { minor: report.axe.minor } : {}),
            ...(Array.isArray(report.axe.minorRules)
              ? {
                  minorRules: [
                    ...new Set(
                      report.axe.minorRules.filter(
                        (rule) => typeof rule === 'string' && /^[a-z][a-z0-9-]{0,79}$/.test(rule),
                      ),
                    ),
                  ].sort(),
                }
              : {}),
          },
        }
      : {}),
  }
}

export async function writeAuditReport(report: AuditReport, directory?: string) {
  const safe = safeAuditReport(report)
  const destination = directory ?? process.env.HOURMERE_UI_REPORT_DIR ?? 'temp/ui-audit-reports'
  await mkdir(destination, { recursive: true })
  const name = `${safe.kind}-${safe.page}-${safe.theme}-${safe.locale}-${safe.viewport.width}x${safe.viewport.height}-${randomUUID()}.json`
  await writeFile(join(destination, name), `${JSON.stringify(safe, null, 2)}\n`)
}

export function auditIsBlocking(environment: NodeJS.ProcessEnv = process.env) {
  return environment.HOURMERE_UI_BLOCKING === '1'
}

export function assertAuditFindings(reports: AuditReport[], blocking = auditIsBlocking()) {
  const count = reports.reduce(
    (total, report) => total + report.findings.filter(({ code }) => code !== 'scan-flaky').length,
    0,
  )
  // A plain Error intentionally contains only counts, never Playwright's DOM diagnostics.
  if (blocking && count)
    throw new Error(`UI audit found ${count} findings across ${reports.length} pages`)
}

export function summarizeAuditReports(reports: AuditReport[]) {
  const rows = new Map<
    string,
    { scans: number; overflow: number; axe: number; other: number; scanErrors: number }
  >()
  for (const input of reports) {
    const report = safeAuditReport(input)
    const row = rows.get(report.page) ?? { scans: 0, overflow: 0, axe: 0, other: 0, scanErrors: 0 }
    row.scans++
    for (const finding of report.findings) {
      if (finding.code === 'scan-flaky') continue
      const count = finding.count ?? 1
      if (finding.code === 'scan-error') row.scanErrors += count
      if (finding.code === 'document-overflow' || finding.code === 'element-overflow')
        row.overflow += count
      else if (finding.code === 'axe-serious' || finding.code === 'axe-critical') row.axe += count
      else row.other += count
    }
    rows.set(report.page, row)
  }
  return [...rows]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([page, counts]) => ({ page, ...counts }))
}

export function summarizeNavigationErrors(reports: AuditReport[]) {
  return reports.flatMap((input) => {
    const { page, viewport, locale, theme, findings } = safeAuditReport(input)
    return findings.flatMap(({ code, errors }) =>
      (errors ?? []).map(({ step, message }, index) => ({
        page,
        viewport,
        locale,
        theme,
        code,
        attempt: index + 1,
        step,
        message,
      })),
    )
  })
}

export function auditSummary(reports: AuditReport[]): string {
  const rows = summarizeAuditReports(reports)
  const findingTypes = summarizeFindingTypes(reports)
  const navigationErrors = summarizeNavigationErrors(reports)
  const axe = reports.reduce(
    (total, report) => {
      const safe = safeAuditReport(report)
      return {
        passes: total.passes + (safe.axe?.passes ?? 0),
        incomplete: total.incomplete + (safe.axe?.incomplete ?? 0),
        incompleteRules: new Set([...total.incompleteRules, ...(safe.axe?.incompleteRules ?? [])]),
        moderate: total.moderate + (safe.axe?.moderate ?? 0),
        moderateRules: new Set([...total.moderateRules, ...(safe.axe?.moderateRules ?? [])]),
        minor: total.minor + (safe.axe?.minor ?? 0),
        minorRules: new Set([...total.minorRules, ...(safe.axe?.minorRules ?? [])]),
      }
    },
    {
      passes: 0,
      incomplete: 0,
      incompleteRules: new Set<string>(),
      moderate: 0,
      moderateRules: new Set<string>(),
      minor: 0,
      minorRules: new Set<string>(),
    },
  )
  return [
    '## UI measurement report / 界面测量报告',
    '',
    `Mode / 模式：${auditIsBlocking() ? 'blocking / 阻断' : 'report-only / 仅报告'}`,
    '',
    '| Page / 页面 | Scans / 扫描 | Overflow / 溢出 | Axe serious + critical / 严重问题 | Other / 其他 | Scan errors / 扫描错误 |',
    '| --- | ---: | ---: | ---: | ---: | ---: |',
    ...rows.map(
      (row) =>
        `| ${row.page} | ${row.scans} | ${row.overflow} | ${row.axe} | ${row.other} | ${row.scanErrors} |`,
    ),
    '',
    `Reports / 报告：${reports.length}`,
    '',
    '| Finding / 问题类型 | Count / 数量 | Known issue / 已知问题 |',
    '| --- | ---: | --- |',
    ...findingTypes.map(
      ({ code, count, issues }) => `| ${code} | ${count} | ${issues.join(', ') || '—'} |`,
    ),
    ...(navigationErrors.length
      ? [
          '',
          '### Layout navigation diagnostics / 布局导航诊断',
          '',
          '| Page / 页面 | Viewport / 视口 | Locale / 语言 | Theme / 主题 | Outcome / 结果 | Attempt / 尝试 | Step / 步骤 | Error / 错误 |',
          '| --- | --- | --- | --- | --- | ---: | --- | --- |',
          ...navigationErrors.map(
            ({ page, viewport, locale, theme, code, attempt, step, message }) =>
              `| ${page} | ${viewport.width}x${viewport.height} | ${locale} | ${theme} | ${code} | ${attempt} | ${step} | ${message} |`,
          ),
        ]
      : []),
    '',
    `Axe rule results / Axe 规则结果：passes ${axe.passes}, incomplete ${axe.incomplete}, moderate ${axe.moderate}, minor ${axe.minor}`,
    `Axe incomplete rules / Axe 待人工确认规则：${[...axe.incompleteRules].sort().join(', ') || '—'}`,
    `Axe moderate rules / Axe 中等问题规则：${[...axe.moderateRules].sort().join(', ') || '—'}`,
    `Axe minor rules / Axe 轻微问题规则：${[...axe.minorRules].sort().join(', ') || '—'}`,
    '',
    'Counts are findings across all scanned states, not unique defects. / 数量为所有扫描状态的问题总数，并非独立缺陷数。',
    'JSON contains page identifiers, static selector hints, audit codes, measurements and sanitized navigation diagnostics. / JSON 含页面标识、静态选择器提示、检查代码、测量值和脱敏导航诊断。',
    '',
  ].join('\n')
}

export function summarizeFindingTypes(reports: AuditReport[]) {
  const counts = new Map([...codes].map((code) => [code, 0]))
  for (const report of reports)
    for (const finding of safeAuditReport(report).findings)
      counts.set(finding.code, (counts.get(finding.code) ?? 0) + (finding.count ?? 1))
  const issues: Partial<Record<FindingCode, string[]>> = {
    'document-overflow': ['UI-01', 'UI-02', 'UI-03', 'UI-08'],
    'element-overflow': ['UI-01', 'UI-02', 'UI-03', 'UI-08'],
    'oversized-fixed': ['UI-05', 'UI-06'],
    'small-input-font': ['B6'],
    'small-target': ['UI-38'],
  }
  // Issue links identify related defects, not a claim that every occurrence is
  // that defect. Page and selector hints determine the precise attribution.
  return [...counts].map(([code, count]) => ({ code, count, issues: issues[code] ?? [] }))
}
