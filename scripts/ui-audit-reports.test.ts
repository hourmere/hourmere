import { spawnSync } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import {
  type AuditReport,
  assertAuditFindings,
  summarizeFindingTypes,
  writeAuditReport,
} from '../tools/e2e/reports.ts'

const directories: string[] = []
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true })
})
async function temporaryDirectory() {
  const directory = await mkdtemp(join(tmpdir(), 'hourmere-ui-reports-'))
  directories.push(directory)
  return directory
}
function fixture(): AuditReport {
  return {
    version: 1,
    kind: 'layout',
    page: 'booking',
    theme: 'dark',
    locale: 'zh-CN',
    viewport: { width: 320, height: 568 },
    findings: [
      { code: 'element-overflow', element: { tag: 'p', index: 12 }, actual: 400, expected: 320 },
    ],
  }
}
it('writes isolated JSON report files with only the public measurement schema', async () => {
  const directory = await temporaryDirectory()
  const report = fixture()
  Object.assign(report, { url: '#token=REPORT_PRIVACY_CANARY_NONSECRET' })
  Object.assign(report.findings[0] ?? {}, { html: 'REPORT_PRIVACY_CANARY_NONSECRET' })
  await writeAuditReport(report, directory)
  await writeAuditReport(report, directory)
  const files = await readdir(directory)
  expect(files).toHaveLength(2)
  expect(new Set(files).size).toBe(2)
  for (const file of files) {
    expect(file).toMatch(/^layout-booking-dark-zh-CN-320x568-[\da-f-]+\.json$/)
    const content = await readFile(join(directory, file), 'utf8')
    expect(content).not.toContain('REPORT_PRIVACY_CANARY_NONSECRET')
    expect(JSON.parse(content)).toEqual(fixture())
  }
})
it('publishes per-page JSON and human summaries and preserves browser execution failures', async () => {
  const directory = await temporaryDirectory(),
    summary = join(directory, 'job.md')
  await writeAuditReport(fixture(), directory)
  await writeAuditReport(
    {
      ...fixture(),
      kind: 'a11y',
      findings: [
        { code: 'axe-critical', rule: 'button-name', count: 2 },
        { code: 'scan-error', phase: 'navigate' },
      ],
      axe: {
        passes: 2,
        incomplete: 1,
        incompleteRules: ['color-contrast'],
        moderate: 2,
        moderateRules: ['landmark-one-main', 'region'],
        minor: 1,
        minorRules: ['skip-link'],
      },
    },
    directory,
  )
  await writeFile(
    join(directory, 'layout-execution.json'),
    JSON.stringify({
      schemaVersion: 1,
      kind: 'execution',
      suite: 'layout',
      exitCode: 1,
      blocking: false,
    }),
  )
  await writeFile(join(directory, 'invalid.json'), 'REPORT_PRIVACY_CANARY_NONSECRET')
  const result = spawnSync(process.execPath, ['tools/e2e/reports-summary.ts', directory], {
    encoding: 'utf8',
    env: { ...process.env, GITHUB_STEP_SUMMARY: summary, HOURMERE_UI_BLOCKING: '0' },
  })
  expect(result.status, result.stderr).toBe(0)
  expect(result.stdout).not.toContain('REPORT_PRIVACY_CANARY_NONSECRET')
  expect(result.stdout).toContain('| booking | 2 | 1 | 2 | 1 | 1 |')
  expect(result.stdout).toContain('layout — exit / 退出码 1')
  expect(result.stdout).toContain('Unreadable reports / 无法读取的报告：1')
  expect(result.stdout).toContain('passes 2, incomplete 1')
  expect(result.stdout).toContain('Axe incomplete rules / Axe 待人工确认规则：color-contrast')
  expect(result.stdout).toContain('moderate 2, minor 1')
  expect(result.stdout).toContain(
    'Axe moderate rules / Axe 中等问题规则：landmark-one-main, region',
  )
  expect(result.stdout).toContain('Axe minor rules / Axe 轻微问题规则：skip-link')
  expect((await readFile(summary, 'utf8')).trim()).toBe(result.stdout.trim())
  expect((await readFile(join(directory, 'summary.md'), 'utf8')).trim()).toBe(result.stdout.trim())
  expect(JSON.parse(await readFile(join(directory, 'summary.json'), 'utf8'))).toEqual({
    version: 1,
    pages: [{ page: 'booking', scans: 2, overflow: 1, axe: 2, other: 1, scanErrors: 1 }],
    findings: summarizeFindingTypes([
      fixture(),
      {
        ...fixture(),
        kind: 'a11y',
        findings: [
          { code: 'axe-critical', rule: 'button-name', count: 2 },
          { code: 'scan-error', phase: 'navigate' },
        ],
      },
    ]),
    executions: [{ suite: 'layout', exitCode: 1, blocking: false }],
    unreadable: 1,
  })
})

