import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const source = readFileSync(new URL('./compose-up.sh', import.meta.url), 'utf8')
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')
const hasCompose = spawnSync('docker', ['compose', 'version']).status === 0

function verifyFreshDigest(script = source) {
  const directory = mkdtempSync(join(tmpdir(), 'hourmere-compose-up-'))
  try {
    mkdirSync(join(directory, 'scripts'))
    mkdirSync(join(directory, 'bin'))
    writeFileSync(join(directory, 'scripts/compose-up.sh'), script)
    writeFileSync(
      join(directory, 'bin/docker'),
      `#!/bin/sh\nprintf '%s\\n' "$CADDYFILE_SHA256" "$CUSTOM_DOMAINS_CADDYFILE_SHA256" "$PWD" "$@"\nexit "\${COMPOSE_EXIT:-0}"\n`,
      { mode: 0o755 },
    )
    const run = (status = 0) =>
      spawnSync('/bin/sh', [join(directory, 'scripts/compose-up.sh'), '-d', '--build', '--wait'], {
        cwd: tmpdir(),
        encoding: 'utf8',
        env: {
          PATH: `${join(directory, 'bin')}:${process.env.PATH}`,
          CADDYFILE_SHA256: 'stale-inherited-digest',
          CUSTOM_DOMAINS_CADDYFILE_SHA256: 'stale-custom-digest',
          COMPOSE_EXIT: String(status),
        },
      })
    const file = join(directory, 'Caddyfile')
    for (const [index, contents] of [
      'original custom configuration\n',
      'checked-out revision\n',
      'in-place operator edit\n',
      'original custom configuration\n',
    ].entries()) {
      if (index === 1) {
        writeFileSync(join(directory, 'next'), contents)
        renameSync(join(directory, 'next'), file)
      } else writeFileSync(file, contents)
      if (index > 0) writeFileSync(`${file}.custom-domains`, `opt-in ${contents}`)
      const result = run()
      expect(result.status, result.stderr).toBe(0)
      expect(result.stdout.trim().split('\n')).toEqual([
        sha256(contents),
        index === 0 ? '' : sha256(`opt-in ${contents}`),
        directory,
        'compose',
        'up',
        '-d',
        '--build',
        '--wait',
      ])
    }
    expect(run(7).status).toBe(7)
    rmSync(file)
    const missing = run()
    expect(missing.status).not.toBe(0)
    expect(missing.stdout).toBe('')
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

describe('Compose start helper', () => {
  it('hashes checked-out and customized content afresh, forwards arguments and propagates failures', () =>
    verifyFreshDigest())

  it('detects stale hashing or a dropped digest export in source copies', () => {
    for (const mutant of [
      source.replace('$(caddyfile_digest Caddyfile)', 'a'.repeat(64)),
      source.replace('export CADDYFILE_SHA256', 'unset CADDYFILE_SHA256'),
    ]) {
      expect(mutant).not.toBe(source)
      expect(() => verifyFreshDigest(mutant)).toThrow(
        expect.objectContaining({ name: 'AssertionError' }),
      )
    }
    verifyFreshDigest()
  })

  it.skipIf(!hasCompose)(
    'pairs the digest with the selected mount across edits and rollback',
    () => {
      const directory = realpathSync(mkdtempSync(join(tmpdir(), 'hourmere-compose-digest-')))
      try {
        const standard = 'docker-compose.yml:docker-compose.proxy.yml'
        const custom = `${standard}:docker-compose.custom-domains.yml`
        mkdirSync(join(directory, 'scripts'))
        for (const file of [...custom.split(':'), 'scripts/compose-up.sh']) {
          copyFileSync(new URL(`../${file}`, import.meta.url), join(directory, file))
        }
        writeFileSync(
          join(directory, '.env'),
          [
            `COMPOSE_FILE='${custom}'`,
            'POSTGRES_PASSWORD=synthetic',
            'BETTER_AUTH_SECRET=synthetic',
            'PUBLIC_URL=https://main.example.test',
            'CUSTOM_DOMAINS_ENABLED=true',
            'CUSTOM_DOMAINS_TARGET=ingress.example.test',
            'CUSTOM_DOMAINS_RESOLVERS=192.0.2.1,192.0.2.2',
            'CUSTOM_DOMAINS_INGRESS_IPS=192.0.2.3',
            'CUSTOM_DOMAINS_CADDYFILE_SHA256=stale',
          ].join('\n'),
        )
        // Exercise real Compose interpolation and merge semantics without starting a container.
        writeFileSync(
          join(directory, 'docker'),
          '#!/bin/sh\nPATH="$ORIGINAL_PATH" exec docker compose config --format json\n',
          { mode: 0o755 },
        )
        const check = (filename: string, override?: string) => {
          const result = spawnSync('sh', ['scripts/compose-up.sh'], {
            cwd: directory,
            encoding: 'utf8',
            env: {
              HOME: process.env.HOME,
              PATH: `${directory}:${process.env.PATH}`,
              ORIGINAL_PATH: process.env.PATH,
              COMPOSE_FILE: override,
            },
          })
          expect(result.status, 'Compose config must render').toBe(0)
          const { proxy, handshake } = JSON.parse(result.stdout).services
          if (handshake)
            expect(handshake.labels['io.hourmere.handshake-sha256']).toBe(
              sha256(readFileSync(join(directory, 'haproxy.custom-domains.cfg'), 'utf8')),
            )
          const path = join(directory, filename)
          expect(proxy.volumes).toContainEqual(
            expect.objectContaining({
              source: path,
              target: '/etc/caddy/Caddyfile',
              read_only: true,
            }),
          )
          expect(proxy.labels['io.hourmere.caddyfile-sha256']).toBe(
            sha256(readFileSync(path, 'utf8')),
          )
        }
        writeFileSync(join(directory, 'Caddyfile'), 'single host')
        const optedIn = 'Caddyfile.custom-domains'
        writeFileSync(join(directory, optedIn), 'opt in')
        writeFileSync(join(directory, 'haproxy.custom-domains.cfg'), 'before')
        check(optedIn)
        writeFileSync(join(directory, 'replacement'), 'new revision')
        writeFileSync(join(directory, 'haproxy.custom-domains.cfg'), 'after')
        renameSync(join(directory, 'replacement'), join(directory, optedIn))
        check(optedIn)
        check('Caddyfile', standard)
      } finally {
        rmSync(directory, { recursive: true, force: true })
      }
    },
  )
})
