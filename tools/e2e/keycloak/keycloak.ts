import { execFile } from 'node:child_process'
import { randomBytes, randomInt, randomUUID } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import type { RequestListener } from 'node:http'
import { createServer, get, request } from 'node:https'
import { createServer as createNetServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { text } from 'node:stream/consumers'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { resolveSamlProviderInput } from '../../../apps/server/src/sso-saml-configuration.ts'
import realm from './realm.json' with { type: 'json' }
import {
  createScimRealm,
  type KeycloakAdminOptions,
  type KeycloakResourceCreator,
  prepareScimPlugin,
} from './scim-plugin.ts'

const KEYCLOAK_IMAGE =
  'quay.io/keycloak/keycloak:26.8.2@sha256:7e66a96e4739239070aeaf72e4c5decf0f7f682cfc725b9f7ea2b336eaba38b3'

const run = promisify(execFile)
const ownerLabel = 'com.hourmere.e2e.keycloak-owner'
const containerId = /^[a-f0-9]{64}$/
const adminClientId = 'fixture-admin'
const documentSigning = 'saml.server.signature'
const assertionSigning = 'saml.assertion.signature'
const requestTimeoutMs = 10_000
const retryDelaysMs = [100, 200]

function persona(users: typeof realm.users, name: string) {
  const user = users.find((entry) => entry.username === name)
  if (!user) throw new Error(`The Keycloak realm is missing the ${name} persona`)
  return { subject: user.id, username: user.username, email: user.email }
}

async function command(program: string, action: string, args: string[], timeout = 15_000) {
  try {
    return (await run(program, args, { timeout })).stdout.trim()
  } catch {
    // Child-process errors carry command arguments and stderr. Keep both out of test output.
    throw new Error(`Unable to ${action}`)
  }
}

function discoveryStatus(issuer: string, ca: string): Promise<string> {
  return new Promise((resolve) => {
    const request = get(
      `${issuer}/.well-known/openid-configuration`,
      { ca, signal: AbortSignal.timeout(1000) },
      (response) => {
        let body = ''
        response.setEncoding('utf8')
        response.on('data', (chunk: string) => {
          body += chunk
        })
        response.once('error', () => resolve('response interrupted'))
        response.once('end', () => {
          if (response.statusCode !== 200) return resolve(`HTTP ${response.statusCode}`)
          try {
            resolve(JSON.parse(body).issuer === issuer ? 'ready' : 'issuer did not match')
          } catch {
            resolve('invalid discovery response')
          }
        })
      },
    )
    request.once('error', () => resolve('HTTPS connection unavailable'))
  })
}

/** Whether nothing on the host is bound to this loopback port right now. */
function loopbackPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const probe = createNetServer()
    probe.once('error', () => resolve(false))
    probe.listen(port, '127.0.0.1', () => probe.close(() => resolve(true)))
  })
}

/**
 * Reserve a loopback port for a container that shares the host network. The port comes from
 * below the kernel's ephemeral range: a port the kernel hands out (listen(0)) can be taken as the
 * source port of an outgoing connection from Chrome, PostgreSQL clients or the app during the
 * seconds before Keycloak binds it, and Keycloak then exits at start.
 */
async function freeLoopbackPort(): Promise<{ port: number; release: () => Promise<void> }> {
  const range = await readFile('/proc/sys/net/ipv4/ip_local_port_range', 'utf8').catch(() => '')
  const ephemeralLow = Number(/^\s*(\d+)/.exec(range)?.[1] ?? 32768)
  const high = Math.min(ephemeralLow, 32768)
  const low = 10_000
  if (high - low < 1000) throw new Error('The ephemeral port range leaves no room for Keycloak')
  // The probe leaves the port unbound for the seconds the JVM takes to start. An exclusive
  // claim file keeps every other worker and shard on this host off it until the container
  // is removed.
  const claims = join(tmpdir(), 'hourmere-e2e-keycloak-ports')
  await mkdir(claims, { recursive: true })
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const port = randomInt(low, high)
    const claim = join(claims, String(port))
    const release = () => rm(claim, { force: true })
    // A killed worker cannot release its claim.
    const age = await stat(claim).then(
      (entry) => Date.now() - entry.mtimeMs,
      () => 0,
    )
    if (age > 600_000) await release()
    const claimed = await writeFile(claim, '', { flag: 'wx' }).then(
      () => true,
      () => false,
    )
    if (!claimed) continue
    if (await loopbackPortFree(port)) return { port, release }
    await release()
  }
  throw new Error('Unable to reserve a loopback port')
}