it('publishes both navigation failures and the first recovered failure with safe details', async () => {
  const directory = await temporaryDirectory()
  const firstError = {
    step: 'goto',
    message:
      'page.goto: Timeout 10000ms exceeded.\nCall log:\n  - navigating to "http://127.0.0.1:42/REPORT_PRIVACY_CANARY_NONSECRET", waiting until "networkidle"',
    stack: 'REPORT_PRIVACY_CANARY_NONSECRET',
  }
  const navFailure: AuditReport = {
    ...fixture(),
    findings: [
      {
        code: 'scan-error',
        phase: 'navigate',
        errors: [
          firstError,
          {
            step: 'wait-for-heading',
            message: 'locator.waitFor: Timeout 5000ms exceeded.\nREPORT_PRIVACY_CANARY_NONSECRET',
          },
        ],
      },
    ],
  }
  const recovered: AuditReport = {
    ...fixture(),
    page: 'manage',
    findings: [
      {
        code: 'scan-flaky',
        phase: 'navigate',
        errors: [
          {
            step: 'goto',
            message:
              'page.goto: net::ERR_CONNECTION_RESET at http://hostname/REPORT_PRIVACY_CANARY_NONSECRET',
          },
        ],
      },
    ],
  }
  await writeAuditReport(navFailure, directory)
  await writeAuditReport(recovered, directory)
  expect(() => assertAuditFindings([recovered], true)).not.toThrow()
  expect(() => assertAuditFindings([navFailure, recovered], true)).toThrow(
    'UI audit found 1 findings across 2 pages',
  )
  const files = await readdir(directory)
  for (const file of files) {
    const content = await readFile(join(directory, file), 'utf8')
    expect(content).not.toContain('REPORT_PRIVACY_CANARY_NONSECRET')
    expect(content).not.toContain('http://')
    expect(content).not.toContain('"stack"')
    expect(JSON.parse(content).findings[0].errors).toHaveLength(file.includes('booking') ? 2 : 1)
  }
  const result = spawnSync(process.execPath, ['tools/e2e/reports-summary.ts', directory], {
    encoding: 'utf8',
    env: { ...process.env, GITHUB_STEP_SUMMARY: '', HOURMERE_UI_BLOCKING: '0' },
  })
  expect(result.status, result.stderr).toBe(0)
  expect(result.stdout).toContain(
    '| booking | 320x568 | zh-CN | dark | scan-error | 1 | goto | page.goto: Timeout 10000ms exceeded. Waiting for networkidle. |',
  )
  expect(result.stdout).toContain(
    '| booking | 320x568 | zh-CN | dark | scan-error | 2 | wait-for-heading | locator.waitFor: Timeout 5000ms exceeded. |',
  )
  expect(result.stdout).toContain(
    '| manage | 320x568 | zh-CN | dark | scan-flaky | 1 | goto | page.goto: net::ERR_CONNECTION_RESET |',
  )
  const summary = await readFile(join(directory, 'summary.json'), 'utf8')
  expect(summary).not.toContain('REPORT_PRIVACY_CANARY_NONSECRET')
  const { navigationErrors } = JSON.parse(summary)
  expect(navigationErrors.filter(({ page }: { page: string }) => page === 'booking')).toEqual([
    expect.objectContaining({ code: 'scan-error', attempt: 1, step: 'goto' }),
    expect.objectContaining({ code: 'scan-error', attempt: 2, step: 'wait-for-heading' }),
  ])
  expect(navigationErrors.filter(({ page }: { page: string }) => page === 'manage')).toEqual([
    expect.objectContaining({ code: 'scan-flaky', attempt: 1, step: 'goto' }),
  ])
})
