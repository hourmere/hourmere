import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, matchesGlob } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { PlaywrightTestConfig } from '@playwright/test'
import { describe, expect, it, vi } from 'vitest'
import { parse } from 'yaml'
import { auditShardArgs, layoutShardCount } from '../tools/e2e/layout-shards.ts'
import functionalConfig from '../tools/e2e/playwright.config.ts'

interface Step {
  id?: string
  name?: string
  run?: string
  if?: string
  'continue-on-error'?: boolean
  uses?: string
  with?: Record<string, string>
  env?: Record<string, string>
}
interface Job {
  name?: string
  'timeout-minutes'?: number
  needs?: string
  if?: string
  'continue-on-error'?: boolean
  env?: Record<string, string>
  outputs?: Record<string, string>
  services?: { postgres: { options: string } }
  strategy?: { 'fail-fast'?: boolean; 'max-parallel'?: number; matrix?: { shard?: number[] } }
  steps: Step[]
}
interface Workflow {
  on: Record<string, unknown>
  permissions: Record<string, string>
  concurrency: { group: string; 'cancel-in-progress': boolean }
  jobs: Record<string, Job>
}
const root = fileURLToPath(new URL('../', import.meta.url))
const workflow = parse(
  readFileSync(
    process.env.HOURMERE_UI_CI_WORKFLOW ?? join(root, '.github/workflows/ui-checks.yml'),
    'utf8',
  ),
) as Workflow
const requiredSource = readFileSync(
  process.env.HOURMERE_UI_REQUIRED_WORKFLOW ?? join(root, '.github/workflows/ci.yml'),
  'utf8',
)
const requiredWorkflow = parse(requiredSource) as Workflow
const releaseSource = readFileSync(
  process.env.HOURMERE_UI_RELEASE_WORKFLOW ?? join(root, '.github/workflows/release.yml'),
  'utf8',
)
const measurementSpecName = /^(layout|a11y|visual|cross-engine|pseudo-layout(?:-.+)?)\.spec\.ts$/

// Inspect selectors against real files without loading every browser fixture in a child
// process. Configuration is the boundary under test; browser execution belongs to e2e.
function selectedSpecs(
  config: PlaywrightTestConfig,
  project: NonNullable<PlaywrightTestConfig['projects']>[number],
) {
  const matches = (file: string, patterns: string | RegExp | (string | RegExp)[]) =>
    [patterns]
      .flat()
      .some((pattern) =>
        pattern instanceof RegExp
          ? pattern.test(file)
          : matchesGlob(file, pattern.startsWith('**/') ? pattern : `**/${pattern}`),
      )
  const directory = join(root, 'tools/e2e', project.testDir ?? config.testDir ?? 'specs')
  return readdirSync(directory, { recursive: true, encoding: 'utf8' })
    .map((file) => join(directory, file))
    .filter((file) =>
      matches(file, project.testMatch ?? config.testMatch ?? '**/*.@(spec|test).?(c|m)[jt]s?(x)'),
    )
    .filter((file) => !matches(file, project.testIgnore ?? config.testIgnore ?? []))
    .map((file) => basename(file))
    .sort()
}