interface KeycloakRequestOptions extends KeycloakAdminOptions {
  authorization?: string
  retryConnection?: boolean
}

class KeycloakHttpError extends Error {
  readonly status: number | undefined

  constructor(action: string, status: number | undefined) {
    super(`Unable to ${action} (HTTP ${status})`)
    this.status = status
  }
}

class KeycloakConnectionError extends Error {
  readonly code: string
  readonly errno: number | undefined

  constructor(error: NodeJS.ErrnoException) {
    super('Keycloak HTTPS request failed')
    this.code =
      error.code && /^[A-Z][A-Z0-9_]{1,60}$/.test(error.code)
        ? error.code
        : error.message === 'socket hang up'
          ? 'ECONNRESET'
          : 'unknown error code'
    this.errno = Number.isInteger(error.errno) ? error.errno : undefined
  }
}

async function withKeycloakRequestBudget<T>(
  action: string,
  operation: (signal: AbortSignal, attempt: number) => Promise<T>,
  backoff: readonly number[] = [],
): Promise<T> {
  const start = performance.now()
  const signal = AbortSignal.timeout(requestTimeoutMs)
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await operation(signal, attempt)
    } catch (error) {
      if (!(error instanceof KeycloakConnectionError)) throw error
      const wait = backoff[attempt - 1]
      if (
        (error.code === 'ECONNRESET' || error.code === 'ECONNREFUSED') &&
        wait !== undefined &&
        performance.now() - start + wait < requestTimeoutMs
      ) {
        await delay(wait)
        if (!signal.aborted) continue
      }
      const errno = error.errno === undefined ? '' : `, errno ${error.errno}`
      throw new Error(
        `Unable to ${action} (${error.code}${errno}, attempt ${attempt}/${backoff.length + 1}, elapsed ${Math.round(performance.now() - start)}ms)`,
      )
    }
  }
}

function sendKeycloakRequest(
  url: string,
  ca: string,
  signal: AbortSignal,
  {
    action,
    expectedStatus,
    method,
    authorization,
    contentType,
    body,
    readLocation,
  }: KeycloakRequestOptions,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const failed = (error: NodeJS.ErrnoException) => reject(new KeycloakConnectionError(error))
    // All URLs are built from the owned loopback origin and TLS pins that container's CA.
    // Keep raw request errors and all response data out of failures.
    const req = request(
      url,
      {
        ca,
        method,
        signal,
        headers: {
          ...(authorization && { authorization }),
          ...(contentType && { 'content-type': contentType }),
          ...(body && { 'content-length': Buffer.byteLength(body) }),
        },
      },
      async (response) => {
        response.once('error', failed)
        if (response.statusCode !== expectedStatus) {
          response.resume()
          reject(new KeycloakHttpError(action, response.statusCode))
          return
        }
        try {
          const payload = await text(response)
          resolve(readLocation ? (response.headers.location ?? '') : payload)
        } catch (error) {
          failed(error as NodeJS.ErrnoException)
        }
      },
    )
    req.once('error', failed)
    req.end(body)
  })
}

function keycloakRequest(
  url: string,
  ca: string,
  options: KeycloakRequestOptions,
): Promise<string> {
  return withKeycloakRequestBudget(
    options.action,
    (signal) => sendKeycloakRequest(url, ca, signal, options),
    options.retryConnection ? retryDelaysMs : undefined,
  )
}

