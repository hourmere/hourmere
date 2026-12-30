// Explicit Docker opt-in: node scripts/custom-domain-edge.integration.ts
// Requires the cached Compose images and npm ci. No published ports or external networks.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { randomInt } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const dir = mkdtempSync(join(tmpdir(), 'hourmere-edge-'))
const project = basename(dir).toLowerCase()
const subnet = `10.${randomInt(64, 200)}.${randomInt(1, 255)}`
const files = [
  'docker-compose.yml',
  'docker-compose.proxy.yml',
  'docker-compose.custom-domains.yml',
]
const env = {
  PATH: process.env.PATH,
  HOME: process.env.HOME,
  DOCKER_HOST: process.env.DOCKER_HOST,
  DOCKER_CONTEXT: process.env.DOCKER_CONTEXT,
  COMPOSE_PROJECT_NAME: project,
  COMPOSE_FILE: [...files, 'fixture.yml'].join(':'),
  PUBLIC_URL: 'https://Main.Edge.Test',
  PROXY_SUBNET: `${subnet}.0/28`,
  HANDSHAKE_SUBNET: `${subnet}.16/29`,
  HANDSHAKE_IP: `${subnet}.18`,
  HANDSHAKE_CADDY_IP: `${subnet}.19`,
  PROXY_IP: `${subnet}.2`,
  PROXY_DYNAMIC_RANGE: `${subnet}.8/29`,
  CUSTOM_DOMAINS_ASK_ADDRESS: `${subnet}.3`,
  POSTGRES_PASSWORD: 'unused',
  BETTER_AUTH_SECRET: 'unused',
}
function run(args: string[], input?: string) {
  const result = spawnSync(args[0] ?? '', args.slice(1), {
    cwd: dir,
    env,
    encoding: 'utf8',
    input,
    timeout: 45000,
  })
  assert.equal(result.status, 0, `${args.join(' ')}: ${result.error ?? result.stderr}`)
  return result.stdout.trim()
}
const compose = (...args: string[]) => run(['docker', 'compose', ...args])
const fixture = '/fixture/scripts/custom-domain-edge-fixture.ts'
let started = false
try {
  mkdirSync(join(dir, 'scripts'))
  for (const file of [...files, 'Caddyfile', 'haproxy.custom-domains.cfg', 'scripts/compose-up.sh'])
    copyFileSync(join(root, file), join(dir, file))
  const source = readFileSync(join(root, 'Caddyfile.custom-domains'), 'utf8')
  const issuer = 'https://acme-v02.api.letsencrypt.org/directory'
  // The default maintenance interval would put a short-lived test leaf
  // immediately into CertMagic's emergency renewal window.
  const fake = source
    .replace('auto_https disable_redirects', 'renew_interval 1s\n\tauto_https disable_redirects')
    .replace('{$PUBLIC_URL} {', '{$PUBLIC_URL} {\n\ttls internal')
    .replace(`issuer acme ${issuer}`, 'issuer internal {\n\t\t\tlifetime 24s\n\t\t}')
  assert(!fake.includes('issuer acme') && fake.includes('tls internal'))
  writeFileSync(join(dir, 'Caddyfile.custom-domains'), fake)
  writeFileSync(
    join(dir, 'fixture.yml'),
    `
services:
  app:
    image: node:26-slim
    depends_on: !reset {}
    command: [node, ${fixture}, serve]
    restart: "no"
    stop_grace_period: 1s
    volumes:
      - "${root}apps/server/src:/fixture/apps/server/src:ro"
      - "${root}packages:/fixture/packages:ro"
      - "${root}node_modules:/fixture/node_modules:ro"
      - "${root}scripts/custom-domain-edge-fixture.ts:${fixture}:ro"
    healthcheck:
      test: ["CMD", "node", "-e", "fetch('http://127.0.0.1:3000/api/health')"]
      interval: 1s
      retries: 5
  handshake:
    ports: !reset []
    restart: "no"
    networks:
      outside:
  proxy:
    restart: "no"
    healthcheck:
      test: ["CMD", "wget", "-qO-", "http://127.0.0.1:2019/config/"]
      interval: 1s
      retries: 5
  client:
    image: node:26-slim
    command: [node, -e, "setInterval(() => {}, 10000)"]
    healthcheck:
      test: ["CMD", "true"]
      interval: 1s
    stop_grace_period: 1s
    networks: [outside]
    volumes:
      - "${root}scripts/custom-domain-edge-fixture.ts:${fixture}:ro"
networks:
  handoff:
    internal: true
  ingress:
    internal: true
  default:
    internal: true
  outside:
    internal: true
`,
  )
  const { services, networks } = JSON.parse(compose('config', '--format', 'json'))
  for (const network of Object.values(networks)) assert((network as { internal: boolean }).internal)
  for (const service of [services.app, services.proxy, services.handshake, services.client])
    assert(!service.ports?.length)
  // Validate the unmodified production file in a networkless container. Never run it.
  const adapt = (input: string) =>
    JSON.parse(
      run(
        [
          'docker',
          'run',
          '--rm',
          '--network',
          'none',
          '--pull',
          'never',
          '-i',
          '-e',
          `PUBLIC_URL=${env.PUBLIC_URL}`,
          services.proxy.image,
          'caddy',
          'adapt',
          '--adapter',
          'caddyfile',
          '--config',
          '/dev/stdin',
          '--validate',
        ],
        input,
      ),
    ).apps
  const production = adapt(source)
  assert.deepEqual(production.tls.automation, {
    policies: [
      { subjects: ['main.edge.test'] },
      { issuers: [{ ca: issuer, module: 'acme' }], on_demand: true },
    ],
    on_demand: { permission: { module: 'http', endpoint: 'http://app:9081/internal/tls/ask' } },
  })
  assert.equal(production.http.servers.srv0.strict_sni_host, true)
  assert.deepEqual(production.http.servers.srv0.protocols, ['h1', 'h2'])
  assert.deepEqual(production.http.servers.srv0.listen, [':443'])
  assert.deepEqual(
    adapt(fake).tls.automation.policies.map((p: { issuers: { module: string }[] }) =>
      p.issuers.map((i) => i.module),
    ),
    [['internal'], ['internal']],
  )
  started = true
  const up = (...args: string[]) =>
    run(['sh', 'scripts/compose-up.sh', '-d', '--no-build', '--pull', 'never', '--wait', ...args])
  up('app', 'proxy', 'handshake', 'client')
  const ca = compose('exec', '-T', 'proxy', 'cat', '/data/caddy/pki/authorities/local/root.crt')
  const check = (...args: string[]) =>
    run(['docker', 'compose', 'exec', '-T', 'client', 'node', fixture, ...args], ca)
  run(['docker', 'compose', 'exec', '-T', 'app', 'node', fixture, 'probe'], ca)
  const serial = check('issue')
  const checkLogs = () => {
    const logs = compose('logs', '--no-color', 'proxy', 'handshake')
    assert(
      !/private-|customer\.org|\/internal\/tls\/ask|must-not-escape|main-only/.test(logs),
      'sensitive edge log',
    )
    return logs
  }
  assert(checkLogs().includes('REDACTED'), 'expected redacted upstream failure')
  assert.match(compose('logs', 'app'), /refused/)
  assert.match(compose('logs', 'app'), /allowed/)
  up('--force-recreate', '--no-deps', 'proxy')
  check('cold', serial)
  // Simulate the application denying all further approvals. A warm certificate
  // may still serve a safe redirect, but HTTP and a cold handshake must fail.
  compose('exec', '-T', 'app', 'touch', '/tmp/retired')
  check('cached')
  up('--force-recreate', '--no-deps', 'proxy')
  const refusals = () => compose('logs', 'app').match(/refused/g)?.length ?? 0
  const prior = refusals()
  check('retired')
  assert(refusals() > prior)
  checkLogs()
  console.log(
    'PASS: adapted policies, private ask, TLS issuance/denial, main health, forwarding, SNI, HTTP upgrades, redaction, cold load, renewal and retirement',
  )
} finally {
  try {
    if (started) {
      compose('rm', '-f', '-s', 'client', 'handshake', 'proxy', 'app')
      for (const [kind, names] of [
        ['network', ['default', 'ingress', 'handoff', 'outside']],
        ['volume', ['caddy-data', 'caddy-config', 'db-data']],
      ] as const) {
        for (const suffix of names) {
          const name = `${project}_${suffix}`
          const owned = run([
            'docker',
            kind,
            'ls',
            '--filter',
            `label=com.docker.compose.project=${project}`,
            '--format',
            '{{.Name}}',
          ]).split('\n')
          if (owned.includes(name)) run(['docker', kind, 'rm', name])
        }
      }
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}
