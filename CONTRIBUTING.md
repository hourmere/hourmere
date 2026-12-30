# Contributing to Hourmere

Thanks for your interest. Hourmere is maintained by one person, so the notes below are about
keeping contributions easy to review. Issues and pull requests are handled in written
English.

- **Security vulnerabilities:** do not open an issue; follow [SECURITY.md](SECURITY.md).
- **Bugs and feature ideas:** open a [GitHub issue](https://github.com/hourmere/hourmere/issues/new/choose)
  using one of the templates.
- **Anything larger than a small fix:** open an [issue](https://github.com/hourmere/hourmere/issues)
  first so we can agree on the approach before you write the code.

Everyone taking part follows the [Code of Conduct](CODE_OF_CONDUCT.md).

## Setup

You need Node.js at the version in [`.node-version`](.node-version) (currently 26) and Docker
for the development database.

```sh
cp .env.example .env   # set BETTER_AUTH_SECRET, e.g. `openssl rand -base64 32`
npm install --ignore-scripts
npm run db:up          # Postgres 18 on localhost:5432 (docker-compose.dev.yml)
npm run dev            # API on :3000, web app on http://localhost:5173
```

Use `--ignore-scripts` when installing repository dependencies, as CI and Docker do.
The n8n community node is a standalone package with its own lockfile; root installs,
builds and tests do not install or load its development toolchain. See
[`tools/n8n-nodes-hourmere/README.md`](tools/n8n-nodes-hourmere/README.md) for its separate
installation and checks.

The server applies database migrations when it starts. `npm run db:down` stops the database
and keeps its data.

The main npm workspace covers `apps/*`, `packages/*`, `tools/api-types`, `tools/cli`
and `tools/e2e`, with a `package-lock.json` at the root. The separate
`tools/zapier-hourmere` package has its own lockfile; root installs do not download its
Zapier Platform Agreement–licensed dependencies. Add a dependency to the workspace that uses it, e.g.
`npm install <package> --workspace @hourmere/scheduling`, and commit the updated lockfile.

The standalone n8n package uses its own committed lockfile and the separate
`n8n-compatibility` CI job. From `tools/n8n-nodes-hourmere`, run `npm ci --ignore-scripts`,
`npm run lint`, `npm run typecheck`, `npm run build` and `npm test`. Its OpenAPI
contract test runs in the root suite and imports only dependency-free signature code.
Never add the n8n toolchain to the root workspaces or root dependency tree.

## Checks

The deployment documentation's interactive PTY paste checks are skipped locally when
`zsh` or `python3` is missing from `PATH`, with a skip reason naming the missing tool.
Both are required in CI (`sudo apt-get install zsh python3` on Debian/Ubuntu); a missing
tool makes CI fail immediately.

CI runs these on every pull request; run them before you push:

```sh
npm run lint        # Biome: formatting and lint rules (`npm run format` fixes most of it)
npm run typecheck
npm test            # Vitest; database tests are skipped unless DATABASE_URL is set (.env sets it)
npm run build
```

These need only the root install. `npm test` includes the Zapier app's OpenAPI contract
test, which loads the app definition without the Zapier Platform packages. Install those
only if you change `tools/zapier-hourmere`. CI's separate `zapier-compatibility` job runs
the commands below, plus offline validation and the build check, on Node.js 22:

```sh
npm ci --ignore-scripts --prefix tools/zapier-hourmere
npm --prefix tools/zapier-hourmere test # Zapier runtime and packaging tests
```

An optional clock diagnostic runs the same suite at +7, +30, +90, +400 and +1600 days:

```sh
DATABASE_URL=postgres://hourmere:hourmere@localhost:5432/hourmere npm run test:clock
# One offset, optionally limited to particular test files:
HOURMERE_TEST_CLOCK_OFFSET_DAYS=400 npm run test:clock -- scripts/test-clock.test.ts
```

This lane is not a required CI check. It offsets ticking `Date` and native `Temporal.Now`
reads in both Vitest projects, leaving explicit dates and ordinary timers intact. Local
fake clocks still take precedence. Child processes do not inherit the clock shim.
PostgreSQL's clock is unchanged: fixtures and assertions for database expiry, leases and
queue scheduling must use `clock_timestamp()` from their throwaway database. Tests that
exercise both DB leases and Node SMTP deadlines align that narrow clock path with the DB.
The `security.txt` test deliberately uses actual system time: its renewal warning is an
intentional publication deadline and remains enforced during offset runs.

When you add a migration, ship its constraint coverage expectation file and coverage test in
the same change (see [Constraint coverage for new migrations](#constraint-coverage-for-new-migrations)).
Apply it and regenerate the table types, then commit `packages/db/src/tables.ts` with it (CI
checks that they match):

```sh
npm run db:migrate
npm run db:types
```

## Database upgrade tests

`packages/db/src/upgrade-path.test.ts` runs in the unit suite and CI. It upgrades populated
databases from checkpoints 0012, 0023 and 0030, compares their `auth`/`public` schema with a
fresh install, checks data preservation and documented backfills, and verifies that running
migrations again is a no-op. New migration files are picked up automatically; never edit
merged migrations to make the test pass.

Run it locally with the database-creation account:

```sh
DATABASE_URL=postgres://hourmere:hourmere@localhost:5432/hourmere npm test -- packages/db/src/upgrade-path.test.ts --maxWorkers=2
```

The URL is used only by the throwaway-database helper to create and drop isolated databases;
the test never reads or writes application data in the named development database. Keep
pool counts bounded and close every pool in teardown; CI uses PostgreSQL's default
`max_connections=100`.

All test database creation goes through `createTestDatabase` from `@hourmere/db/testing`.
It uses `hourmere_test_<tag>_<pid>_<hex>` names, connects to `postgres` for administration,
and drops a failed setup before returning. Close additional pools before calling the
owner's `drop()` in `finally` or `afterAll`; the helper force-drops lingering connections.
Vitest also registers a final cleanup hook for databases whose normal teardown failed.
That hook uses a lightweight registry, so files can mock database dependencies before
loading them. Fork workers also attempt cleanup when their parent's IPC channel disconnects,
including when only the Vitest parent receives SIGINT or SIGTERM. Signal and disconnect
cleanup are best effort, bounded to 15 seconds: forced termination, worker crashes and
unavailable PostgreSQL can still leave databases behind.

On slow machines, set `HOURMERE_TEST_DATABASE_ADMIN_TIMEOUT_MS` to a positive integer
number of milliseconds (at most 2147482647). It changes the helper's ALTER DATABASE
statement timeout from the default 5000 ms. CREATE DATABASE and DROP use at least 30000 ms,
or the configured value when higher: copying a template can take longer than 5 seconds under
load. Each client query timeout is its statement timeout plus 1000 ms.
The connection timeout remains 5000 ms and shutdown cleanup still has its independent
15-second deadline. Administrative connections also pin `client_connection_check_interval=1000`
(URL parameters and `PGOPTIONS` cannot change it), so the server aborts a CREATE DATABASE
whose client has gone, within about 2 s, instead of creating an orphan database once its
lock is released.

Inspect those leftovers manually (the default is **dry run**):

```sh
DATABASE_URL=postgres://hourmere:hourmere@localhost:5432/hourmere npm run db:cleanup-tests
# After reviewing the output:
DATABASE_URL=postgres://hourmere:hourmere@localhost:5432/hourmere npm run db:cleanup-tests -- --yes
```

`--admin-url <url>` overrides `DATABASE_URL`; administration always connects to `postgres`,
never `hourmere`. `--older-than-hours <hours>` changes the default 24-hour threshold (must
be positive). The script lists test databases only and skips unknown ages, databases with
connections, and names carrying a PID that is still live on this machine. Legacy names
without a PID rely on age and connection checks. Run it on the machine that created the
databases: local PID checks cannot identify processes on other hosts, and PID reuse can
conservatively retain an old database. Age uses the server's `PG_VERSION` modification
time, which can be newer after maintenance and delay cleanup. The account needs permission
to inspect that file metadata. Before dropping, the script rechecks age, connections, PID
and database OID, and uses ordinary DROP so an arriving connection prevents deletion.
Cleanup is manual; test startup never sweeps other runs' databases.
If another cleanup removes a candidate after its final recheck, the script reports
`SKIP <name>: already gone` and continues. Other database failures report only a safe
SQLSTATE code when available, without the driver's connection details.

When adding tables or columns, extend the seed at a checkpoint whose schema contains them.
The early checkpoint ends at migration 0012; use a later checkpoint for newer tables, or
add a later checkpoint when needed. Seed realistic related rows through that historical
schema so subsequent migrations exercise existing data, including non-default settings and
nullable values. Preserve the snapshot of existing columns. For intentional transformations,
document the reason and assert the exact expected change or backfill instead of silently
excluding the affected columns from preservation checks. Keep migration-specific tests for
behavior that needs additional fixtures.

Vitest prepares the empty 0012 checkpoint once and builds the latest-schema template from
it. `createTestDatabase` uses the checkpoint for staged directories with the same leading
migrations and verifies the copied checksums. A source-copy mutation before or within the
checkpoint uses its changed SQL. For multiple fixtures at the same later predecessor, use
`useMigrationReplay` or `createTestDatabaseTemplate`, then clone the empty predecessor
before seeding or applying the target. Keep historical-data, fresh-schema and no-op rerun
assertions. Use an empty database when the assertion specifically exercises applying the
entire history from scratch.

Use `MIGRATION_REPLAY_TIMEOUT` (120 seconds) on tests and hooks that replay migrations.
Replay-only files can set their own `testTimeout` and `hookTimeout` with `vi.setConfig`.
In files with other tests, apply the timeout to the migration cases or hooks.

### Constraint coverage for new migrations

A migration that adds constraints, NOT NULL columns, indexes or triggers gets a constraint
coverage test, so none of them can be removed while every test stays green, except
allow-listed objects that are not protections on their own.
`checkConstraintCoverage` (`packages/db/src/testing/constraint-coverage.ts`) records the
catalog before and after the migration and compares the objects it created or redefined,
with their definitions, to the committed
`packages/db/src/testing/migration-objects/<migration>.json`. It then drops each object in its
own `CREATE DATABASE … TEMPLATE` copy and requires your assertion suite to fail:

```ts
import { MIGRATION_COVERAGE_TIMEOUT } from './testing/migration-replay.ts'

const serverUrl = process.env.DATABASE_URL

describe.skipIf(!serverUrl)('routing form constraint coverage', () => {
  it('fails an assertion when any 0072 object is dropped', async () => {
    const report = await checkConstraintCoverage({
      serverUrl: serverUrl as string,
      migration: '0072_routing_forms.sql',
      assertions: assertRoutingFormProtections, // (pool) => Promise<void>; throws on failure
      allowList: { 'constraint public.t.t_key': 'One-line reason it is not a protection' },
    })
    expect(report.problems).toEqual([])
  }, MIGRATION_COVERAGE_TIMEOUT)
})
```

Give each `checkConstraintCoverage` case `MIGRATION_COVERAGE_TIMEOUT` (600 seconds).
The helper prepares a single isolated template for its baseline and dropped-object copies.
When a coverage file also checks a historical upgrade, use `useMigrationReplay` to stage
the predecessor, clone it in the upgrade test, and pass it as `predecessorTemplate` to
`checkConstraintCoverage`. The migration test convention guard checks new coverage files.

Write the suite as checks that create their own rows, because one copy serves the whole
suite: rejected and accepted writes, cascades, defaults and, for an index that has no other
behaviour, its definition. The verdict comes from what the database did, not from how the
suite asserted it: the helper records every rejected query on the pool it hands over (and on
clients from `connect()`, and on pools opened with `openRelatedPool(pool, url)`). On any copy,
a recorded error whose SQLSTATE is not class 23, 22 or P0, or that has no SQLSTATE (lost
connection, socket or driver error), aborts the whole run and names the object, even if the
suite swallowed the error, turned it into a string, compared `error.code`, or used
`toHaveProperty`, `toThrow(/…/)` or an `allSettled` result. A failure that is not an
`AssertionError` aborts too, and an assertion whose received value or cause chain holds an
error without an integrity code aborts. What counts is an assertion about an integrity
rejection, or a plain value mismatch with no unrelated database error behind it. Write every
expected success as `expect(...).resolves` and assert on the error object (`toMatchObject({
code, constraint })`), and open any extra pool only with `openRelatedPool`; a check that must
provoke a non-integrity error cannot be part of a coverage suite. The suite runs twice on
unmodified copies before the drops, so a check that fails on either unmodified run aborts the
run before any object is judged; a check that fails only sometimes can still pass both runs.
Generate the expectation file with `HOURMERE_UPDATE_CONSTRAINT_COVERAGE=1`, review it and
commit it; adding, removing or redefining an object later fails until the file is updated.
Allow-list only objects that are not protections on their own, each with a reason; they are
still dropped, and an entry whose removal does fail an assertion is reported as stale.
`HOURMERE_CONSTRAINT_COVERAGE_REPORT=<file>` writes which assertion failed for each object.

The helper sees constraints, standalone indexes, triggers (with the complete function
definition, including `SET search_path` and `SECURITY DEFINER`) and NOT NULL columns with
their defaults. It does not see:

- defaults on nullable and primary-key columns;
- column types (CI's `db:types -- --verify` covers the generated types);
- row-level security policies and whether RLS is enabled;
- whether a trigger is enabled, disabled or replica-only;
- functions that a trigger function calls (only the trigger's own function is digested);
- NOT NULL constraints on domains;
- grants, privileges and ownership;
- objects a migration drops or alters away;
- a loosened predicate, a changed FK action or deferrability, a widened unique key or a weaker
  trigger-function clause, which dropping an object cannot reach.

Guard those with behavioural checks and source-copy mutation tests.
`packages/db/src/meeting-poll-protections.ts` with `meeting-polls-coverage.test.ts` and
`meeting-polls-migration.test.ts` is the reference. `createTestDatabaseTemplate` (from
`@hourmere/db/testing`) migrates a schema once for any test that needs many copies of it.
`packages/db/src/testing/migration-objects.test.ts` fails unless the expectation files are
exactly the migrations that are not on its frozen legacy list, whatever their number. That list
holds only migrations that predate the requirement (all numbered below 0071, including
0068–0070); an entry is removed when its migration gains coverage, as 0067 did, and never
added, so no new migration can merge without its expectation file. The guard does not check
that a coverage test reads the file: the coverage test is what keeps the file honest.

## Browser tests

Install Google Chrome separately if it is not already available. The Playwright suite uses
that installed browser through its `chrome` channel, with fresh isolated contexts; it does
not download a browser or use an existing profile. Build the web app, then run:

```sh
npm run build --workspace @hourmere/web
HOURMERE_E2E_BOOTSTRAP_URL=postgres://hourmere:hourmere@localhost:5432/hourmere npm run test:e2e
```

The bootstrap PostgreSQL account must be able to create and drop databases. Every test
creates and migrates its own disposable database, runs the real web server on a random
unused port, and closes its servers and drops the database in teardown. The bootstrap
connection is used only for database creation/deletion. There is no `DATABASE_URL` or `.env`
fallback. The fixture uses synthetic identities and closed signup. Most tests use the
web-only role. Bulk cancellation tests run the worker with an owned fake SMTP listener.
The browser is restricted to the two owned local web origins.

`tools/e2e/specs/*.spec.ts` covers public personal/team booking, private-link rescheduling
and cancellation, a stale-form booking conflict, cross-origin popup/privacy behavior and
the account sign-in gate. Each scenario runs at desktop and mobile viewport sizes. These
are genuine SPA/HTTP/PostgreSQL flows. The bulk recovery test intercepts a confirmation
response and one status read to simulate a lost reply during admission. CI runs the suite in a
matrix with a PostgreSQL service and the runner's installed Chrome for each shard. The
required `e2e` job checks that each shard succeeds and selects about one sixth of the full
Playwright suite. The shard counts must add up to the full suite size. Only numeric counts
are passed to that job.

The Keycloak OIDC spec runs in the required browser suite and needs Docker and OpenSSL.
See the [Keycloak fixture README](tools/e2e/keycloak/README.md) for its image pin, local
command and resource ownership.

CI builds the static site from committed sources and checks documentation table geometry at
360px and 1280px across the published guides. The configuration guide also covers the
1200px layout with both sidebars, URL breakpoints, and the 320px layout with long identifiers
and visually hidden, accessible table headers. Touch copy controls are checked at 320px and
1280px. These site tests use only a local static server, block external requests and create no
database. Rendered negative controls verify that the assertions detect rejected wrapping,
overflow and copy-button overlap. The site tests are skipped outside CI. Any local browser
run requires an escalated shell.

Traces, videos, screenshots and automatic failure DOM snapshots are disabled to keep
one-time management capabilities out of artifacts. Playwright's pinned
`PLAYWRIGHT_NO_COPY_PROMPT` switch disables fallback DOM capture. Always import `test` and
`expect` from the project fixture: its automatic teardown also removes matcher-generated
DOM diagnostics before context artifacts are finalized, keeping the failure/message/stack.
Recheck both protections when upgrading the dependency. `npm run test:e2e:privacy` uses a
non-secret DOM marker and a removed-guard control to verify actual locator assertion
failures. CI runs it after the browser suite; intentional failures are checked internally
and all probe files are deleted. Per-test artifacts under ignored `temp/` are not retained;
runner status metadata can remain. The required functional job uploads no browser artifacts;
the visual measurement lane below uploads only explicitly masked baselines. Do not enable
debugging artifacts or log request headers, management fragments or response bodies
containing capabilities. Assert capability handling as booleans rather than comparing or
printing the actual token strings.

### Responsive, accessibility and visual measurements / 响应式、无障碍与视觉检测

The required checks are `check`, `e2e`, `docker` and `sign-off`; `cli-compatibility`
and the standalone `n8n-compatibility` and `zapier-compatibility` jobs are not required.
The reusable [CI workflow](.github/workflows/ci.yml) runs the first three alongside those
jobs, and the [DCO workflow](.github/workflows/dco.yml) runs `sign-off`. Six `e2e-shard` jobs run the
complete functional browser suite in parallel; the `e2e` aggregator succeeds only
when every shard succeeds, including on merge-queue runs. Each shard builds its own
web and static site and retains the browser-artifact privacy check. On GitHub Actions a failed
Vitest test and a failed test in the required Playwright shards are retried once. A test that passes only on the retry does
not fail the job. Vitest lists it under "Flaky Tests" in the job summary and Playwright
lists it as `flaky` at the end of the shard log. Local runs do not retry. The optional
[UI checks workflow](.github/workflows/ui-checks.yml) runs on pushes to `main` and manual
dispatches. To request the audits on a pull request, add the `ui-checks` label. Adding the
label or pushing new commits while it is present runs the audits when the changed files match
the workflow's path filter. GitHub skips all UI check jobs on pull requests without the label.
Layout shards fail on every layout finding, scan error, browser failure or missing report;
axe fails on serious/critical violations and scan/execution
errors or missing reports. Cross-engine test failures fail the job. The layout/axe run steps
return browser failures immediately; their summaries still run and gate UI findings after
exceptions apply. Layout and axe shards have a 20-minute job limit. Sanitized-report uploads
remain advisory. Visual-baseline detection, visual comparison and baseline generation remain
advisory with `continue-on-error: true`. The workflow is not called by CI or the release workflow
and does not run in the merge queue or on release tags.

Layout covers 12 CSS viewports spanning small and short phones, landscape, tablets, and
desktop through 4K. Each CI layout shard takes one viewport and runs four full registry
scans (two themes × US English and Simplified Chinese), with two browser workers. The US
English scan shares its server with the British English booking check in a separate tab.
Layout and axe include the booking calendar, form, confirmation,
time-zone panel, embedded and team booking, and OAuth consent states. Axe checks WCAG
2.0/2.1/2.2 A/AA tags, records passes/incomplete and moderate/minor counts and reports
serious/critical violations.
The admin account menu and integration navigation each have their own audit state. This
checks the controls, contrast and document width of the open panels as well as the closed
shell. The integrations state uses the existing API keys URL to show the current link in
the desktop group and the open narrow-screen disclosure. Keyboard scans begin on the
open disclosure's trigger so Tab reaches its controls. Masked visual cases use the same
states in both themes and languages.
A CI-only canary with known violations verifies the in-browser scan pipeline. Cross-engine
regression runs the `@cross-engine` cases in desktop Firefox and Playwright WebKit.
The cases cover sign-in, onboarding, event types, booking and attendee management,
team round-robin, routing, embeds, team settings, language switching and host slot copy.
The password sign-in case uses the repository's loopback Keycloak fixture and requires
Docker and OpenSSL. See [Cross-engine results](docs/cross-engine-results.md) for the
flow-by-flow coverage and results.
Axe splits registry states into batches of up to 32 per browser session and runs the
batches in four parallel CI shards. The `e2e-a11y` job passes only when all shards pass.
Audit tests pin the browser clock to the fixture's `AUDIT_NOW` before navigation,
including form submissions that create rows read by later pages. After content readiness,
audits await `document.fonts.ready` and 100 ms of stable DOM and geometry across paints;
failure to settle within five seconds is a scan error.
Browser downloads are cached by the pinned Playwright version. The system dependency check
runs even on cache hits because a browser cache does not preserve runner apt packages;
Playwright installs system packages only when its dry-run check finds packages missing.

可复用 CI 保留原有必需检查名称。功能浏览器测试分为四片并行运行，
`e2e` 汇总任务仅在所有分片成功时通过，合并队列也执行这些任务。在 GitHub Actions 上，失败的 Vitest 测试和必需 Playwright 分片中失败的测试会重试一次；
仅在重试后通过的测试不会使任务失败：Vitest 会把它列在任务摘要的“Flaky Tests”下，Playwright 会在分片日志末尾列为 `flaky`。本地运行不重试。可选的 **UI checks** 工作流在推送到 `main` 或手动触发时运行。
如需对拉取请求执行检测，请添加 `ui-checks` 标签。添加标签或保留标签并推送新提交时，变更文件须匹配工作流的路径筛选规则。
未加标签的拉取请求会跳过所有 UI 检测任务。
布局、axe 严重/致命问题和跨引擎测试回归会使任务失败；视觉检测仍为建议项。
CI 和发布工作流都不调用它，合并队列和发布标签也不会运行这些检测。
布局检测覆盖 12 种 CSS 视口，包括窄屏、低高度手机、横屏、平板和最高 4K 桌面屏幕。
每个布局分片测一个视口，用两名浏览器工作进程运行美式英语和简体中文的明暗主题检测。
英式英语预约页在独立标签页复用美式英语检测的服务器。axe 记录通过、待人工确认、
中等和轻微项数，并报告严重和致命问题；漏扫也会导致失败。
axe 每个浏览器会话最多扫描 32 个状态，CI 并行执行四个分片。所有分片通过后，`e2e-a11y` 才通过。
检测涵盖预约表单、确认页、时区面板、嵌入页、团队预约和 OAuth 授权页。
账号菜单和集成导航分别检测展开状态，以覆盖展开后的控件、对比度和页面宽度。
跨引擎回归在 Firefox 和 Playwright WebKit 桌面项目中运行带有 `@cross-engine` 标签的测试。
覆盖登录、首次设置、活动类型、预约与受邀人管理、团队轮询、路由、嵌入、团队设置、
界面语言切换和主持人时段复制。密码登录使用本地 Keycloak 测试夹具，需要 Docker 和 OpenSSL。

Build the web app as above, then run from the repository root. In Codex, **every command
that launches a browser requires `sandbox_permissions: "require_escalated"`**; never run
these in its default sandbox. If escalation is denied, use CI and record the local skip.

先构建网页，再从仓库根目录运行以下命令。在 Codex 中，启动浏览器的命令必须申请提升权限；
禁止在默认沙箱运行。若提升权限被拒绝，请使用 CI，并注明本地未运行。

```sh
export HOURMERE_E2E_BOOTSTRAP_URL=postgres://hourmere:hourmere@localhost:5432/hourmere
(
  export HOURMERE_UI_REPORT_DIR="$(mktemp -d)"
  node tools/e2e/run-audit.ts layout --shard=1/12
  node tools/e2e/reports-summary.ts --suite=layout --shard=1/12
) # repeat 2/12 through 12/12 in new directories / 其余分片各用新目录
(
  export HOURMERE_UI_REPORT_DIR="$(mktemp -d)"
  node tools/e2e/run-audit.ts a11y --shard=1/4
  node tools/e2e/reports-summary.ts --suite=a11y --shard=1/4
) # repeat 2/4, 3/4, 4/4 in new directories / 其余分片各用新目录
npx playwright install --with-deps webkit firefox
(
  export HOURMERE_UI_REPORT_DIR="$(mktemp -d)"
  HOURMERE_UI_BLOCKING=1 node tools/e2e/run-audit.ts cross-engine
  node tools/e2e/reports-summary.ts --suite=cross-engine
)
```

Layout, axe and pseudo-layout scans fetch same-origin `/assets/` bundles through Playwright's
HTTP client so Docker network changes cannot interrupt Chrome's module loading. Each fixture
reuses only successful immutable bundles. Documents and API calls keep their usual routing.

布局、axe 和伪本地化扫描通过 Playwright 的 HTTP 客户端读取同源 `/assets/` 资源，避免 Docker
网络变化中断 Chrome 的模块加载。每个夹具只复用成功返回且标记为不可变的资源。文档和 API
请求仍按原方式处理。

Reports go to ignored `temp/ui-audit-reports/` (override `HOURMERE_UI_REPORT_DIR`). Layout
and axe summaries include per-page finding counts. The layout matrix retries page preparation
once on navigation failure. A successful retry records a non-blocking `scan-flaky` with the
first failed step and sanitized exception. Two failures record a blocking `scan-error` with
both steps and exceptions in attempt order. The pseudo-localisation summary records
report completeness and execution status. Download the `ui-layout-*`, `ui-a11y-*`,
`ui-pseudo-layout-*`, `ui-cross-engine-*` and `ui-visual` artifacts from the **UI checks**
workflow run for sanitized JSON and Markdown. Artifacts are retained for seven days.
The `ui-visual` artifact contains browser execution metadata only. Local masked expected,
actual and diff PNGs from failed screenshot comparisons are in `temp/ui-visual-results/`;
CI does not upload those diff images. Findings include static selector hints made from tag,
class tokens and `data-testid`, without DOM text, emails, URLs or tokens. Review missing scans,
incomplete axe results and execution errors alongside counts. Visually hidden and ellipsis
content and form-control internal scrolling are excluded from element overflow, which reports
only the innermost cause. Intentional horizontal scrollers use `data-layout-scroll="horizontal"`; this does not excuse document overflow.

报告写入忽略目录 `temp/ui-audit-reports/`，可用 `HOURMERE_UI_REPORT_DIR` 指定位置。
布局和 axe 摘要按页面统计问题。伪本地化摘要记录报告完整性和执行状态。脱敏报告保留七天，
其中不含 DOM 文本、邮箱、网址或令牌。
布局矩阵的页面准备失败时会重试一次。重试成功会记录非阻断的 `scan-flaky`，包含首次失败的
步骤和脱敏异常。两次均失败会记录阻断的 `scan-error`，按尝试顺序保留两次的步骤和脱敏异常。
评审时须同时查看未完成的扫描和运行错误。预期的横向滚动容器用上述数据属性明确标记，
该标记不豁免文档级溢出。可在 **UI checks** 运行页面下载报告；视觉任务仅上传执行状态，
本地脱敏截图差异位于 `temp/ui-visual-results/`，CI 不上传这些差异图片。

Visual comparisons are skipped until reviewed PNG baselines exist in `tools/e2e/snapshots/`.
To generate them, dispatch the **UI checks** workflow on the review branch with `visual_baselines`
enabled. The Linux-only `visual-baselines` job runs `--update-snapshots` with Noto CJK,
fixed browser time, disabled animations, hidden carets and masked private fields. Download
`visual-baselines-linux`, inspect every image, then commit reviewed baselines with a DCO
sign-off. Do not commit local macOS baselines. Only masked PNG baselines are uploaded;
traces, videos and failure DOM remain disabled. Continue to run `npm run test:e2e:privacy`
when changing fixtures or Playwright. Real-device, screen-reader and pixel review remain
manual; WebKit's iPhone preset does not establish real iOS compatibility.

在已审核 PNG 基线提交前，CI 跳过视觉比较。在评审分支手动触发 **UI checks** 工作流并启用
`visual_baselines`，即可下载 Linux 生成的脱敏基线。逐张审核后以 DCO 签署提交；不要提交
macOS 本地基线。仍需人工检查真机、读屏和视觉效果，iPhone 预设不能替代真机验收。

The terminal summary gates layout and axe after every scan has reported, allowing scoped,
dated exceptions to apply without aborting the matrix early. It derives expected report
identities for layout, axe and pseudo-localisation from Playwright's selected matrix
(`--list` with the same suite and shard). Missing, duplicate, unexpected or unreadable reports
fail the gate, as do browser failures. The summary prints counts and rule IDs for axe
`incomplete`, moderate and minor results for review. Use a separate report directory for
each local lane/shard (`HOURMERE_UI_REPORT_DIR`); rerun into an empty directory so old reports
cannot mask a loss.

The summary lists the first 20 unexcepted findings with page, viewport, locale, theme,
category, axe rule ID and sanitized selector hint, followed by the remaining count.
Browser failures include the exit code and point to the measurement run-step log;
matrix-enumeration failures include the listing child's status, signal and stderr tail.

The optional pseudo-localisation lane measures the same application states with expanded
English and mirrored RTL text at 320, 390, 768 and 1280 CSS pixels. It uses a separate web
build and synthetic long-content fixtures in each test's disposable database. The
`ui-checks` label runs four shards, each limited to 15 minutes. The lane gates report
completeness, scan errors and targeted regression assertions. It uploads the triage findings
for review.
See [Pseudo-localisation results](docs/pseudo-localisation-results.md) for the matrix
and local reproduction commands.

可选的伪本地化检测用扩展英文和镜像 RTL 文本覆盖同一批页面，宽度为 320、390、768 和 1280
CSS 像素。它使用独立测试构建，并只将超长合成数据写入各测试的临时数据库。`ui-checks` 标签
触发四个分片，每个最多 15 分钟。布局和 axe 分片各最多 20 分钟。伪本地化报告不全、扫描失败
或回归断言失败会使任务失败，检测结果会作为附件上传。

仓库中的终端汇总会核对 Playwright 实际矩阵的每项报告；缺失、重复、多余、无法读取的报告和
浏览器执行错误均导致失败。axe 待人工确认项、中等和轻微问题只显示数量和规则 ID，不阻断检测。
每次本地运行使用独立、空的报告目录，避免旧报告掩盖漏扫。

Known findings require an entry in `tools/e2e/ui-check-exceptions.json` (initially `[]`),
with exact `suite` (`layout` or `a11y`), `page`, `viewport: {width, height}`, `locale`, `theme`,
finding `category`, an axe `rule` when applicable, a nonempty `reason` and ISO `expires` date.
Unknown keys are rejected, including extra keys inside `viewport`; DOM selectors cannot
narrow an exception. Expired, invalid and stale entries fail; a stale entry no longer matches a finding in its
selected state. Each measurement shard checks the exceptions for its own selected states, and
selectors absent from the full matrix fail in every shard. Scan errors, lost reports and
browser failures cannot be excepted. Legacy scan-time `a11y-exemptions.json` suppressions
are rejected by the gate; use this shared file so every accepted finding remains visible.

已知问题例外须精确指定检测、页面、视口、语言、主题及问题类别（axe 另含规则），并填写原因与
到期日。过期、无效或已不再匹配问题的例外均导致失败；扫描错误、漏扫和浏览器失败不允许豁免。

Only the repository owner decides whether to make these checks required in branch protection.
Use the check names `e2e-layout (1)` through `e2e-layout (12)`, `e2e-a11y` and
`e2e-cross-engine` from **UI checks**. Retain the four existing required CI checks and keep
visual checks advisory until reviewed baselines are committed.

## Conventions

- **API:** [API conventions](https://hourmere.com/docs/api-conventions). Changes within `/api/v1` are
  additive only, and errors use the shared shape and codes described there.
- **MCP tools:** [Adding a tool](docs/mcp-development.md#adding-a-tool) covers extensions to the
  shared MCP tool registry.
- **Data:** [docs/data-model.md](docs/data-model.md). Migrations in `packages/db/migrations`
  are never edited once merged; add a new one instead.
- **Layers:** see the repository layout in the [README](README.md#repository-layout).
  `packages/core` stays free of I/O, and behavior shared by the REST API and agents belongs in
  `packages/scheduling`.
- **Style:** Biome formats and lints everything (`biome.json`); don't format by hand or
  reformat code you are not changing.
- **Tests** live next to the code as `*.test.ts`.

### REST, MCP and CLI parity

New capabilities must be available through REST, MCP and the CLI together. Every `/api/v1`
write route must be registered with `app.openapi()` and appear in OpenAPI; a plain
`app.post()` or other undocumented write is not allowed. The route-coverage check compares
Hono's registered `POST`, `PUT`, `PATCH` and `DELETE` routes with OpenAPI paths and methods,
including parameterized routes. Hono records middleware as `ALL`, so those middleware
entries are outside this comparison; register write handlers with explicit OpenAPI methods.
The write-parity guard in
[`scripts/interface-parity.test.ts`](scripts/interface-parity.test.ts) runs in the existing
CI `check` job. It inventories every `POST`, `PUT`, `PATCH` and `DELETE` under `/api/v1`
from the server's generated `openApiDocument`, the tools registered by `productTools` in
`apps/server/src/server.ts`, and the actual `COMMANDS` table in `tools/cli/src/cli.ts`.
Every GET under `/api/v1/webhooks` and the other reads named in
[`scripts/interface-parity.ts`](scripts/interface-parity.ts) also require coverage.

When adding or changing an operation covered by the guard:

1. Give the REST route a stable, unique OpenAPI `operationId` and implement the corresponding MCP
   tool and CLI command using the shared service behavior.
2. Add an entry keyed by that exact `operationId` in
   [`scripts/interface-parity.json`](scripts/interface-parity.json). Set `mcp` to the
   registered tool name and `cli` to the command name, for example:

   ```json
   "createPublicBooking": { "mcp": "create_booking", "cli": "book" }
   ```

3. A browser-session-only operation may instead use
   `{ "exemption": "browser-session-only", "reason": "One-line concrete reason." }`.
   The guard verifies its effective OpenAPI security is exactly `[{ "session": [] }]`;
   API-key-capable, public and unspecified security cannot use this exemption.
   Existing gaps are kept separately in
   [`scripts/interface-parity-known-gaps.json`](scripts/interface-parity-known-gaps.json).
   This frozen list may only shrink: CI compares it with the event's base commit and
   rejects new or reintroduced entries, directing authors to add the MCP tool and CLI
   command. When closing a gap, add its real mapping and remove its gap entry; stale gaps
   fail, including operations removed, changed to reads or made browser-session-only.
   The branding image upload has a narrow binary transport mapping:
   `{ "mcpReference": "set_branding", "cliUpload": "branding upload", "reason": "…" }`.
   The guard checks the exact upload operation and route, the CLI's `REST_COMMANDS`
   destination, and the registered reference-setting MCP tool. This does not exempt
   other writes or permit a new known gap; binary uploads travel through REST while
   MCP sets an already uploaded reference.
   The three public Stripe handoff and return operations use the `invitee-checkout`
   exemption. The guard checks their exact operation IDs, paths and optional API key
   contract. Event pricing and confirmed booking management continue to use REST, MCP and CLI.
4. Update or remove the entry when the operation or either interface name changes. Run
   `npm run api:types` and commit the regenerated API types after route changes.
5. Run the guard locally:

   ```sh
   npm test -- scripts/interface-parity.test.ts --maxWorkers=2 --no-fsModuleCache
   ```

Locally the gap comparison defaults to `origin/main`; set `HOURMERE_PARITY_BASE` to a
different base commit when needed. CI fetches history and sets the pull-request, merge-group
or push base explicitly. The first introduction uses a fixed ceiling of the original
20 gaps when the base predates the gap file; an unreadable base fails the check.

The guard reports writes missing a mapping or valid exemption, nonexistent MCP tools or CLI
commands, new gaps, stale gaps, and entries for removed operations. Negative tests inject
undocumented routes, unmapped writes and invalid/stale entries to verify these failures.
Keep those controls when changing the guard;
do not resolve a failure by inventing an interface name or silently skipping an operation.
List existing MCP/CLI gaps and their reasons in the pull request so later work can close them.

## Commits

- Subject in the imperative mood, about 50 characters and at most 72, no trailing period:
  "Add booking cancellation endpoint", not "Added…" or "Adds…".
- A body, wrapped at 72 characters, that explains why the change is needed when that is not
  obvious from the subject.
- A DCO sign-off on every commit, if you are an external contributor (see below).

## Pull requests

- Keep each pull request small and about one thing. Split refactors, formatting and
  dependency updates from behavior changes, and leave out unrelated changes.
- Add or update tests for every behavior change, and update the docs when behavior or the API
  changes.
- Describe what changes and why, and how you tested it. The template has a checklist.
- CI must pass before review. Keep your branch current by merging `main` into it.

## License and sign-off

Hourmere is licensed under the [GNU Affero General Public License v3.0](LICENSE)
(`AGPL-3.0-only`). Contributions are accepted under the same license (inbound = outbound).
There is no Contributor License Agreement (CLA): you keep the copyright to your work.

Instead, external contributors sign off their commits, certifying the
[Developer Certificate of Origin 1.1](https://developercertificate.org/): in short, that you
wrote the change or otherwise have the right to submit it under the project's license.

- **Who signs off:** every external contributor, on every commit in the pull request. The
  sign-off must name the commit's author, with the same name and email address as the commit's
  author fields (case does not matter).
- **Who is exempt:** commits authored by Dependabot, by `adrian@cobaltmere.com` (also used by
  Cobaltmere's AI coding agents), and by the maintainer's GitHub account (ID 167077805), on
  commits made in GitHub's web UI. The account's numeric ID stays the same when its login
  changes. That code is Cobaltmere's own work, so there is no outside contribution to certify.
  The exemptions are kept in
  [`scripts/check-dco.ts`](scripts/check-dco.ts). In a pull request from a fork the exemptions
  do not apply, because anyone can put any email address on a commit.
- **Clean merge commits** need no sign-off: their tree must exactly match the conflict-free
  automatic merge of their two parents (`git merge-tree --write-tree`). The commits they
  bring in are checked on their own. A merge with extra content, conflict resolutions or
  more than two parents needs its author's sign-off, subject to the same author exemptions
  above. Neither `git merge` nor GitHub's "Update branch" button adds a sign-off by default.

CI checks this on every pull request ([`.github/workflows/dco.yml`](.github/workflows/dco.yml))
and lists each commit that is missing a sign-off.

Add the sign-off with `git commit -s`, which appends a line using your `user.name` and
`user.email`:

```text
Signed-off-by: Your Name <you@example.com>
```

Use a name you are known by and an email address you can be reached at, and commit under the
same identity so that the sign-off matches the author. Keep the line in the last paragraph of
the message, where git looks for trailers.

If you forgot, add the sign-off to your last commit with `git commit --amend -s --no-edit`, or
to every commit on your branch with `git rebase --signoff origin/main`. Both rewrite your
branch, so update the pull request with `git push --force-with-lease`; this is the one case
where rewriting a branch that is under review is fine. To check your branch before you push,
run `node scripts/check-dco.ts origin/main HEAD`.