function readJsonStringField(payload: string, field: string, action: string): string {
  try {
    const value = JSON.parse(payload)[field]
    if (typeof value === 'string' && value) return value
  } catch {
    // The admin response may contain private credentials or key configuration.
  }
  throw new Error(`Unable to ${action}`)
}

export function keycloakAdmin(origin: string, ca: string, adminSecret: string) {
  const admin = (path: string, options: KeycloakRequestOptions) =>
    keycloakRequest(`${origin}${path}`, ca, options)
  const authorize = async () => {
    const action = 'authenticate the owned Keycloak fixture admin'
    const payload = await admin('/realms/master/protocol/openid-connect/token', {
      action,
      expectedStatus: 200,
      method: 'POST',
      retryConnection: true,
      contentType: 'application/x-www-form-urlencoded',
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: adminClientId,
        client_secret: adminSecret,
      }).toString(),
    })
    return `Bearer ${readJsonStringField(payload, 'access_token', action)}`
  }
  const create: KeycloakResourceCreator = async (collection, resource, action, representation) => {
    const authorization = await authorize()
    const body = JSON.stringify(representation)
    let conflict: KeycloakHttpError | undefined
    const findOwned = async (signal: AbortSignal) => {
      const payload = await sendKeycloakRequest(`${origin}${resource}`, ca, signal, {
        action,
        expectedStatus: 200,
        authorization,
      }).catch((error: unknown) => {
        if (error instanceof KeycloakHttpError && error.status === 404) return undefined
        throw error
      })
      if (payload === undefined) return false
      if (readJsonStringField(payload, 'id', action) !== representation.id)
        throw new Error(`Unable to ${action} (ownership could not be confirmed)`)
      return true
    }
    await withKeycloakRequestBudget(
      action,
      async (signal, attempt) => {
        // A lost reply can hide a committed import. Check the exact resource and its assigned ID.
        if (attempt > 1 && (await findOwned(signal))) return
        if (conflict) throw conflict
        try {
          await sendKeycloakRequest(`${origin}${collection}`, ca, signal, {
            action,
            expectedStatus: 201,
            method: 'POST',
            authorization,
            contentType: 'application/json',
            body,
          })
        } catch (error) {
          // The first POST can commit between our lookup and replay. Resolve only that conflict.
          if (attempt > 1 && error instanceof KeycloakHttpError && error.status === 409) {
            conflict = error
            if (await findOwned(signal)) return
          }
          throw error
        }
      },
      retryDelaysMs,
    )
  }
  return { admin, authorize, create }
}

function ownedCallback(redirectUri: string) {
  const callback = URL.parse(redirectUri)
  if (
    callback?.protocol !== 'http:' ||
    callback.hostname !== '127.0.0.1' ||
    !callback.port ||
    [3000, 3998].includes(Number(callback.port)) ||
    callback.username ||
    callback.password ||
    callback.search ||
    callback.hash ||
    callback.href.includes('*')
  )
    throw new Error('Keycloak requires an exact callback on an owned Hourmere loopback port')
  return callback
}

interface SamlServiceProvider {
  spEntityId: string
  acsUrl: string
}