// Include indented declarations inside describe blocks. Modified declarations (skip,
// only, fixme) deliberately do not satisfy the required smoke-path names.
function testNames(source: string) {
  return [...source.matchAll(/^\s*test\(\s*(['"`])((?:\\.|(?!\1)[^\\])*)\1/gm)].map(
    (match) => match[2],
  )
}

function declaredTests(file: string) {
  return testNames(readFileSync(join(root, 'tools/e2e/specs', file), 'utf8'))
}

describe('UI measurement CI contract', () => {
  it('keeps measurement specs out of every functional project', () => {
    const measurementSpecs = [
      '**/{layout,a11y,visual,cross-engine,pseudo-layout}.spec.ts',
      '**/pseudo-layout-*.spec.ts',
    ]
    expect(functionalConfig.testIgnore).toEqual(measurementSpecs)
    const projects = functionalConfig.projects ?? []
    // The two application projects plus the documentation-site layout projects from PR #58.
    expect(projects.map((project) => project.name)).toEqual([
      'desktop',
      'mobile',
      'site-desktop',
      'site-mobile',
    ])
    // A project-level testIgnore replaces the top-level list, so each project repeats it.
    for (const project of projects) {
      const ignore =
        project.testIgnore === undefined ? functionalConfig.testIgnore : project.testIgnore
      expect([ignore].flat(), project.name).toEqual(expect.arrayContaining(measurementSpecs))
    }
    const names = (predicate: (project: (typeof projects)[number]) => boolean) =>
      projects.filter(predicate).map((project) => project.name)
    expect(names((project) => project.testMatch === 'site-layout.spec.ts')).toEqual([
      'site-desktop',
      'site-mobile',
    ])
    expect(
      names((project) => [project.testIgnore].flat().includes('**/site-layout.spec.ts')),
    ).toEqual(['desktop', 'mobile'])
  })

  it('lists measurement specs in no functional project and the site spec only in its own', () => {
    const projects = functionalConfig.projects ?? []
    for (const project of projects) {
      const files = selectedSpecs(functionalConfig, project)
      expect(files.length, project.name).toBeGreaterThan(0)
      expect(
        files.filter((file) => measurementSpecName.test(file)),
        project.name,
      ).toEqual([])
      if (project.name?.startsWith('site-')) expect(files).toEqual(['site-layout.spec.ts'])
      else expect(files).not.toContain('site-layout.spec.ts')
    }
  })

  it('accepts PR label events and updates, main pushes and manual dispatches', () => {
    expect(Object.keys(workflow.on).sort()).toEqual(['pull_request', 'push', 'workflow_dispatch'])
    expect(workflow.on.push).toEqual({ branches: ['main'] })
    expect(workflow.on.pull_request).toEqual({
      types: ['opened', 'synchronize', 'reopened', 'labeled'],
      paths: uiPullRequestPaths,
    })
    expect(workflow.on.workflow_dispatch).toEqual({
      inputs: {
        visual_baselines: {
          description:
            'Generate masked Linux visual baselines for review / 生成供审核的脱敏 Linux 视觉基线',
          type: 'boolean',
          default: false,
        },
      },
    })
    expect(workflow.permissions).toEqual({ contents: 'read' })
    expect(workflow.concurrency).toEqual({
      // biome-ignore lint/suspicious/noTemplateCurlyInString: GitHub Actions expression is literal.
      group: 'ui-checks-${{ github.ref }}',
      'cancel-in-progress': true,
    })
    const layout = workflow.jobs['e2e-layout']
    expect(layout?.['timeout-minutes']).toBe(20)
    expect(layout?.strategy).toEqual({
      'fail-fast': false,
      'max-parallel': 4,
      matrix: { shard: Array.from({ length: layoutShardCount }, (_, index) => index + 1) },
    })
  })

  it('assigns each focused layout check to exactly one CI shard', () => {
    const source = readFileSync(join(root, 'tools/e2e/specs/layout.spec.ts'), 'utf8')
    expect([...source.matchAll(/\btag:/g)]).toHaveLength(testNames(source).length)
    const focusedTags = new Set(
      [...source.matchAll(/tag: '(@layout-[\w-]+)'/g)].map((match) => match[1] ?? ''),
    )
    const filters = Array.from({ length: layoutShardCount }, (_, index) => {
      const [filter = ''] = auditShardArgs('layout', `${index + 1}/${layoutShardCount}`)
      expect(filter).toMatch(/^--grep=/)
      return new RegExp(filter.slice('--grep='.length))
    })
    expect(focusedTags.size).toBeGreaterThan(0)
    for (const tag of focusedTags)
      expect(
        filters.filter((filter) => filter.test(tag)),
        tag,
      ).toHaveLength(1)
  })

  it('skips every job on unlabeled PRs while allowing labeled PRs and main pushes', () => {
    const gate =
      "github.event_name != 'pull_request' || contains(github.event.pull_request.labels.*.name, 'ui-checks')"
    expect(
      Object.fromEntries(Object.entries(workflow.jobs).map(([id, job]) => [id, job.if])),
    ).toEqual({
      'e2e-pseudo-layout': gate,
      'e2e-layout': gate,
      'e2e-a11y-shard': gate,
      'e2e-a11y': `always() && (${gate})`,
      'e2e-cross-engine-shard': gate,
      'e2e-cross-engine': `always() && (${gate})`,
      'visual-baseline-status': gate,
      'e2e-visual': `(${gate}) && needs.visual-baseline-status.outputs.present == 'true'`,
      'visual-baselines': "github.event_name == 'workflow_dispatch' && inputs.visual_baselines",
    })
  })

  it('runs the pseudo-localisation fixture only in the optional workflow', async () => {
    const job = workflow.jobs['e2e-pseudo-layout']
    expect(job?.['timeout-minutes']).toBe(15)
    expect(job?.strategy).toEqual({
      'fail-fast': false,
      'max-parallel': 1,
      matrix: { shard: [1, 2, 3, 4] },
    })
    expect(job?.steps.find((step) => step.env?.HOURMERE_E2E_PSEUDO === '1')?.run).toContain(
      '--mode e2e-pseudo',
    )
    const browser = job?.steps.find((step) => step.name === 'Run pseudo-layout measurement')
    expect(browser?.env?.HOURMERE_E2E_WEB_DIST).toMatch(/\/temp\/pseudo-layout-web$/)
    vi.stubEnv('HOURMERE_UI_SUITE', 'pseudo-layout')
    vi.resetModules()
    try {
      const { default: config } = await import('../tools/e2e/playwright.audit.config.ts')
      expect(config.projects?.map((project) => project.name)).toEqual(['pseudo-layout'])
      expect(config.projects?.map((project) => selectedSpecs(config, project))).toEqual([
        [
          'pseudo-layout-bookings.spec.ts',
          'pseudo-layout-copy.spec.ts',
          'pseudo-layout-detail.spec.ts',
          'pseudo-layout-sidebar.spec.ts',
          'pseudo-layout.spec.ts',
        ],
      ])
    } finally {
      vi.unstubAllEnvs()
      vi.resetModules()
    }
  })

  it('caps axe time at 20 minutes and makes e2e-a11y depend on every shard', () => {
    const shard = workflow.jobs['e2e-a11y-shard']
    expect(shard?.['timeout-minutes']).toBe(20)
    expect(shard?.strategy).toEqual({
      'fail-fast': false,
      'max-parallel': 2,
      matrix: { shard: [1, 2, 3, 4] },
    })
    const aggregate = workflow.jobs['e2e-a11y']
    expect(aggregate?.needs).toBe('e2e-a11y-shard')
    // biome-ignore lint/suspicious/noTemplateCurlyInString: GitHub Actions expression is literal.
    expect(aggregate?.env?.SHARD_RESULT).toBe('${{ needs.e2e-a11y-shard.result }}')
    expect(aggregate?.steps[0]?.run).toBe('test "$SHARD_RESULT" = success')
  })

  it('runs cross-engine shards independently within the existing time limit', () => {
    const job = workflow.jobs['e2e-cross-engine-shard']
    expect(job?.['timeout-minutes']).toBe(25)
    expect(job?.strategy).toEqual({
      'fail-fast': false,
      'max-parallel': 1,
      matrix: { shard: [1, 2, 3, 4] },
    })
    // biome-ignore lint/suspicious/noTemplateCurlyInString: GitHub Actions expression is literal.
    const artifact = 'ui-cross-engine-${{ matrix.shard }}'
    expect(
      job?.steps.find((step) => step.uses?.startsWith('actions/upload-artifact@'))?.with?.name,
    ).toBe(artifact)
    const aggregate = workflow.jobs['e2e-cross-engine']
    expect(aggregate?.needs).toBe('e2e-cross-engine-shard')
    // biome-ignore lint/suspicious/noTemplateCurlyInString: GitHub Actions expression is literal.
    expect(aggregate?.env?.SHARD_RESULT).toBe('${{ needs.e2e-cross-engine-shard.result }}')
    expect(aggregate?.steps[0]?.run).toBe('test "$SHARD_RESULT" = success')
  })

  it('isolates UI jobs from reusable CI and releases', () => {
    expect(Object.keys(requiredWorkflow.jobs).sort()).toEqual([
      'check',
      'check-static',
      'check-tests',
      'cli-compatibility',
      'docker',
      'e2e',
      'e2e-shard',
      'n8n-compatibility',
      'zapier-compatibility',
    ])
    expect(requiredSource).not.toContain('ui-checks.yml')
    expect(releaseSource).not.toContain('ui-checks.yml')
    expect(releaseSource).toContain('uses: ./.github/workflows/ci.yml')
    for (const id of Object.keys(workflow.jobs)) {
      expect(requiredWorkflow.jobs[id]).toBeUndefined()
      expect((parse(releaseSource) as Workflow).jobs[id]).toBeUndefined()
    }
  })

  it('builds committed sources in CI without substituting a legal publication date', () => {
    expect(requiredWorkflow.jobs['check-static']?.steps).toContainEqual({ run: 'npm run build' })
    expect(requiredSource).not.toContain('apps/site/src/data/legal.ts')
    expect(requiredSource).not.toContain('SET_ON_PUBLICATION_DAY')
  })

  // Canonical required job definitions after merging main. Changes need owner review.
  it.each([
    // The stable required job only aggregates check-static and check-tests and fails unless
    // both succeeded (a failed, cancelled or skipped part fails it).
    ['check', 'd18968eb8cf24725d3c282e48bf92a300db6dd99208ef74bd8bcdde56f063b1e'],
    // Lint, types, generated types, the build, the CLI tarball and MCP metadata.
    ['check-static', '265e5b65813f903f1e7a6c55cf0ee7d24d59ea26d4d0b042dd86cd7467ee24d5'],
    // The suite in seven shards. Also runs the isolated Caddy upgrade integration; PostgreSQL
    // limits stay unchanged. The deployment-test shell comes from the Actions cache when present.
    ['check-tests', '8b59583e0e92eb77d66a08cffe92d8fa0707033f2f7a390f4a63017876c68de8'],
    ['cli-compatibility', 'e6baff5e1cbf2e5b3339c961747ed5be373cc5d0b7874200d54b903f13a3e194'],
    // Shards preserve the fixture and privacy gates; the stable required job aggregates them.
    ['e2e', 'cb4f31c9aa29924d293ef531c8014df4987124efc79c905b186ca73c72298709'],
    // 20-minute limit: shard 3 needs just over 12 minutes on hosted runners (owner-approved
    // reduction of GitHub reruns, 2026-12-15).
    ['e2e-shard', 'f2b59ebe35156ef0846717b82c898ab69eec756912ab9c7f4ee7be8fff520c81'],
    // The running Compose app must report routing and both SSO protocols on with empty settings.
    ['docker', '5f2df25ad791f209cbc8cb2ac06e52911fcaa1c82ca6df6c7d425f69c54fee52'],
  ])('preserves required job %s and its behavior', (id, digest) => {
    expect(requiredWorkflow.jobs[id ?? '']).toBeDefined()
    expect(
      createHash('sha256')
        .update(JSON.stringify(requiredWorkflow.jobs[id ?? '']))
        .digest('hex'),
    ).toBe(digest)
  })

  it.each(Object.keys(workflow.jobs))('keeps %s on default PostgreSQL connection limits', (id) => {
    expect(workflow.jobs[id]?.services?.postgres.options ?? '').not.toContain('max_connections')
  })

  it.each([
    ['e2e-layout', 'layout', layoutShardCount],
    ['e2e-pseudo-layout', 'pseudo-layout', 4],
    ['e2e-a11y-shard', 'a11y', 4],
    ['e2e-cross-engine-shard', 'cross-engine', 4],
  ] as const)(
    'makes %s fail on the terminal gate while preserving reports on failure',
    (id, suite, shardCount) => {
      const job = workflow.jobs[id]
      expect(job?.['continue-on-error']).toBeUndefined()
      const summary = job?.steps.find((step) => step.name === 'Summarize measurements')
      const shard = ` --shard=\${{ matrix.shard }}/${shardCount}`
      expect(summary?.run).toBe(`node tools/e2e/reports-summary.ts --suite=${suite}${shard}`)
      expect(summary?.if).toBe('always()')
      const browser = job?.steps.find((step) => step.run?.includes('node tools/e2e/run-audit.ts'))
      expect(browser?.run).toBe(`node tools/e2e/run-audit.ts ${suite}${shard}`)
      if (suite === 'cross-engine') expect(browser?.env?.HOURMERE_UI_BLOCKING).toBe('1')
      else {
        // The browser exit fails immediately. The summary checks scan completeness and
        // applies checked-in layout/axe exceptions after all scans have finished.
        expect(browser?.env?.HOURMERE_UI_BLOCKING).toBeUndefined()
        expect(job?.env?.HOURMERE_UI_BLOCKING).toBeUndefined()
        expect(browser?.env?.HOURMERE_UI_FAIL_ON_EXIT).toBe('1')
      }
    },
  )

  it.each(['visual-baseline-status', 'e2e-visual', 'visual-baselines'])(
    'keeps %s advisory until reviewed visual baselines exist',
    (id) => {
      expect(workflow.jobs[id]?.['continue-on-error']).toBe(true)
      expect(
        workflow.jobs[id]?.steps.find((step) => step.name === 'Summarize measurements')?.run ?? '',
      ).not.toContain('--suite=')
    },
  )

  it.each(['e2e-layout', 'e2e-a11y-shard', 'e2e-cross-engine-shard', 'e2e-visual'])(
    'publishes only sanitized reports after %s even on failures',
    (id) => {
      const steps = workflow.jobs[id]?.steps ?? []
      expect(steps.find((step) => step.name === 'Summarize measurements')?.if).toBe('always()')
      const upload = steps.find((step) => step.uses?.startsWith('actions/upload-artifact@'))
      expect(upload?.if).toBe('always()')
      if (id !== 'e2e-visual') expect(upload?.['continue-on-error']).toBe(true)
      expect(upload?.with?.path).toBe('temp/ui-audit-reports/')
      expect(steps.some((step) => step.run?.includes('node tools/e2e/run-audit.ts'))).toBe(true)
    },
  )

  it('publishes sanitized pseudo-localisation reports from their own directory', () => {
    const job = workflow.jobs['e2e-pseudo-layout']
    expect(job?.env?.HOURMERE_UI_REPORT_DIR).toBe('temp/ui-pseudo-layout-reports')
    const upload = job?.steps.find((step) => step.uses?.startsWith('actions/upload-artifact@'))
    expect(upload?.if).toBe('always()')
    expect(upload?.with?.path).toBe(`${job?.env?.HOURMERE_UI_REPORT_DIR}/`)
    // biome-ignore lint/suspicious/noTemplateCurlyInString: GitHub Actions expression is literal.
    expect(upload?.with?.name).toBe('ui-pseudo-layout-${{ matrix.shard }}')
  })

  it('uses the baseline status for comparison and uploads masked baselines for review', () => {
    expect(workflow.jobs['e2e-visual']?.needs).toBe('visual-baseline-status')
    const generation = workflow.jobs['visual-baselines']
    expect(generation?.steps.some((step) => step.run?.includes('--update-snapshots'))).toBe(true)
    expect(generation?.steps.some((step) => step.run === 'npm run test:e2e:privacy')).toBe(true)
    expect(
      generation?.steps.find((step) => step.uses?.startsWith('actions/upload-artifact@'))?.with
        ?.path,
    ).toBe('tools/e2e/snapshots/**/*.png')
  })

  it('keys browser downloads by Playwright version and installs them only on cache misses', () => {
    const steps = workflow.jobs['e2e-cross-engine-shard']?.steps ?? []
    const version = steps.find((step) => step.id === 'playwright-version')
    expect(version?.run).toContain("require('@playwright/test/package.json').version")
    expect(version?.run).toContain('$GITHUB_OUTPUT')
    const cache = steps.find((step) => step.uses?.startsWith('actions/cache@'))
    expect(cache?.id).toBe('playwright-cache')
    expect(cache?.with).toEqual({
      path: '~/.cache/ms-playwright',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: GitHub Actions expression is literal.
      key: 'playwright-${{ runner.os }}-${{ runner.arch }}-${{ steps.playwright-version.outputs.version }}',
    })
    const install = steps.find((step) => step.run === 'npx playwright install webkit firefox')
    expect(install?.if).toBe("steps.playwright-cache.outputs.cache-hit != 'true'")
    expect(steps.some((step) => step.run?.includes('--with-deps'))).toBe(false)
  })

  it.each([false, true])(
    'installs host dependencies only when Playwright reports missing packages (%s)',
    (missing) => {
      const steps = workflow.jobs['e2e-cross-engine-shard']?.steps ?? []
      const dependencies = steps.find(
        (step) => step.name === 'Install only missing browser system dependencies',
      )
      // Browser cache entries cannot preserve apt packages on a fresh runner.
      expect(dependencies?.if).toBeUndefined()
      expect(dependencies?.run).toBe(
        'npx playwright install-deps --dry-run webkit firefox || npx playwright install-deps webkit firefox',
      )
      const directory = mkdtempSync(join(tmpdir(), 'hourmere-ui-dependencies-'))
      try {
        const command = join(directory, 'npx')
        const calls = join(directory, 'calls.jsonl')
        writeFileSync(
          command,
          `#!${process.execPath}
import { appendFileSync } from 'node:fs'
const args = process.argv.slice(2)
appendFileSync(process.env.HOURMERE_DEPENDENCY_CALLS, JSON.stringify(args) + '\\n')
process.exitCode = args.includes('--dry-run') && process.env.HOURMERE_DEPENDENCIES_MISSING === '1' ? 1 : 0
`,
        )
        chmodSync(command, 0o755)
        const result = spawnSync('bash', ['-e', '-c', dependencies?.run ?? 'exit 1'], {
          encoding: 'utf8',
          env: {
            ...process.env,
            PATH: `${directory}:${process.env.PATH}`,
            HOURMERE_DEPENDENCY_CALLS: calls,
            HOURMERE_DEPENDENCIES_MISSING: missing ? '1' : '0',
          },
        })
        expect(result.status, result.stderr).toBe(0)
        const expected = [['playwright', 'install-deps', '--dry-run', 'webkit', 'firefox']]
        if (missing) expected.push(['playwright', 'install-deps', 'webkit', 'firefox'])
        expect(
          readFileSync(calls, 'utf8')
            .trim()
            .split('\n')
            .map((line) => JSON.parse(line)),
        ).toEqual(expected)
      } finally {
        rmSync(directory, { recursive: true, force: true })
      }
    },
  )
})

describe('report-only browser command', () => {
  it('counts nested smoke declarations without accepting skipped or focused paths', () => {
    expect(
      testNames(`
      test.describe('nested', () => {
        test('nested path', async () => {})
        test("host's path", async () => {})
        test('choose "Phone"', async () => {})
        test(\`host's "Phone"\`, async () => {})
        test.skip('skipped path', async () => {})
        test.only('focused path', async () => {})
      })
    `),
    ).toEqual(['nested path', "host's path", 'choose "Phone"', `host's "Phone"`])
  })

  it('keeps escaped matching quotes inside a smoke name', () => {
    expect(testNames(String.raw`test('host\'s path', async () => {})`)).toEqual([
      String.raw`host\'s path`,
    ])
  })

  it('resolves native WebKit and Firefox projects without inheriting the Chrome channel', async () => {
    vi.stubEnv('HOURMERE_UI_SUITE', 'cross-engine')
    vi.resetModules()
    try {
      const { default: config } = (await import(
        process.env.HOURMERE_UI_AUDIT_CONFIG ?? '../tools/e2e/playwright.audit.config.ts'
      )) as { default: PlaywrightTestConfig }
      const projects = config.projects ?? []
      expect(
        projects.map(({ name, use }) => ({
          name,
          browserName: use?.browserName,
          channel: use?.channel ?? config.use?.channel,
        })),
      ).toEqual([
        { name: 'webkit-desktop', browserName: 'webkit', channel: undefined },
        { name: 'firefox-desktop', browserName: 'firefox', channel: undefined },
      ])
      expect(config.grep).toBeInstanceOf(RegExp)
      expect('webkit-desktop selected case @cross-engine').toMatch(config.grep as RegExp)
      expect('webkit-desktop unselected case').not.toMatch(config.grep as RegExp)
      expect(config.workers).toBe(1)
      for (const project of projects) {
        expect(project.use?.isMobile).toBeUndefined()
        expect(selectedSpecs(config, project), project.name).toEqual([
          'booking.spec.ts',
          'cross-engine.spec.ts',
          'host-slot-picker.spec.ts',
          'keycloak-oidc.spec.ts',
          'languages.spec.ts',
          'personal-setup.spec.ts',
          'round-robin.spec.ts',
          'routing-forms.spec.ts',
          'team-settings.spec.ts',
        ])
      }
      expect(declaredTests('cross-engine.spec.ts')).toEqual([
        'event-types list beside a long booking link',
      ])
      expect(declaredTests('host-slot-picker.spec.ts')).toEqual([
        'copies two saved open times as complete plain and rich email snippets',
      ])
    } finally {
      vi.unstubAllEnvs()
      vi.resetModules()
    }
  })

  it.each([
    [false, false],
    [true, false],
    [false, true],
    [true, true],
  ])('records browser failures with blocking=%s and failOnExit=%s', (blocking, failOnExit) => {
    const directory = mkdtempSync(join(tmpdir(), 'hourmere-ui-runner-'))
    try {
      const child = join(directory, 'fake-cli.mjs')
      writeFileSync(child, 'process.exitCode = 7\n')
      const runnerSource = readFileSync(
        process.env.HOURMERE_UI_RUNNER ?? join(root, 'tools/e2e/run-audit.ts'),
        'utf8',
      )
        .replace(
          "'./layout-shards.ts'",
          JSON.stringify(new URL('../tools/e2e/layout-shards.ts', import.meta.url).href),
        )
        .replace("fileURLToPath(new URL('../../', import.meta.url))", JSON.stringify(root))
        .replace(
          "fileURLToPath(import.meta.resolve('@playwright/test/cli'))",
          JSON.stringify(child),
        )
      const runner = join(directory, 'runner.mts')
      writeFileSync(runner, runnerSource)
      const result = spawnSync(process.execPath, [runner, 'layout'], {
        encoding: 'utf8',
        env: {
          ...process.env,
          HOURMERE_UI_REPORT_DIR: directory,
          HOURMERE_UI_BLOCKING: blocking ? '1' : '0',
          HOURMERE_UI_FAIL_ON_EXIT: failOnExit ? '1' : '0',
        },
      })
      expect(result.status, result.stderr).toBe(blocking || failOnExit ? 7 : 0)
      expect(JSON.parse(readFileSync(join(directory, 'layout-execution.json'), 'utf8'))).toEqual({
        schemaVersion: 1,
        kind: 'execution',
        suite: 'layout',
        exitCode: 7,
        blocking,
      })
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })
})

describe('required browser shards', () => {
  it('keeps the required sign-off triggers free of path filters', () => {
    const dco = parse(readFileSync(join(root, '.github/workflows/dco.yml'), 'utf8')) as Workflow
    expect(dco.on).toEqual({
      pull_request: { types: ['opened', 'synchronize', 'reopened', 'edited'] },
      merge_group: null,
    })
  })

  it('runs six complete shards on pull requests and merge groups without fail-fast cancellation', () => {
    expect(Object.keys(requiredWorkflow.on).sort()).toEqual([
      'merge_group',
      'pull_request',
      'push',
      'workflow_call',
    ])
    expect(requiredWorkflow.on.pull_request).toBeNull()
    expect(requiredWorkflow.on.merge_group).toBeNull()
    const job = requiredWorkflow.jobs['e2e-shard']
    expect(job).toBeDefined()
    expect(job?.if).toBeUndefined()
    expect(job?.['continue-on-error']).toBeUndefined()
    expect(job?.['timeout-minutes']).toBe(20)
    expect(job?.strategy).toEqual({ 'fail-fast': false, matrix: { shard: [1, 2, 3, 4, 5, 6] } })
    expect(functionalConfig.fullyParallel).toBe(true)
    expect(job?.services?.postgres.options).not.toContain('max_connections')
    const browser = job?.steps.find((step) => step.id === 'browser')
    expect(browser?.if).toBeUndefined()
    expect(browser?.['continue-on-error']).toBeUndefined()
    // biome-ignore lint/suspicious/noTemplateCurlyInString: GitHub Actions expression is literal.
    expect(browser?.env?.HOURMERE_E2E_SHARD).toBe('${{ matrix.shard }}')
    expect(job?.outputs).toEqual(
      Object.fromEntries(
        [1, 2, 3, 4, 5, 6].map((shard) => [
          `shard_${shard}`,
          `\${{ steps.browser.outputs.shard_${shard} }}`,
        ]),
      ),
    )
    expect(browser?.run?.trimEnd().split('\n')).toEqual([
      'npm run build --workspace @hourmere/site',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: GitHub Actions expression is literal.
      'npm run test --workspace @hourmere/e2e -- --shard=${{ matrix.shard }}/6',
    ])
    expect(job?.steps.filter((step) => step.run === 'npm run test:e2e:privacy')).toHaveLength(1)
    expect(
      job?.steps.find((step) => step.run === 'npm run test:e2e:privacy')?.['continue-on-error'],
    ).toBeUndefined()
  })

  it('keeps the required e2e check unconditional and dependent on every shard', () => {
    const job = requiredWorkflow.jobs.e2e
    expect(job?.name ?? 'e2e').toBe('e2e')
    expect(job?.needs).toBe('e2e-shard')
    expect(job?.if).toBe('always()')
    expect(job?.['timeout-minutes']).toBe(2)
    expect(job?.['continue-on-error']).toBeUndefined()
    expect(job?.steps).toHaveLength(1)
    expect(job?.steps[0]?.if).toBeUndefined()
    expect(job?.steps[0]?.['continue-on-error']).toBeUndefined()
    expect({ ...job?.env, ...job?.steps[0]?.env }).toEqual({
      // biome-ignore lint/suspicious/noTemplateCurlyInString: GitHub Actions expression is literal.
      SHARD_RESULT: '${{ needs.e2e-shard.result }}',
      // biome-ignore lint/suspicious/noTemplateCurlyInString: GitHub Actions expression is literal.
      SHARD_COUNTS: '${{ toJSON(needs.e2e-shard.outputs) }}',
      SHARD_COUNT: String(requiredWorkflow.jobs['e2e-shard']?.strategy?.matrix?.shard?.length),
    })
  })

  const balancedCounts = {
    shard_1: '101:600',
    shard_2: '99:600',
    shard_3: '100:600',
    shard_4: '100:600',
    shard_5: '100:600',
    shard_6: '100:600',
  }

  function runShardSummary(result: string, counts: Record<string, string>) {
    const script = requiredWorkflow.jobs.e2e?.steps[0]?.run
    expect(script).toBeTypeOf('string')
    const execution = spawnSync('bash', ['-e', '-o', 'pipefail', '-c', script ?? 'exit 99'], {
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        SHARD_RESULT: result,
        SHARD_COUNTS: JSON.stringify(counts),
        SHARD_COUNT: requiredWorkflow.jobs.e2e?.env?.SHARD_COUNT,
      },
    })
    expect(execution.error).toBeUndefined()
    return execution
  }

  it.each(['success', 'failure', 'cancelled', 'skipped', ''])(
    'accepts balanced shard counts only when the jobs succeeded (%s)',
    (result) => {
      const execution = runShardSummary(result, balancedCounts)
      expect(execution.status, execution.stderr).toBe(result === 'success' ? 0 : 1)
    },
  )

  it.each([
    ['unsharded execution', { shard_3: '600:600' }, 'Shard 3 selected 600/600 tests'],
    [
      'uneven coverage',
      { shard_1: '140:600', shard_2: '60:600' },
      'Shard 1 selected 140/600 tests',
    ],
    ['missing output', { shard_3: '' }, 'Missing or invalid test count for shard 3'],
    [
      'inconsistent total',
      { shard_3: '100:601' },
      'Shard 3 discovered a different full suite size',
    ],
    ['incomplete coverage', { shard_3: '99:600' }, 'must add up to the full suite size'],
  ] as const)('rejects %s even when every job succeeded', (_name, counts, diagnostic) => {
    const execution = runShardSummary('success', { ...balancedCounts, ...counts })
    expect(execution.status, execution.stderr).toBe(1)
    expect(execution.stderr).toContain(diagnostic)
  })

  it('uses the same unfiltered Playwright command locally and in CI, adding only sharding', () => {
    const rootPackage = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
    const workspacePackage = JSON.parse(readFileSync(join(root, 'tools/e2e/package.json'), 'utf8'))
    expect(rootPackage.scripts['test:e2e']).toBe('npm run test --workspace @hourmere/e2e')
    expect(workspacePackage.scripts.test).toBe('playwright test')
    const commands = requiredWorkflow.jobs['e2e-shard']?.steps.flatMap(
      (step) => step.run?.split('\n').filter((line) => line.includes('--shard=')) ?? [],
    )
    expect(commands).toEqual([
      `${rootPackage.scripts['test:e2e']} -- --shard=\${{ matrix.shard }}/6`,
    ])
  })

  it('selects every functional spec for both application projects without subprocess collection', () => {
    // Inspect the real config and inventory, not a simulated Playwright shard allocator.
    // Actual config/spec loading and shard allocation run in required e2e CI. Running
    // Playwright --list here used five subprocesses and introduced load-sensitive timeouts.
    const applicationSpecs = readdirSync(join(root, 'tools/e2e/specs'))
      .filter((file) => file.endsWith('.spec.ts'))
      .filter((file) => !measurementSpecName.test(file) && file !== 'site-layout.spec.ts')
      .sort()
    expect(applicationSpecs.length).toBeGreaterThan(0)
    for (const project of functionalConfig.projects ?? []) {
      expect(selectedSpecs(functionalConfig, project), project.name).toEqual(
        project.name?.startsWith('site-') ? ['site-layout.spec.ts'] : applicationSpecs,
      )
    }
  })
})

/** Paths eligible for labeled PR audits, including the audit workflow itself. */
const uiPullRequestPaths = [
  '**',
  '!docs/**',
  '!*.md',
  '!LICENSE',
  '!.github/**',
  '!tools/cli/**',
  '!tools/n8n-nodes-hourmere/**',
  '!tools/zapier-hourmere/**',
  '!tools/make-templates/**',
  '!tools/api-types/**',
  '!scripts/**',
  '!apps/server/src/**/*.test.ts',
  '!packages/*/src/**/*.test.ts',
  '!Dockerfile',
  '!.dockerignore',
  '!docker-compose*.yml',
  '!Caddyfile',
  '!.env.example',
  '!server.json',
  '!biome.json',
  '!.editorconfig',
  '!vitest.config.ts',
  '.github/workflows/ui-checks.yml',
]

/** GitHub's path filter glob: `**` crosses `/` (and dot directories); `*` and `?` do not. */
function filterGlob(pattern: string): RegExp {
  let source = ''
  for (let index = 0; index < pattern.length; index += 1) {
    const character = pattern[index] as string
    if (character === '*' && pattern[index + 1] === '*' && pattern[index + 2] === '/') {
      // `**/` also matches no directory at all: `src/**/*.test.ts` covers `src/a.test.ts`.
      source += '(?:.*/)?'
      index += 2
    } else if (character === '*' && pattern[index + 1] === '*') {
      source += '.*'
      index += 1
    } else if (character === '*') source += '[^/]*'
    else if (character === '?') source += '[^/]'
    else source += character.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp(`^${source}$`)
}

/** Whether any changed file passes the path filter, with the last matching pattern winning. */
function matchesPaths(paths: string[], files: string[]): boolean {
  return files.some((file) => {
    let included = false
    for (const pattern of paths) {
      const negated = pattern.startsWith('!')
      if (filterGlob(negated ? pattern.slice(1) : pattern).test(file)) included = !negated
    }
    return included
  })
}

describe('UI checks pull-request filter', () => {
  const paths = (workflow.on.pull_request as { paths: string[] }).paths

  // Everything that can change an audited page, its data, its strings or the audit itself.
  it.each([
    'apps/server/src/app.ts',
    'apps/server/src/routes/bookings.ts',
    'packages/auth/src/auth.ts',
    'packages/scheduling/src/slots.ts',
    'packages/db/migrations/0099_example.sql',
    'packages/db/src/testing.ts',
    'packages/core/src/locales.ts',
    'packages/mail/src/templates.ts',
    'apps/web/src/App.tsx',
    'apps/web/src/App.test.tsx',
    'apps/web/src/api/schema.d.ts',
    'apps/site/src/content/docs/docs/self-hosting.md',
    'apps/site/src/site.test.ts',
    'tools/e2e/specs/layout.spec.ts',
    'tools/e2e/fixtures.ts',
    '.github/workflows/ui-checks.yml',
    'package.json',
    'package-lock.json',
    '.node-version',
    'tsconfig.base.json',
    'packages/new-package/src/index.ts',
    'new-directory/file.ts',
  ])('includes a pull request that changes %s', (file) => {
    expect(matchesPaths(paths, [file])).toBe(true)
    expect(matchesPaths(paths, ['docs/sso.md', file])).toBe(true)
  })

  it.each([
    'docs/routing-forms.md',
    'README.md',
    'CHANGELOG.md',
    'LICENSE',
    '.github/workflows/ci.yml',
    '.github/dependabot.yml',
    'tools/cli/src/cli.ts',
    'tools/n8n-nodes-hourmere/nodes/Hourmere/Hourmere.node.ts',
    'tools/zapier-hourmere/index.js',
    'tools/make-templates/booking.json',
    'tools/api-types/generate.ts',
    'scripts/release.ts',
    'apps/server/src/routes/bookings.test.ts',
    'packages/db/src/testing.test.ts',
    'packages/scheduling/src/slots/limits.test.ts',
    'Dockerfile',
    'docker-compose.worker.yml',
    'Caddyfile',
    'server.json',
    'vitest.config.ts',
  ])('excludes a pull request that changes only %s', (file) => {
    expect(matchesPaths(paths, [file])).toBe(false)
  })

  it('skips nothing that the audited server, web app or fixtures import', () => {
    const imported = readFileSync(join(root, 'tools/e2e/fixture-server.ts'), 'utf8')
    expect(imported).toContain('apps/server')
    for (const file of ['apps/server/src/server.ts', 'apps/server/src/app.ts']) {
      expect(matchesPaths(paths, [file]), file).toBe(true)
    }
  })
})
