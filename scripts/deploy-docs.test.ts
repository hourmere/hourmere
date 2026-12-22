import { spawn, spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { deploymentPasteSkipReason, pasteIntoZshPty } from './deploy-docs-pty.ts'

const zshPtySkipReason = deploymentPasteSkipReason(process.env)

const guide = readFileSync(
  process.env.HOURMERE_DEPLOY_GUIDE ??
    fileURLToPath(new URL('../apps/site/src/content/docs/docs/self-hosting.md', import.meta.url)),
  'utf8',
)
const changelog = readFileSync(
  process.env.HOURMERE_DEPLOY_CHANGELOG ??
    fileURLToPath(new URL('../CHANGELOG.md', import.meta.url)),
  'utf8',
)
const updates = [...guide.matchAll(/env_update=\$\(mktemp[\s\S]*?mv "\$env_update" \.env/g)]
const base = 'docker-compose.yml'
const proxy = 'docker-compose.proxy.yml'
const worker = 'docker-compose.worker.yml'
const selections = [
  { name: 'legacy', file: undefined, worker: false },
  { name: 'current', file: 'old.yml', worker: false },
  { name: 'plain', file: base, worker: false },
  { name: 'proxy', file: `${base}:${proxy}`, worker: false },
  { name: 'plain worker', file: `${base}:${worker}`, worker: true },
  { name: 'proxy worker', file: `${base}:${proxy}:${worker}`, worker: true },
  { name: 'single-quoted worker', file: `'${base}:${proxy}:${worker}'`, worker: true },
  { name: 'double-quoted worker', file: `"${base}:${proxy}:${worker}"`, worker: true },
  {
    name: 'custom domains',
    file: `'${base}:${proxy}:${worker}:docker-compose.custom-domains.yml'`,
    worker: true,
  },
  { name: 'worker before proxy', file: `${base}:${worker}:${proxy}`, worker: true },
  { name: 'commented worker', file: `${base} # optional :${worker}`, worker: false },
  { name: 'different worker file', file: `${base}:${worker}.disabled`, worker: false },
  { name: 'relative worker path', file: `${base}:./${worker}`, worker: false },
]

type InteractiveResult = { status: number | null; stdout: string; stderr: string }

// No errexit and no bracketed paste: each physical line reaches the nested interactive
// shell only after its next primary/continuation prompt. An unscoped exit would return
// subsequent pasted lines to the outer shell, just as sudo -i / su - would.
async function pasteIntoNestedShell(
  commands: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  zshPty = false,
): Promise<InteractiveResult> {
  const lines = [
    'operator_shell=outer',
    zshPty ? 'zsh -f -i' : 'sh -i',
    'operator_shell=nested',
    ...(zshPty
      ? [`[[ -t 0 && -o interactive && ! -o interactivecomments ]] && printf 'ZSH_PTY_READY\\n'`]
      : []),
    ...commands.split('\n'),
    'block_status=$?',
    `printf 'BLOCK_RESULT:%s:%s\\n' "$operator_shell" "$block_status"`,
    'exit 0',
    `printf 'OUTER_RESULT:%s\\n' "$operator_shell"`,
    'exit 0',
  ]
  if (zshPty) return pasteIntoZshPty(`${lines.join('\n')}\n`, cwd, env)
  const shell = spawn('sh', ['-i'], {
    cwd,
    env: { ...env, PS1: 'HOURMERE_PRIMARY> ', PS2: 'HOURMERE_CONTINUE> ' },
    stdio: ['pipe', 'pipe', 'pipe'],
    detached: true,
  })
  let stdout = ''
  let stderr = ''
  let prompts = 0
  let consumedPrompts = 0
  let closed = false
  let wake: (() => void) | undefined
  shell.stdout.on('data', (chunk: Buffer) => {
    stdout += chunk.toString()
  })
  shell.stderr.on('data', (chunk: Buffer) => {
    stderr += chunk.toString()
    prompts = [...stderr.matchAll(/HOURMERE_(?:PRIMARY|CONTINUE)> /g)].length
    wake?.()
  })
  shell.stdin.on('error', () => {})
  const completion = new Promise<InteractiveResult>((resolve, reject) => {
    shell.on('error', reject)
    shell.on('close', (status) => {
      closed = true
      wake?.()
      resolve({ status, stdout, stderr })
    })
  })
  const stopOwnedShells = () => {
    shell.stdin.destroy()
    if (shell.pid && !closed) {
      try {
        process.kill(-shell.pid, 'SIGKILL')
      } catch {}
    }
  }
  const timeout = setTimeout(stopOwnedShells, 5000)
  try {
    for (const line of lines) {
      while (prompts === consumedPrompts && !closed)
        await new Promise<void>((resolve) => {
          wake = resolve
        })
      if (closed) break
      consumedPrompts += 1
      shell.stdin.write(`${line}\n`)
    }
    shell.stdin.end()
    return await completion
  } finally {
    clearTimeout(timeout)
    stopOwnedShells()
  }
}

function expectInteractiveShells(result: InteractiveResult, status: number) {
  expect(result.status, result.stderr).toBe(0)
  expect(result.stdout, result.stderr).toContain(`BLOCK_RESULT:nested:${status}\n`)
  expect(result.stdout, result.stderr).toContain('OUTER_RESULT:outer\n')
}

async function executePastedCommands(
  commands: string | undefined,
  {
    worker: enabled,
    proxy: hasProxy,
    customDomains = false,
    failCommand = '',
    zshPty = false,
  }: {
    worker: boolean
    proxy: boolean
    customDomains?: boolean
    failCommand?: string
    zshPty?: boolean
  },
) {
  if (!commands) throw new Error('Labelled instructions must include runnable commands')
  const directory = mkdtempSync(join(tmpdir(), 'hourmere-pasted-docs-'))
  try {
    const scripts = join(directory, 'scripts')
    const bin = join(directory, 'bin')
    const backupDirectory = join(directory, 'backup')
    mkdirSync(scripts)
    mkdirSync(bin)
    writeFileSync(join(directory, '.env'), 'synthetic-backup-settings\n')
    writeFileSync(join(directory, 'Caddyfile'), 'synthetic-operator-customization\n')
    if (customDomains) {
      writeFileSync(join(directory, 'Caddyfile.custom-domains'), 'synthetic-on-demand')
      writeFileSync(join(directory, 'haproxy.custom-domains.cfg'), 'synthetic-gate')
    }
    const log = `printf '%s\\n' "$command" >> "$CALL_LOG"
`
    const rejectShellOverride = `if [ "\${COMPOSE_FILE+x}" = x ]; then exit 9; fi\n`
    const fail = '[ "$command" != "$FAIL_COMMAND" ] || exit 7\n'
    for (const mode of ['enable', 'disable']) {
      writeFileSync(
        join(scripts, `${mode}-worker.sh`),
        `#!/bin/sh\ncommand=${mode}-worker\n${rejectShellOverride}${log}${fail}`,
        { mode: 0o755 },
      )
    }
    writeFileSync(join(scripts, 'compose-up.sh'), `#!/bin/sh\nexec docker compose up "$@"\n`, {
      mode: 0o755,
    })
    writeFileSync(
      join(bin, 'docker'),
      `#!/bin/sh
command="$*"
case "$command" in
  'compose cp proxy:/data '*) command='compose cp proxy:/data' ;;
  'compose cp proxy:/config '*) command='compose cp proxy:/config' ;;
esac
${rejectShellOverride}${log}case "$command" in
  'compose config --services') printf '%s\\n' app db${hasProxy ? ' proxy' : ''}${enabled ? ' worker' : ''}${customDomains ? ' handshake' : ''} ;;
  'compose stop handshake') ;;
  'compose exec -T db pg_dump -U hourmere -d hourmere -Fc') printf '%s\\n' synthetic-dump ;;
  'compose pull proxy db'|'compose pull db'|'compose stop app'|'compose stop app worker'|'compose stop worker'|'compose stop app proxy'|'compose up -d --build --wait'|'compose up -d --wait'|'compose up -d --wait app db'|'compose up -d --wait --no-deps worker'|'compose up -d --wait --force-recreate --no-deps proxy'|'compose cp proxy:/data'|'compose cp proxy:/config') ;;
  *) exit 1 ;;
esac
${fail}`,
      { mode: 0o755 },
    )
    writeFileSync(
      join(bin, 'git'),
      `#!/bin/sh
command="git $*"
${log}${fail}
if [ "$*" = 'rev-parse HEAD' ]; then printf '%s\\n' synthetic-commit; fi
`,
      { mode: 0o755 },
    )
    writeFileSync(join(bin, 'curl'), `#!/bin/sh\ncommand=health\n${log}${fail}`, { mode: 0o755 })
    writeFileSync(
      join(bin, 'install'),
      `#!/bin/sh
command="install $3"
${log}${fail}exec /usr/bin/install "$@"
`,
      { mode: 0o755 },
    )
    const callLog = join(directory, 'calls')
    const result = await pasteIntoNestedShell(
      // Keep the documented destination inside the owned test directory.
      commands.replace(/^ {2}backup_dir=.*$/m, '  backup_dir="$BACKUP_DIRECTORY" &&'),
      directory,
      {
        PATH: `${bin}:${process.env.PATH}`,
        CALL_LOG: callLog,
        BACKUP_DIRECTORY: backupDirectory,
        COMPOSE_FILE: 'conflicting-shell-selection.yml',
        FAIL_COMMAND: failCommand,
      },
      zshPty,
    )
    const dump = join(backupDirectory, 'hourmere.dump')
    return {
      result,
      calls: existsSync(callLog) ? readFileSync(callLog, 'utf8').trim().split('\n') : [],
      dump: existsSync(dump) ? readFileSync(dump, 'utf8') : undefined,
      caddyfile: existsSync(join(backupDirectory, 'Caddyfile'))
        ? readFileSync(join(backupDirectory, 'Caddyfile'), 'utf8')
        : undefined,
      caddyfileMode: existsSync(join(backupDirectory, 'Caddyfile'))
        ? statSync(join(backupDirectory, 'Caddyfile')).mode & 0o777
        : undefined,
      backupDirectory,
    }
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

describe('documented deployment operations', () => {
  it.each([
    { tag: 'v1.2.3', version: '1.2.3', gitStatus: 0, expectedStatus: 0 },
    { tag: 'v1.2.2', version: '1.2.3', gitStatus: 0, expectedStatus: 1 },
    { tag: '', version: '1.2.3', gitStatus: 128, expectedStatus: 1 },
  ])('checks the image conversion checkout ($tag, git status $gitStatus)', (scenario) => {
    const section = guide.split('To convert an existing image install,')[1]?.split('\n## ')[0]
    if (!section) throw new Error('Missing image conversion section')
    const block = section.match(/```sh\n([\s\S]*?)\n```/)
    const command = block?.[1]
    if (!command || block.index === undefined)
      throw new Error('Image conversion must include a runnable version check')
    // The check must run while HOURMERE_VERSION is still set and before anything is edited,
    // and the prose must tell the operator to stop on failure before any editing step.
    let previous = block.index
    for (const step of [
      'Stop if the check fails',
      'remove only',
      'Unset `HOURMERE_VERSION`',
      'source rebuild',
    ]) {
      const position = section.indexOf(step)
      expect(position, step).toBeGreaterThan(previous)
      previous = position
    }
    // The stub reports its arguments: only the release-tag pattern may satisfy the check.
    const result = spawnSync(
      'sh',
      [
        '-c',
        `git() { printf 'git %s\\n' "$*" >&2; printf '%s\\n' "$CHECKOUT_TAG"; return "$GIT_STATUS"; }\n${command}`,
      ],
      {
        encoding: 'utf8',
        env: {
          ...process.env,
          CHECKOUT_TAG: scenario.tag,
          GIT_STATUS: String(scenario.gitStatus),
          HOURMERE_VERSION: scenario.version,
        },
      },
    )
    const [gitCall, ...messages] = result.stderr.trim().split('\n')
    expect(gitCall).toBe('git describe --tags --exact-match --match v[0-9]*')
    // A failed check must say so where a pasting operator sees it; a passed check stays quiet.
    expect(messages).toEqual(
      scenario.expectedStatus === 0 ? [] : [expect.stringMatching(/^Stop: /)],
    )
    expect(result.status).toBe(scenario.expectedStatus)
  })

  it('requires a root host in every deployment and a portless HTTPS host for bundled Caddy', () => {
    expect(guide).toMatch(
      /Every deployment must serve Hourmere at the root of its own host name,\s+without a path prefix/,
    )
    expect(guide).toMatch(
      /The bundled proxy additionally requires an HTTPS host name without\s+a port/,
    )
  })

  it('mirrors the calendar-reply forwarding example with its whole-mailbox settings page', () => {
    const notifications = readFileSync(
      new URL('../apps/site/src/content/docs/docs/notifications.md', import.meta.url),
      'utf8',
    )
    const example = notifications.match(
      /For example, in \[Zoho Mail[\s\S]*?delivery failures\./,
    )?.[0]
    expect(example).toBeDefined()
    expect(example).toContain('**Settings → Mail Accounts → Forwards**')
    expect(guide.replace(/\s+/g, ' ')).toContain(example?.replace(/\s+/g, ' '))
  })

  it.each(selections)(
    'persists migration and restore settings from $name backups',
    ({ file, worker: enabled }) => {
      expect(updates).toHaveLength(2)
      for (const [index, update] of updates.entries()) {
        const directory = mkdtempSync(join(tmpdir(), 'hourmere-deploy-docs-'))
        try {
          const previous = file
            ? `COMPOSE_PROJECT_NAME=old\nCOMPOSE_FILE=${file}\nAPP_IMAGE=old:tag\nPROXY_SUBNET=old\nPROXY_IP=old\nPROXY_DYNAMIC_RANGE=old\n`
            : ''
          const preserved =
            "BETTER_AUTH_SECRET='synthetic-preserved-value'\nPOSTGRES_PASSWORD='synthetic-password'\n"
          const optIn = file?.includes('custom-domains') ? 'CUSTOM_DOMAINS_ENABLED=true\n' : ''
          writeFileSync(
            join(directory, '.env'),
            `${preserved}DATABASE_URL=unused\n${previous}${optIn}`,
          )
          const result = spawnSync('sh', ['-eu', '-c', update[0]], {
            cwd: directory,
            encoding: 'utf8',
          })
          expect(result.status).toBe(0)
          const text = readFileSync(join(directory, '.env'), 'utf8')
          expect(text.startsWith(preserved)).toBe(true)
          expect(text).not.toMatch(/^DATABASE_URL=/m)
          expect(text.match(/^COMPOSE_PROJECT_NAME=/gm)).toHaveLength(1)
          expect(text).toContain(`COMPOSE_PROJECT_NAME=hourmere${index === 1 ? '-restore' : ''}\n`)
          expect(text.match(/^COMPOSE_FILE=/gm)).toHaveLength(1)
          expect(text).toContain(`COMPOSE_FILE=${base}:${proxy}${enabled ? `:${worker}` : ''}\n`)
          expect(text).toContain(`APP_IMAGE=hourmere:${index === 1 ? 'restore' : 'local'}\n`)
          if (index === 1)
            expect(text.match(/^CUSTOM_DOMAINS_ENABLED=.*$/gm)).toEqual([
              'CUSTOM_DOMAINS_ENABLED=false',
            ])
          const octet = index === 1 ? 64 : 62
          expect(text).toContain(`PROXY_SUBNET=172.30.${octet}.0/28\n`)
          expect(text).toContain(`PROXY_IP=172.30.${octet}.2\n`)
          expect(text).toContain(`PROXY_DYNAMIC_RANGE=172.30.${octet}.8/29\n`)
          expect(statSync(join(directory, '.env')).mode & 0o777).toBe(0o600)
        } finally {
          rmSync(directory, { recursive: true, force: true })
        }
      }
    },
  )

  it('starts only the database before requiring restore-drill isolation', () => {
    const drill = guide.split('To test restoration,')[1]?.split('For actual recovery,')[0]
    if (!drill) throw new Error('Restore drill instructions must exist')
    expect(
      [...drill.matchAll(/^docker compose (?:up|start|run).*$/gm)].map(([line]) => line),
    ).toEqual(['docker compose up -d --wait db'])
    expect(drill).toMatch(
      /Do not start the\s+restored app or\s+workers for a drill until SMTP, provider credentials and outbound webhooks\s+have been isolated/,
    )
    expect(drill).toMatch(
      /For a plain-mode restore, replace the whole line\s+with `COMPOSE_FILE='docker-compose\.yml:docker-compose\.worker\.yml'`/,
    )
    expect(drill).toContain("`COMPOSE_FILE='docker-compose.yml'` otherwise")
    expect(drill).toContain('preserves only the exact\n`docker-compose.worker.yml` filename')
    expect(drill).toContain(
      'does not recognise `./docker-compose.worker.yml` or\n`export COMPOSE_FILE=` forms',
    )
    expect(drill).toMatch(
      /Before running the rewrite, replace those forms with the\s+complete quoted line/,
    )
    expect(drill).toMatch(
      /verify the rewritten selection before starting any app\s+or worker[.:][\s\S]*?compose_services=\$\(docker compose config --services\)[\s\S]*?grep -qx worker/,
    )
  })

  it('builds the app before creating the stopped proxy and restoring its state', () => {
    expect(guide).toContain(`docker compose build
docker compose create proxy
docker compose cp "$backup_dir/caddy-data/." proxy:/data
docker compose cp "$backup_dir/caddy-config/." proxy:/config
compose_services=$(docker compose config --services) &&
docker compose up -d --wait app db &&
if printf '%s\\n' "$compose_services" | grep -qx worker; then
  docker compose up -d --wait --no-deps worker
fi &&
docker compose up -d --wait --force-recreate --no-deps proxy`)
    expect(guide).not.toContain('create --build proxy')
    expect(guide).not.toMatch(/docker compose --project-name hourmere-restore/)
  })

  it('restores operator Caddyfile customizations before any restore container is created', () => {
    const restore = guide.split('To test restoration,')[1]?.split('For actual recovery,')[0]
    expect(restore).toContain('install -m 600 "$backup_dir/Caddyfile" Caddyfile')
    expect(restore?.indexOf('install -m 600 "$backup_dir/Caddyfile" Caddyfile')).toBeLessThan(
      restore?.indexOf('docker compose up -d --wait db') ?? -1,
    )
    expect(restore).toContain('the `/config` volume does not contain this bind-mounted source file')
    expect(restore).toContain('For older\nbackups without a saved `Caddyfile`')
  })

  const separate = guide.split('## Run workers separately\n')[1]?.split('\n### ')[0]
  const readme = readFileSync(
    process.env.HOURMERE_DEPLOY_README ?? fileURLToPath(new URL('../README.md', import.meta.url)),
    'utf8',
  )
  const configuration = readFileSync(
    process.env.HOURMERE_DEPLOY_CONFIGURATION ??
      fileURLToPath(
        new URL('../apps/site/src/content/docs/docs/configuration.md', import.meta.url),
      ),
    'utf8',
  )

  it.each([
    ['README', readme],
    ['self-hosting guide', guide],
  ])('uses the operator example hostname in the %s', (_name, source) => {
    expect(source).not.toMatch(/\bapp\.hourmere\.com\b/)
    const healthCommands = source.match(/curl[^\n]+https:\/\/[^\s]+\/api\/health/g) ?? []
    expect(healthCommands.length).toBeGreaterThan(0)
    for (const command of healthCommands) {
      expect(command).toContain('https://hourmere.example.com/api/health')
    }
  })

  const enableCommands = (source: string | undefined) => verificationCommands(source)
  const upgradeCommands = (title: string) =>
    guide.split(`### ${title} upgrade\n`)[1]?.match(/```sh\n([\s\S]*?)\n```/)?.[1]

  const releasing = readFileSync(
    process.env.HOURMERE_DEPLOY_RELEASING ??
      fileURLToPath(new URL('../docs/releasing.md', import.meta.url)),
    'utf8',
  )

  // Older revisions may lack the helper. Only the staged recovery procedures
  // tested below start app + db directly before restarting the proxy last.
  const proxyRecovery = '-d --wait --force-recreate --no-deps proxy'
  const stagedRecovery = ['-d --wait app db', '-d --wait --no-deps worker', proxyRecovery]
  function directStarts(source: string) {
    const runnable = source
      .replace(/\\\r?\n/g, ' ')
      .replace(/(?:Direct |direct\s+)`docker compose up`(?: bypasses| does not)/g, '')
      .replaceAll('`docker compose up` command runs', '`./scripts/compose-up.sh` command runs')
    return [...runnable.matchAll(/\bdocker[ \t]+compose[ \t]+up\b([^`\n;&|]*)/g)].map(
      (match) => match[1]?.trim() ?? '',
    )
  }

  it.each([
    { name: 'README', source: readme, allowed: [...stagedRecovery, proxyRecovery] },
    {
      name: 'self-hosting guide',
      source: guide,
      allowed: ['-d --wait db', ...stagedRecovery, proxyRecovery, ...stagedRecovery],
    },
    { name: 'configuration guide', source: configuration, allowed: [] },
    { name: 'releasing guide', source: releasing, allowed: [] },
    { name: 'CHANGELOG.md', source: changelog, allowed: [] },
    {
      name: 'data model',
      source: readFileSync(new URL('../docs/data-model.md', import.meta.url), 'utf8'),
      allowed: [],
    },
  ])(
    'never bypasses the helper for full-stack startup or app starts outside recovery in $name',
    ({ source, allowed }) => {
      expect(directStarts(source)).toEqual(allowed)
    },
  )

  it.each(['app', '-d --wait app', '--build app worker', 'db app', '-d --wait app db'])(
    'detects direct app startup in inline and shell instructions with %s',
    (args) => {
      expect(
        directStarts(`Run \`docker compose up ${args}\`.\ndocker compose up ${args} && check`),
      ).toEqual([args, args])
    },
  )

  it('keeps the image upgrade backup and pending release-day handoff on the helper', () => {
    const upgrade = releasing.split('Before changing the version,')[1]?.split('## ')[0]
    expect(upgrade).toContain('host `Caddyfile`')
    expect(upgrade).toContain('`./scripts/compose-up.sh -d --wait`')
    expect(releasing).toContain('[#77](https://github.com/hourmere/hourmere/pull/77)')
    expect(releasing).toContain('[#98](https://github.com/hourmere/hourmere/pull/98)')
    expect(releasing).toContain('must not reintroduce')
  })

  it.each(['Single-container', 'Separate-worker'])(
    'uses the content-hash helper for the %s upgrade',
    (title) => {
      expect(upgradeCommands(title)).toContain('./scripts/compose-up.sh -d --build --wait')
      expect(upgradeCommands(title)).not.toContain('docker compose up ')
    },
  )

  it.each([
    ['README', readme],
    ['self-hosting guide', guide],
  ])('documents Caddyfile verification and older-release recovery in the %s', (_name, source) => {
    expect(source).toContain('sha256sum Caddyfile')
    expect(source).toContain('docker compose exec -T proxy sha256sum /etc/caddy/Caddyfile')
    expect(source).toContain('docker compose up -d --wait --force-recreate --no-deps proxy')
    expect(source).toContain('`shasum -a 256 Caddyfile`')
  })

  const verificationCommands = (section: string | undefined) =>
    [...(section ?? '').matchAll(/```sh\n([\s\S]*?)\n```/g)]
      .map((match) => match[1])
      .find((block) => block?.includes('docker compose config --services'))
  const procedures = [
    {
      name: 'README worker setup',
      commands: enableCommands(readme),
      worker: true,
      helper: 'enable',
    },
    {
      name: 'configuration worker setup',
      commands: enableCommands(configuration),
      worker: true,
      helper: 'enable',
    },
    {
      name: 'self-hosting worker setup',
      commands: enableCommands(separate),
      worker: true,
      helper: 'enable',
    },
    {
      name: 'single-container switch',
      commands: verificationCommands(
        guide.split('### Switch back to a single container\n')[1]?.split('\n## ')[0],
      ),
      worker: false,
      helper: 'disable',
    },
    {
      name: 'webhook n8n setup',
      commands: verificationCommands(
        guide.split('## Private webhook receivers\n')[1]?.split('\n## ')[0],
      ),
      worker: true,
    },
    {
      name: 'restore drill',
      commands: verificationCommands(
        guide.split('To test restoration,')[1]?.split('For actual recovery,')[0],
      ),
      worker: true,
      verificationOnly: true,
    },
    {
      name: 'Single-container',
      commands: upgradeCommands('Single-container'),
      upgrade: true,
      worker: false,
    },
    {
      name: 'Separate-worker',
      commands: upgradeCommands('Separate-worker'),
      upgrade: true,
      worker: true,
      helper: 'enable',
    },
  ]

  const backupCommands = verificationCommands(
    guide.split('## Back up and restore\n')[1]?.split('To test restoration,')[0],
  )
  const guardedProcedures = [...procedures, { name: 'backup', commands: backupCommands }]

  it('executes every guarded shell block as a single subshell', () => {
    const blocks = [readme, configuration, guide].flatMap((source) =>
      [...source.matchAll(/```sh\n([\s\S]*?)\n```/g)]
        .map((match) => match[1])
        .filter((block) => block?.includes('grep -qx') || block?.includes('exit 1'))
        // Recovery blocks have their own executable cases below.
        .filter(
          (block) =>
            !block?.includes('PREVIOUS_BRANCH_OR_TAG') &&
            !block?.includes('docker compose create proxy'),
        ),
    )
    expect(blocks).toHaveLength(guardedProcedures.length)
    expect(guardedProcedures.map(({ commands }) => commands).sort()).toEqual(blocks.sort())
    for (const { name, commands } of guardedProcedures) {
      expect(commands, name).toMatch(/^\(\n(?: {2}[^\n]*\n)+\)$/)
      expect(commands, name).not.toMatch(/^\s*#/m)
      expect(spawnSync('sh', ['-n', '-c', commands ?? '']).status, name).toBe(0)
      expect(commands?.match(/docker compose config --services/g), name).toHaveLength(1)
    }
  })

  describe.each(procedures)(
    '$name commands',
    ({ commands, upgrade, worker: needsWorker, helper, verificationOnly }) => {
      const prefix = [
        ...(upgrade ? ['git fetch --tags', 'git checkout vX.Y.Z'] : []),
        ...(helper ? [`${helper}-worker`] : []),
      ]
      const startup = [
        ...(upgrade
          ? ['compose pull proxy db', `compose stop app${needsWorker ? ' worker' : ''}`]
          : []),
        ...(verificationOnly ? [] : ['compose up -d --build --wait']),
        ...(upgrade ? ['health'] : []),
      ]
      it.for([
        { name: 'missing proxy', proxy: false, failCommand: '', status: 1 },
        {
          name: 'Compose error with expected services',
          proxy: true,
          failCommand: 'compose config --services',
          status: 7,
        },
      ])(
        'keeps $name contained during a non-bracketed zsh PTY paste',
        async ({ proxy, failCommand, status }, context) => {
          if (zshPtySkipReason) context.skip(zshPtySkipReason)
          const { result, calls } = await executePastedCommands(commands, {
            worker: needsWorker,
            proxy,
            failCommand,
            zshPty: true,
          })
          expect(result.stdout, result.stderr).toContain('ZSH_PTY_READY\n')
          expectInteractiveShells(result, status)
          expect(calls).toEqual([...prefix, 'compose config --services'])
        },
      )

      it.for(upgrade ? [false, true] : [])(
        'pastes a plain-mode upgrade with the proxy check deleted (guard passes: %s)',
        async (verified, context) => {
          if (zshPtySkipReason) context.skip(zshPtySkipReason)
          const plain = commands
            ?.replace(
              /^ {2}\{ printf .*grep -qx proxy \|\|\n {4}\{ echo "Proxy service is missing;[^\n]*\n/m,
              '',
            )
            .replace('docker compose pull proxy db', 'docker compose pull db')
          expect(plain).not.toContain('grep -qx proxy')
          const { result, calls } = await executePastedCommands(plain, {
            worker: needsWorker,
            proxy: false,
            failCommand: verified ? '' : 'compose config --services',
            zshPty: true,
          })
          expect(result.stdout, result.stderr).toContain('ZSH_PTY_READY\n')
          expectInteractiveShells(result, verified ? 0 : 7)
          expect(calls).toEqual([
            ...prefix,
            'compose config --services',
            ...(verified ? startup.map((call) => call.replace('pull proxy db', 'pull db')) : []),
          ])
        },
      )

      it.each([
        { worker: true, proxy: true },
        { worker: true, proxy: false },
        { worker: false, proxy: true },
        { worker: false, proxy: false },
      ])('stops before startup when a verification fails (%j)', async ({ worker, proxy }) => {
        const verified = proxy && worker === needsWorker
        const { result, calls } = await executePastedCommands(commands, { worker, proxy })
        expectInteractiveShells(result, verified ? 0 : 1)
        expect(calls).toEqual([
          ...prefix,
          'compose config --services',
          ...(verified ? startup : []),
        ])
        if (!verified)
          expect(result.stdout).toMatch(
            /(?:service|deployment).*?(?:missing|enabled|separate worker)/i,
          )
      })

      it('rejects a Compose error even when it prints the expected services', async () => {
        const { result, calls } = await executePastedCommands(commands, {
          worker: needsWorker,
          proxy: true,
          failCommand: 'compose config --services',
        })
        expectInteractiveShells(result, 7)
        expect(calls).toEqual([...prefix, 'compose config --services'])
      })

      it.each(prefix.filter((call) => !call.startsWith('compose ')))(
        'stops when prerequisite %s fails',
        async (failCommand) => {
          const { result, calls } = await executePastedCommands(commands, {
            worker: needsWorker,
            proxy: true,
            failCommand,
          })
          expectInteractiveShells(result, 7)
          expect(calls).toEqual(prefix.slice(0, prefix.indexOf(failCommand) + 1))
        },
      )

      it.each(upgrade ? startup.slice(0, 2) : [])(
        'stops before startup when %s fails',
        async (failCommand) => {
          const { result, calls } = await executePastedCommands(commands, {
            worker: needsWorker,
            proxy: true,
            failCommand,
          })
          expectInteractiveShells(result, 7)
          expect(calls).toEqual([
            ...prefix,
            'compose config --services',
            ...startup.slice(0, startup.indexOf(failCommand) + 1),
          ])
        },
      )
    },
  )

  const backupCalls = (enabled: boolean) => [
    'compose config --services',
    ...(enabled ? ['compose stop worker'] : []),
    'compose stop app proxy',
    'compose exec -T db pg_dump -U hourmere -d hourmere -Fc',
    'install .env',
    'install Caddyfile',
    'git rev-parse HEAD',
    'compose cp proxy:/data',
    'compose cp proxy:/config',
    'compose up -d --wait',
  ]
  it.each([false, true])(
    'stops an enabled worker before backing up (worker: %s)',
    async (enabled) => {
      const { result, calls, dump, caddyfile, caddyfileMode, backupDirectory } =
        await executePastedCommands(backupCommands, {
          worker: enabled,
          proxy: true,
        })
      expectInteractiveShells(result, 0)
      expect(calls).toEqual(backupCalls(enabled))
      expect(dump).toBe('synthetic-dump\n')
      expect(caddyfile).toBe('synthetic-operator-customization\n')
      expect(caddyfileMode).toBe(0o600)
      expect(result.stdout).toContain(`${backupDirectory}\n`)
    },
  )

  it('drains the custom TLS gate and saves both edge configurations before the dump', async () => {
    const { result, calls } = await executePastedCommands(backupCommands, {
      worker: true,
      proxy: true,
      customDomains: true,
    })
    expectInteractiveShells(result, 0)
    const expected = backupCalls(true)
    expected.splice(
      1,
      0,
      'compose stop handshake',
      'install Caddyfile.custom-domains',
      'install haproxy.custom-domains.cfg',
    )
    expect(calls).toEqual(expected)
  })

  it.each(backupCalls(true))(
    'does not resume the stack after backup prerequisite %s fails',
    async (failCommand) => {
      const { result, calls, backupDirectory } = await executePastedCommands(backupCommands, {
        worker: true,
        proxy: true,
        failCommand,
      })
      expectInteractiveShells(result, 7)
      const expected = backupCalls(true)
      expect(calls).toEqual(expected.slice(0, expected.indexOf(failCommand) + 1))
      expect(result.stdout).not.toContain(`${backupDirectory}\n`)
    },
  )

  it('uses release tags for 1.0 upgrades and isolates pre-1.0 main-tracking notes', () => {
    const upgrade = guide.split('## Upgrade and roll back\n')[1]?.split('\n## ')[0]
    if (!upgrade) throw new Error('Upgrade instructions must exist')
    const [releases, legacy] = upgrade.split('### Upgrading from a pre-1.0 checkout\n')
    expect(releases).toContain('For 1.0 and later, check out the intended release tag')
    expect(releases).toContain('No stable release has been published yet')
    expect(releases).not.toContain('git pull --ff-only')
    for (const title of ['Single-container', 'Separate-worker']) {
      expect(upgradeCommands(title)).toMatch(
        /^\(\n {2}git fetch --tags &&\n {2}git checkout vX\.Y\.Z &&\n/,
      )
    }
    expect(legacy).toContain('replace `git fetch --tags` and')
    expect(legacy).toContain('with `git pull --ff-only`')
    expect(legacy).toContain('0037_conference_pending_timeout.sql')
    expect(legacy).toContain('0038_booking_ical_identity.sql')
    expect(legacy).toContain('do not use a rolling deployment')
    expect(legacy).toContain('packages/db/migrations/0037_conference_pending_timeout.md')
    expect(legacy).toContain('/docs/notifications#identity-and-recipients')
    expect(releases).not.toContain('0037_conference_pending_timeout.sql')
    expect(releases).not.toContain('0038_booking_ical_identity.sql')
  })

  it('records a named rollback target alongside the exact deployed commit', () => {
    const upgrade = guide.split('## Upgrade and roll back\n')[1]?.split('\n## ')[0]
    expect(upgrade).toMatch(/Record the current\s+branch name or tag before upgrading/)
    expect(upgrade).toContain("alongside the backup's saved commit")
    expect(upgrade).toContain('`git branch --show-current`')
    expect(upgrade).toContain('`git describe --tags --exact-match`')
    expect(readme).toContain('record the current branch name or tag')
    expect(upgrade).not.toContain('<previous commit or tag>')
    expect(upgrade).not.toMatch(/Record the current\s+commit or tag/)
    for (const title of ['Single-container', 'Separate-worker']) {
      const section = upgrade?.split(`### ${title} upgrade\n`)[1]?.split('\n### ')[0]
      expect(section, title).toMatch(
        /git checkout vX\.Y\.Z &&[\s\S]*?\n```\n\nIf a guard, `docker compose pull` or `docker compose stop` fails after checkout,\nreturn with `git checkout <previous branch or tag>`/,
      )
    }
  })

  it.each([
    {
      name: 'README',
      source: readme,
      restoreLink: 'https://hourmere.com/docs/self-hosting#back-up-and-restore',
    },
    ...['Single-container', 'Separate-worker'].map((title) => ({
      name: `${title} upgrade`,
      source: guide.split(`### ${title} upgrade\n`)[1]?.split('\n### ')[0],
      restoreLink: '#back-up-and-restore',
    })),
  ])(
    'limits the $name checkout rollback to before new-version startup',
    ({ source, restoreLink }) => {
      const note = source
        ?.match(/(?:A checkout-only rollback|If a guard)[\s\S]*?schema is unsafe\./)?.[0]
        .replaceAll('**', '')
        .replace(/\s+/g, ' ')
      expect(note).toContain('`git checkout <previous branch or tag>`')
      expect(note).toMatch(/a guard, `docker compose pull` or `docker compose stop`.*fails/i)
      expect(note).toMatch(/before (?:the new-version `docker compose up` command runs)/)
      expect(note).toContain(
        `If you need to roll back after attempting that \`up\`, follow [Back up and restore](${restoreLink}) even if startup fails.`,
      )
      expect(note).toContain(
        'A new app or worker may already have applied migrations; old code against the new schema is unsafe.',
      )
    },
  )

  it.each([
    ['README', readme],
    ['self-hosting guide', guide],
  ])('explains startup migrations and earlier migration paths in the %s', (_name, source) => {
    const text = source.replace(/\s+/g, ' ')
    expect(text).toMatch(
      /`AUTO_MIGRATE=true` runs application and pg-boss migrations at process startup for every role \(`all`, `web` and `worker`\), not during `pull` or `stop`/,
    )
    expect(text).toContain('there is no separate migrate service.')
    expect(text).toMatch(
      /separately started new-version worker, `npm run db:migrate` or a custom migration job can migrate earlier; if any has started, use/,
    )
    expect(text).toMatch(/even before this Compose `up`/)
    expect(text).toMatch(/including a partial `stop` failure/)
    expect(text).toMatch(/(?:even if no service was stopped|If no service was stopped)/)
    expect(text).toContain('the running proxy still holds its old inode')
    expect(text).toMatch(/do not add `--build` or pull an application image during this recovery/)
  })

  const rollbackProcedures = [
    { name: 'README', source: readme },
    { name: 'self-hosting guide', source: guide },
  ].map(({ name, source }) => ({
    name,
    commands: [...source.matchAll(/```sh\n([\s\S]*?)\n```/g)]
      .map((match) => match[1])
      .find((block) => block?.includes('git checkout "PREVIOUS_BRANCH_OR_TAG"')),
  }))

  describe.each(rollbackProcedures)('$name pre-start recovery', ({ commands }) => {
    it('chains checkout, Compose selection reset and old-image startup in one subshell', () => {
      expect(commands).toBe(`(
  git checkout "PREVIOUS_BRANCH_OR_TAG" &&
  unset COMPOSE_FILE &&
  compose_services=$(docker compose config --services) &&
  docker compose up -d --wait app db &&
  if printf '%s\\n' "$compose_services" | grep -qx worker; then
    docker compose up -d --wait --no-deps worker
  fi &&
  docker compose up -d --wait --force-recreate --no-deps proxy
)`)
    })

    it.for([false, true])(
      'restarts the old stack after checkout (zsh PTY: %s)',
      async (zshPty, context) => {
        if (zshPty && zshPtySkipReason) context.skip(zshPtySkipReason)
        const { result, calls } = await executePastedCommands(commands, {
          worker: true,
          proxy: true,
          zshPty,
        })
        expectInteractiveShells(result, 0)
        expect(calls).toEqual([
          'git checkout PREVIOUS_BRANCH_OR_TAG',
          'compose config --services',
          'compose up -d --wait app db',
          'compose up -d --wait --no-deps worker',
          'compose up -d --wait --force-recreate --no-deps proxy',
        ])
      },
    )

    it.each([false, true])(
      'starts only selected roles and recreates the proxy once (worker: %s)',
      async (worker) => {
        const { result, calls } = await executePastedCommands(commands, { worker, proxy: true })
        expectInteractiveShells(result, 0)
        expect(calls).toEqual([
          'git checkout PREVIOUS_BRANCH_OR_TAG',
          'compose config --services',
          'compose up -d --wait app db',
          ...(worker ? ['compose up -d --wait --no-deps worker'] : []),
          'compose up -d --wait --force-recreate --no-deps proxy',
        ])
      },
    )

    it.each([
      'compose config --services',
      'compose up -d --wait app db',
      'compose up -d --wait --no-deps worker',
    ])('stops recovery after %s fails', async (failCommand) => {
      const { result, calls } = await executePastedCommands(commands, {
        worker: true,
        proxy: true,
        failCommand,
      })
      expectInteractiveShells(result, 7)
      expect(calls.at(-1)).toBe(failCommand)
      expect(calls).not.toContain('compose up -d --wait --force-recreate --no-deps proxy')
    })

    it.for([false, true])(
      'contains a failed checkout without startup (zsh PTY: %s)',
      async (zshPty, context) => {
        if (zshPty && zshPtySkipReason) context.skip(zshPtySkipReason)
        const { result, calls } = await executePastedCommands(commands, {
          worker: true,
          proxy: true,
          failCommand: 'git checkout PREVIOUS_BRANCH_OR_TAG',
          zshPty,
        })
        expectInteractiveShells(result, 7)
        expect(calls).toEqual(['git checkout PREVIOUS_BRANCH_OR_TAG'])
      },
    )
  })

  it('returns detached pre-1.0 main-tracking rollbacks to main before a later pull', () => {
    const legacy = guide.split('### Upgrading from a pre-1.0 checkout\n')[1]
    expect(legacy).toMatch(
      /backup's saved commit identifies the exact pre-upgrade\s+revision: `git pull` advances `main`, so its branch name alone does not undo the update/,
    )
    expect(legacy).toContain(
      'Apply the same checkout-only limit above; otherwise use backup/restore.',
    )
    expect(readme).toMatch(
      /backup's saved commit identifies\s+the exact pre-upgrade revision: `git pull` advances `main`, so its branch name alone does\s+not undo the update/,
    )
    expect(legacy).toMatch(
      /If rollback leaves\s+this `main`-tracking checkout detached, run `git switch main` before the next upgrade so\s+`git pull --ff-only` works/,
    )
    expect(readme).toMatch(
      /If rollback leaves a pre-1\.0 `main`-tracking checkout detached, run\s+`git switch main` before the next upgrade so `git pull --ff-only` works/,
    )
  })

  it.each([
    ['README', readme],
    [
      'separate-worker upgrade',
      guide.split('### Separate-worker upgrade\n')[1]?.split('\n### ')[0],
    ],
  ])('explains how to revert the private worker selection in the %s', (_name, source) => {
    expect(source?.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')).toContain(
      "Git does not undo `enable-worker.sh`'s private `.env` edit.",
    )
    expect(source).toMatch(
      /Before checking out the prior\s+revision, restore only the pre-upgrade `COMPOSE_FILE` assignment from the saved private\s+`\.env` \(remove the assignment if it was absent\), preserving the proxy\/custom overlays\s+and other current settings/,
    )
  })

  it('migrates tracked worker edits before changing revisions and explains orphaned old images', () => {
    const upgrade = guide.split('## Upgrade and roll back\n')[1]?.split('\n## ')[0]
    if (!upgrade) throw new Error('Upgrade instructions must exist')
    expect(upgrade).toContain('tracked edits make `git pull --ff-only` refuse the upgrade')
    expect(upgrade).toMatch(
      /replace or add the\s+complete `COMPOSE_FILE` line in `\.env` before restoring the tracked file[\s\S]*?git restore docker-compose\.yml/,
    )
    for (const source of [upgrade, changelog]) {
      expect(source).toContain('./scripts/enable-worker.sh')
      expect(source).toContain("COMPOSE_FILE='docker-compose.yml:docker-compose.worker.yml'")
      expect(source).toContain(
        "COMPOSE_FILE='docker-compose.yml:docker-compose.proxy.yml:docker-compose.worker.yml'",
      )
      expect(source).toMatch(
        /(?:Keep|keep) (?:any additional )?custom overlays (?:within|inside) the quotes/,
      )
      expect(source).toMatch(
        /(?:docker compose config --services|printf '%s\\n' "\$compose_services") \| grep -qx worker/,
      )
      expect(source).toMatch(
        /Restoring\s+(?:the Compose file\s+)?without selecting (?:the (?:worker )?)?overlay/,
      )
      expect(source).toMatch(/old worker\s+container orphaned\s+on the old\s+image/)
      expect(source).toMatch(/app (?:may remain|possibly) web-only/)
    }
    expect(changelog).toMatch(/restore the tracked\s+Compose file and pull/)
  })

  it('removes the worker container before deselecting its overlay', () => {
    const single = guide.split('### Switch back to a single container\n')[1]?.split('\n## ')[0]
    if (!single) throw new Error('Single-container switch instructions must exist')
    expect(single).toMatch(
      /while the overlay is still selected:[\s\S]*?docker compose rm -sf worker[\s\S]*?Then deselect the overlay with the helper:[\s\S]*?\.\/scripts\/disable-worker\.sh/,
    )
    expect(single).toContain('Remove any old `HOURMERE_ROLE=web`')
    expect(single).toContain('./scripts/compose-up.sh -d --build --wait')
    expect(single).toContain('default `all` role')
    const command = single.match(/```sh\n([^`]*docker compose rm[^`]*)\n```/)?.[1]
    const directory = mkdtempSync(join(tmpdir(), 'hourmere-single-container-docs-'))
    try {
      writeFileSync(
        join(directory, 'docker'),
        `#!/bin/sh\n[ "\${COMPOSE_FILE+x}" != x ] || exit 9\nprintf "%s\\n" "$*" > "$CALL_LOG"\n`,
        { mode: 0o755 },
      )
      const callLog = join(directory, 'calls')
      const result = spawnSync('sh', ['-eu', '-c', command ?? 'exit 1'], {
        cwd: directory,
        encoding: 'utf8',
        env: {
          PATH: `${directory}:${process.env.PATH}`,
          CALL_LOG: callLog,
          COMPOSE_FILE: 'conflicting-shell-selection.yml',
        },
      })
      expect(result.status).toBe(0)
      expect(readFileSync(callLog, 'utf8')).toBe('compose rm -sf worker\n')
    } finally {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it.each([
    ['site', guide],
    ['repository', readFileSync(new URL('../docs/self-hosting.md', import.meta.url), 'utf8')],
  ])('stops the %s replay procedure if the isolated migration fails', (_, source) => {
    const commands = source
      .split('## Replay deletion exclusions')[1]
      ?.match(/```sh\n([\s\S]*?)\n```/)?.[1]
    if (!commands) throw new Error('Missing deletion replay commands')
    // A pasted block must stop even in an interactive shell without errexit.
    const result = spawnSync(
      'sh',
      [
        '-c',
        `docker() {
  printf '%s\\n' "$*"
  [ -z "$COMPOSE_FILE$COMPOSE_PROJECT_NAME$APP_IMAGE" ] || return 9
  return 7
}
${commands}`,
      ],
      {
        encoding: 'utf8',
        env: { COMPOSE_FILE: 'live.yml', COMPOSE_PROJECT_NAME: 'live', APP_IMAGE: 'live:latest' },
      },
    )
    expect(result.stdout.trim()).toBe('compose run --rm --no-deps app npm run db:migrate')
    expect(result.status).toBe(7)
  })

  it.each([
    {
      name: 'backup failure recovery',
      section: guide.split('If backup fails')[1]?.split('Set `backup_dir`')[0],
      calls: ['compose-up -d --wait'],
    },
    {
      name: 'restore drill database start',
      section: guide.split('To test restoration,')[1]?.split('The separate `APP_IMAGE`')[0],
      calls: [
        'compose up -d --wait db',
        'compose exec -T db pg_restore -U hourmere -d hourmere --exit-on-error --single-transaction',
        'compose exec -T db psql -U hourmere -d hourmere -Atc SELECT count(*) FROM auth."user";',
      ],
      databaseOnly: true,
    },
    {
      name: 'offline deletion replay before restart',
      section: guide.split('For actual recovery,')[1]?.split('## Upgrade and roll back')[0],
      calls: [
        'compose run --rm --no-deps app npm run db:migrate',
        'compose run --rm --no-deps app node apps/server/src/deletion-replay-cli.ts',
      ],
    },
    {
      name: 'actual recovery',
      section: guide
        .split('### Restart after verification')[1]
        ?.split('## Upgrade and roll back')[0],
      calls: [
        'compose build',
        'compose create proxy',
        'compose cp BACKUP/caddy-data/. proxy:/data',
        'compose cp BACKUP/caddy-config/. proxy:/config',
        'compose config --services',
        'compose up -d --wait app db',
        'compose up -d --wait --force-recreate --no-deps proxy',
      ],
    },
    {
      name: 'actual recovery with separate worker',
      section: guide
        .split('### Restart after verification')[1]
        ?.split('## Upgrade and roll back')[0],
      workerSelected: true,
      calls: [
        'compose build',
        'compose create proxy',
        'compose cp BACKUP/caddy-data/. proxy:/data',
        'compose cp BACKUP/caddy-config/. proxy:/config',
        'compose config --services',
        'compose up -d --wait app db',
        'compose up -d --wait --no-deps worker',
        'compose up -d --wait --force-recreate --no-deps proxy',
      ],
    },
  ])(
    'reads .env for standalone $name commands',
    ({ section, calls, databaseOnly, workerSelected }) => {
      const block = section?.match(/```sh\n([\s\S]*?)\n```/)?.[1]
      if (!block) throw new Error('Standalone Compose instructions must exist')
      // The drill's checkout and .env preparation are covered above; run its database
      // commands after the documented reset of an inherited Compose selection.
      const commands = databaseOnly ? block.split('mv "$env_update" .env\n')[1] : block
      if (!commands) throw new Error('Database commands must follow restore configuration')
      const directory = mkdtempSync(join(tmpdir(), 'hourmere-standalone-docs-'))
      try {
        writeFileSync(join(directory, 'hourmere.dump'), 'synthetic-dump\n')
        mkdirSync(join(directory, 'scripts'))
        writeFileSync(
          join(directory, 'scripts', 'compose-up.sh'),
          `#!/bin/sh\n[ "\${COMPOSE_FILE+x}" != x ] || exit 9\nprintf "%s\\n" "compose-up $*" >> "$CALL_LOG"\n`,
          { mode: 0o755 },
        )
        writeFileSync(
          join(directory, 'docker'),
          `#!/bin/sh\n[ "\${COMPOSE_FILE+x}" != x ] || exit 9\nprintf "%s\\n" "$*" >> "$CALL_LOG"\nif [ "$*" = 'compose config --services' ]; then printf '%s\\n' app db proxy${workerSelected ? ' worker' : ''}; fi\n`,
          { mode: 0o755 },
        )
        const callLog = join(directory, 'calls')
        const result = spawnSync('sh', ['-eu', '-c', commands], {
          cwd: directory,
          encoding: 'utf8',
          env: {
            PATH: `${directory}:${process.env.PATH}`,
            CALL_LOG: callLog,
            COMPOSE_FILE: 'conflicting-shell-selection.yml',
            backup_dir: directory,
          },
        })
        expect(result.status, result.stderr).toBe(0)
        expect(
          readFileSync(callLog, 'utf8').replaceAll(directory, 'BACKUP').trim().split('\n'),
        ).toEqual(calls)
      } finally {
        rmSync(directory, { recursive: true, force: true })
      }
    },
  )

  it('explains inspection and an incomplete backup before resuming a failed backup', () => {
    const recovery = guide.split('If backup fails')[1]?.split('Set `backup_dir`')[0]
    expect(recovery).toMatch(
      /services remain stopped[\s\S]*Inspect the failed command and partial backup/,
    )
    expect(recovery).toContain('Treat the partial backup as incomplete')
    expect(guide).not.toContain('Continue to `up` only if')
  })
})