async function createSamlClient(
  issuer: string,
  ca: string,
  clientsPath: string,
  { spEntityId, acsUrl }: SamlServiceProvider,
  { admin, authorize, create }: ReturnType<typeof keycloakAdmin>,
) {
  const template = realm.clients.find((client) => client.protocol === 'saml')
  const subjectAttribute = template?.protocolMappers?.find(
    (mapper) => mapper.config['user.attribute'] === 'id',
  )?.config['attribute.name']
  if (!template || !subjectAttribute)
    throw new Error('The Keycloak realm lacks a mapped SAML client')

  // Creating a client via the admin API applies the pinned version's own signing defaults.
  const id = randomUUID()
  const clientPath = `${clientsPath}/${id}`
  await create(clientsPath, clientPath, 'create the owned Keycloak SAML client', {
    ...template,
    id,
    clientId: spEntityId,
    redirectUris: [acsUrl],
    attributes: { ...template.attributes, saml_assertion_consumer_url_post: acsUrl },
  })
  const ssoEndpoint = `${issuer}/protocol/saml`
  const { hostname, port } = new URL(issuer)
  const readMetadata = async () => {
    const metadataDocument = await keycloakRequest(`${ssoEndpoint}/descriptor`, ca, {
      action: 'read the owned Keycloak SAML descriptor',
      expectedStatus: 200,
      retryConnection: true,
    })
    return resolveSamlProviderInput(
      { metadataDocument, entityId: issuer, ssoUrl: ssoEndpoint, subjectAttribute },
      { privateTargets: [{ host: hostname, port: Number(port) }] },
    )
  }
  const { entityId, configuration } = await readMetadata()

  const readAttributes = async (authorization: string) => {
    const action = 'read the owned Keycloak SAML client attributes'
    const payload = await admin(clientPath, {
      action,
      expectedStatus: 200,
      authorization,
      retryConnection: true,
    })
    try {
      const client = JSON.parse(payload)
      if (client.id === id && client.clientId === spEntityId && client.protocol === 'saml')
        return client.attributes as Record<string, string>
    } catch {
      // Keep the full client representation out of failures.
    }
    throw new Error(`Unable to ${action}`)
  }
  return {
    entityId,
    ...configuration,
    subjectAttribute,
    async readSigningCertificates() {
      return (await readMetadata()).configuration.signingCertificates
    },
    async signingSettings() {
      const attributes = await readAttributes(await authorize())
      return {
        signDocuments: attributes[documentSigning] === 'true',
        signAssertions: attributes[assertionSigning] === 'true',
      }
    },
    async setSignAssertions(enabled: boolean) {
      const authorization = await authorize()
      const attributes = await readAttributes(authorization)
      await admin(clientPath, {
        action: 'set assertion signing on the owned Keycloak SAML client',
        expectedStatus: 204,
        method: 'PUT',
        authorization,
        retryConnection: true,
        contentType: 'application/json',
        body: JSON.stringify({
          clientId: spEntityId,
          attributes: { ...attributes, [assertionSigning]: String(enabled) },
        }),
      })
    },
  }
}

export function realmFactory(
  origin: string,
  ca: string,
  connection: ReturnType<typeof keycloakAdmin>,
) {
  const { admin, authorize, create } = connection
  return async (redirectUri: string, samlServiceProvider?: SamlServiceProvider) => {
    const callback = ownedCallback(redirectUri)
    if (
      samlServiceProvider &&
      (ownedCallback(samlServiceProvider.acsUrl).origin !== callback.origin ||
        ownedCallback(samlServiceProvider.spEntityId).origin !== callback.origin)
    )
      throw new Error('Keycloak SAML URLs must belong to the owned Hourmere listener')

    const client = realm.clients.find((template) => template.protocol === 'openid-connect')
    if (!client) throw new Error('The Keycloak realm is missing its OIDC client')
    const name = `${realm.realm}-${randomUUID()}`
    const issuer = `${origin}/realms/${name}`
    const discoveryUrl = `${issuer}/.well-known/openid-configuration`
    const adminRealm = `/admin/realms/${name}`
    const clientSecret = randomBytes(32).toString('base64url')
    const password = randomBytes(32).toString('base64url')
    const users = realm.users.map((user) => ({
      ...user,
      id: randomUUID(),
      credentials: [{ type: 'password', value: password, temporary: false }],
    }))
    const personas = {
      linked: persona(users, 'linked'),
      linkable: persona(users, 'linkable'),
      sameEmail: persona(users, 'same-email'),
      unverified: persona(users, 'unverified'),
      invited: persona(users, 'invited'),
    }
    await create('/admin/realms', adminRealm, 'create the owned Keycloak test realm', {
      ...realm,
      id: randomUUID(),
      realm: name,
      // These random passwords are disposable. Argon2 delayed sign-in with parallel CI workers.
      passwordPolicy: 'hashAlgorithm(pbkdf2-sha256) and hashIterations(1)',
      clients: [{ ...client, secret: clientSecret, redirectUris: [callback.href] }],
      users,
    })

    const close = async () => {
      await admin(adminRealm, {
        action: 'delete the owned Keycloak test realm',
        expectedStatus: 204,
        method: 'DELETE',
        authorization: await authorize(),
      })
      await keycloakRequest(discoveryUrl, ca, {
        action: 'verify the deleted Keycloak test realm is gone',
        expectedStatus: 404,
      })
    }

    let saml: Awaited<ReturnType<typeof createSamlClient>> | undefined
    try {
      const action = 'read the owned Keycloak test realm discovery'
      const discovery = await keycloakRequest(discoveryUrl, ca, {
        action,
        expectedStatus: 200,
        retryConnection: true,
      })
      if (readJsonStringField(discovery, 'issuer', action) !== issuer)
        throw new Error('The Keycloak test realm discovery issuer did not match')
      // The client requires PKCE even for a warm-up that stops at the login form.
      const authorizeUrl = new URL(`${issuer}/protocol/openid-connect/auth`)
      authorizeUrl.search = new URLSearchParams({
        client_id: client.clientId,
        redirect_uri: callback.href,
        response_type: 'code',
        scope: 'openid',
        code_challenge: randomBytes(32).toString('base64url'),
        code_challenge_method: 'S256',
      }).toString()
      // Let both requests finish before cleanup can delete the realm on failure.
      const readiness = await Promise.allSettled([
        keycloakRequest(authorizeUrl.href, ca, {
          action: 'load the owned Keycloak login form',
          expectedStatus: 200,
        }),
        keycloakRequest(`${issuer}/protocol/openid-connect/certs`, ca, {
          action: 'load the owned Keycloak signing keys',
          expectedStatus: 200,
        }),
      ])
      for (const result of readiness) {
        if (result.status === 'rejected') throw result.reason
      }
      if (samlServiceProvider)
        saml = await createSamlClient(
          issuer,
          ca,
          `${adminRealm}/clients`,
          samlServiceProvider,
          connection,
        )
    } catch (error) {
      try {
        await close()
      } catch (cleanupError) {
        throw new AggregateError([error, cleanupError], 'Keycloak realm setup and cleanup failed', {
          cause: error,
        })
      }
      throw error
    }

    const linkedUserPath = `${adminRealm}/users/${personas.linked.subject}`
    return {
      issuer,
      clientId: client.clientId,
      clientSecret,
      certificate: ca,
      password,
      saml,
      ...personas,
      close,
      async linkedSessionCount() {
        const action = 'count the linked fixture user’s Keycloak sessions'
        const payload = await admin(`${linkedUserPath}/sessions`, {
          action,
          expectedStatus: 200,
          authorization: await authorize(),
        })
        try {
          const sessions = JSON.parse(payload)
          if (Array.isArray(sessions)) return sessions.length
        } catch {
          // Session representations are private fixture data.
        }
        throw new Error(`Unable to ${action}`)
      },
      async logoutLinkedUser() {
        await admin(`${linkedUserPath}/logout`, {
          action: 'sign the linked fixture user out of Keycloak',
          expectedStatus: 204,
          method: 'POST',
          authorization: await authorize(),
        })
      },
      async disableLinkedUser() {
        await admin(linkedUserPath, {
          action: 'disable the linked fixture user in Keycloak',
          expectedStatus: 204,
          method: 'PUT',
          authorization: await authorize(),
          contentType: 'application/json',
          body: JSON.stringify({ enabled: false }),
        })
      },
      async rotateSigningKey() {
        const authorization = await authorize()
        const action = 'rotate the owned Keycloak realm signing key'
        const metadata = await admin(adminRealm, { action, expectedStatus: 200, authorization })
        const parentId = readJsonStringField(metadata, 'id', action)
        await admin(`${adminRealm}/components`, {
          action,
          expectedStatus: 201,
          method: 'POST',
          authorization,
          contentType: 'application/json',
          body: JSON.stringify({
            name: 'rotated-fixture-signing-key',
            parentId,
            providerId: 'rsa-generated',
            providerType: 'org.keycloak.keys.KeyProvider',
            config: {
              priority: ['200'],
              enabled: ['true'],
              active: ['true'],
              algorithm: ['RS256'],
              keySize: ['2048'],
            },
          }),
        })
      },
    }
  }
}

/** Start one disposable, loopback-only IdP for a worker or a disruptive test. */
export async function startKeycloak({ scim = false } = {}) {
  const owner = randomUUID()
  const name = `hourmere-e2e-keycloak-${owner}`
  const label = `${ownerLabel}=${owner}`
  await command('docker', 'find the pinned Keycloak image', [
    'image',
    'inspect',
    KEYCLOAK_IMAGE,
  ]).catch(() =>
    command('docker', 'pull the pinned Keycloak image', ['pull', KEYCLOAK_IMAGE], 120_000),
  )

  const adminSecret = randomBytes(32).toString('base64url')
  const directory = await mkdtemp(join(tmpdir(), 'hourmere-keycloak-'))
  const certificatePath = join(directory, 'tls.crt')
  const privateKeyPath = join(directory, 'tls.key')
  const adminEnvironment = join(directory, 'admin.env')
  let creating = false
  let id: string | undefined
  const portClaims: (() => Promise<void>)[] = []
  const findOwnedContainer = async () => {
    const found = await command('docker', 'find the owned Keycloak container', [
      'container',
      'ls',
      '--all',
      '--quiet',
      '--no-trunc',
      '--filter',
      `name=^/${name}$`,
      '--filter',
      `label=${label}`,
    ])
    if (found && !containerId.test(found))
      throw new Error('Docker did not identify exactly one owned Keycloak container')
    return found
  }
  let closing: Promise<void> | undefined
  const close = () => {
    closing ??= (async () => {
      try {
        // Docker may create the container before the client returns its ID. Recover
        // only the exact name and ownership label generated for this invocation.
        const ownedId = id ?? (creating ? await findOwnedContainer() : undefined)
        if (ownedId)
          await command('docker', 'remove the owned Keycloak container', ['rm', '--force', ownedId])
      } finally {
        await Promise.all([
          rm(directory, { recursive: true }),
          ...portClaims.map((release) => release()),
        ])
      }
    })()
    return closing
  }

  try {
    const scimPlugin = scim ? await prepareScimPlugin(directory) : undefined
    await writeFile(
      adminEnvironment,
      `KC_BOOTSTRAP_ADMIN_CLIENT_ID=${adminClientId}\nKC_BOOTSTRAP_ADMIN_CLIENT_SECRET=${adminSecret}\n`,
      { mode: 0o600 },
    )
    // The host directory is private. Mount each file individually so Keycloak's
    // unprivileged container user can read it without access to the host directory.
    await command('openssl', 'generate the Keycloak TLS certificate', [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '1',
      '-subj',
      '/CN=127.0.0.1',
      '-addext',
      'subjectAltName=IP:127.0.0.1',
      '-keyout',
      privateKeyPath,
      '-out',
      certificatePath,
    ])
    await Promise.all([certificatePath, privateKeyPath].map((path) => chmod(path, 0o644)))
    const certificate = await readFile(certificatePath, 'utf8')
    // A bridge network adds and removes a host interface for every container. Chrome on the same
    // Linux host then aborts whatever navigation is in flight ("Your connection was interrupted"),
    // in this test or in the one running beside it. Host networking changes no interface.
    const httpsClaim = process.platform === 'linux' ? await freeLoopbackPort() : undefined
    if (httpsClaim) portClaims.push(httpsClaim.release)
    const plainClaim = httpsClaim ? await freeLoopbackPort() : undefined
    if (plainClaim) portClaims.push(plainClaim.release)
    const hostPort = httpsClaim?.port
    const plainPort = plainClaim?.port
    creating = true
    const idFromDocker = await command(
      'docker',
      'create the Keycloak container from the pinned image',
      [
        'create',
        '--pull',
        'never',
        '--name',
        name,
        '--label',
        label,
        '--log-driver',
        'none',
        '--env-file',
        adminEnvironment,
        // These short-lived JVMs run side by side with Chrome and PostgreSQL in CI.
        '--env',
        'JAVA_OPTS_APPEND=-XX:ActiveProcessorCount=2 -XX:TieredStopAtLevel=1',
        ...(hostPort ? ['--network', 'host'] : ['--publish', '127.0.0.1::8443']),
        '--mount',
        `type=bind,src=${certificatePath},dst=/opt/keycloak/conf/fixture.crt,readonly`,
        '--mount',
        `type=bind,src=${privateKeyPath},dst=/opt/keycloak/conf/fixture.key,readonly`,
        ...(scimPlugin?.mounts ?? []),
        KEYCLOAK_IMAGE,
        'start-dev',
        '--db=dev-mem',
        '--https-certificate-file=/opt/keycloak/conf/fixture.crt',
        '--https-certificate-key-file=/opt/keycloak/conf/fixture.key',
        ...(scimPlugin?.options ?? []),
        ...(hostPort
          ? [
              '--http-host=127.0.0.1',
              `--https-port=${hostPort}`,
              // Development mode keeps a plain HTTP listener; give it its own loopback port too.
              `--http-port=${plainPort}`,
            ]
          : []),
      ],
    )
    if (!containerId.test(idFromDocker)) throw new Error('Docker did not return a container ID')
    id = idFromDocker
    await command('docker', 'start the owned Keycloak container', ['start', id])
    const mapping = hostPort
      ? `127.0.0.1:${hostPort}`
      : await command('docker', 'read the owned Keycloak port', ['port', id, '8443/tcp'])
    const port = /^127\.0\.0\.1:([0-9]+)$/.exec(mapping)?.[1]
    if (!port || [3000, 3998].includes(Number(port)))
      throw new Error('Docker must publish Keycloak on an unused loopback port')

    const origin = `https://127.0.0.1:${port}`
    const issuer = `${origin}/realms/master`
    const deadline = Date.now() + 45_000
    let discovery = 'not checked'
    while (Date.now() < deadline) {
      discovery = await discoveryStatus(issuer, certificate)
      if (discovery === 'ready') {
        const connection = keycloakAdmin(origin, certificate, adminSecret)
        return {
          createRealm: realmFactory(origin, certificate, connection),
          async createHttpsServer(handler: RequestListener) {
            return createServer({ cert: certificate, key: await readFile(privateKeyPath) }, handler)
          },
          scimTargetHost: scimPlugin?.host ?? '',
          async createScimRealm() {
            if (!scimPlugin) throw new Error('This Keycloak worker did not enable the SCIM plugin')
            return createScimRealm(
              scimPlugin,
              async (path, options) =>
                connection.admin(path, { ...options, authorization: await connection.authorize() }),
              connection.create,
            )
          },
          async stop() {
            await command('docker', 'stop the owned Keycloak container', [
              'stop',
              '--time',
              '0',
              idFromDocker,
            ])
          },
          close,
        }
      }
      await delay(250)
    }
    const state = await command(
      'docker',
      'read the owned Keycloak state',
      [
        'container',
        'inspect',
        '--format',
        '{{.State.Status}} {{.State.ExitCode}} {{.State.OOMKilled}}',
        id,
      ],
      2000,
    ).catch(() => '')
    const safeState =
      /^(running|exited|dead|restarting|created|paused|removing) \d{1,3} (true|false)$/.test(state)
        ? state
        : 'unavailable'
    throw new Error(
      `The owned Keycloak container did not publish discovery before its deadline (${discovery}, Docker state/exit/OOM ${safeState})`,
    )
  } catch (error) {
    await close()
    throw error
  }
}
