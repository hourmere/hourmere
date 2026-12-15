import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createServer } from 'node:https'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { text } from 'node:stream/consumers'
import { promisify } from 'node:util'
import { afterEach, beforeAll, expect, it } from 'vitest'
import { keycloakAdmin, realmFactory } from '../tools/e2e/keycloak/keycloak.ts'
import { listenOwned } from '../tools/e2e/listeners.ts'

const adminSecret = 'synthetic-admin-secret'
const privateResponse = 'synthetic-private-response'
const callback = 'http://127.0.0.1:3010/api/auth/callback'
const cleanup: Array<() => Promise<void>> = []

let key: string
let certificate: string

beforeAll(async () => {
  const directory = await mkdtemp(join(tmpdir(), 'hourmere-keycloak-test-tls-'))
  try {
    const keyPath = join(directory, 'server.key')
    const certificatePath = join(directory, 'server.crt')
    await promisify(execFile)('openssl', [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      keyPath,
      '-out',
      certificatePath,
      '-days',
      '1',
      '-subj',
      '/CN=127.0.0.1',
      '-addext',
      'subjectAltName=IP:127.0.0.1',
    ])
    ;[key, certificate] = await Promise.all([
      readFile(keyPath, 'utf8'),
      readFile(certificatePath, 'utf8'),
    ])
  } finally {
    await rm(directory, { recursive: true })
  }
})

afterEach(async () => {
  await Promise.all(cleanup.splice(0).map((close) => close()))
})

type Operation =
  | 'token'
  | 'create realm'
  | 'read realm'
  | 'delete realm'
  | 'load login form'
  | 'load signing keys'
  | 'create SAML client'
  | 'read SAML client'
  | 'update SAML client'
type Fault =
  | 'drop before commit'
  | 'drop after commit'
  | 'drop during commit'
  | 'drop with ownership mismatch'
  | number

interface Client {
  id?: string
  clientId: string
  protocol: string
  attributes?: Record<string, string>
}

interface Realm {
  id?: string
  realm: string
  clients: Client[]
}

async function fakeKeycloak(faults: Partial<Record<Operation, Fault[]>>) {
  const otherRealm = 'other-worker-fixture'
  const realms = new Map<string, Realm>([[otherRealm, { realm: otherRealm, clients: [] }]])
  const pendingRealms = new Map<string, Realm>()
  const operations: Operation[] = []
  const created: string[] = []
  const deleted: string[] = []
  let origin: string

  function respond(
    operation: Operation,
    request: IncomingMessage,
    response: ServerResponse,
    serve: (fault: Exclude<Fault, number> | undefined) => void,
  ) {
    operations.push(operation)
    const fault = faults[operation]?.shift()
    if (fault === 'drop before commit') {
      request.socket.destroy()
    } else if (typeof fault === 'number') {
      response.writeHead(fault).end(privateResponse)
    } else {
      serve(fault)
    }
  }

  const server = createServer({ key, cert: certificate }, async (request, response) => {
    try {
      const { pathname, searchParams } = new URL(request.url ?? '/', origin)
      if (
        request.method === 'POST' &&
        pathname === '/realms/master/protocol/openid-connect/token'
      ) {
        await text(request)
        return respond('token', request, response, () =>
          response.writeHead(200).end(JSON.stringify({ access_token: privateResponse })),
        )
      }
      if (request.method === 'POST' && pathname === '/admin/realms') {
        const realm = JSON.parse(await text(request)) as Realm
        return respond('create realm', request, response, (fault) => {
          if (realms.has(realm.realm)) {
            response.writeHead(409).end(privateResponse)
            return
          }
          if (fault === 'drop during commit') {
            pendingRealms.set(realm.realm, realm)
          } else {
            const id = fault === 'drop with ownership mismatch' ? randomUUID() : realm.id
            realms.set(realm.realm, { ...realm, id })
            created.push(realm.realm)
          }
          if (fault) request.socket.destroy()
          else response.writeHead(201).end()
        })
      }
      const admin = /^\/admin\/realms\/([^/]+)(.*)$/.exec(pathname)
      if (admin) {
        const name = admin[1] ?? ''
        const realm = realms.get(name)
        if (admin[2] === '' && request.method === 'GET') {
          return respond('read realm', request, response, () => {
            if (realm) {
              response.writeHead(200).end(JSON.stringify(realm))
              return
            }
            response.writeHead(404).end()
            const pending = pendingRealms.get(name)
            if (pending) {
              // Model a first POST that commits immediately after the retry's lookup saw 404.
              realms.set(name, pending)
              pendingRealms.delete(name)
              created.push(name)
            }
          })
        }
        if (admin[2] === '' && request.method === 'DELETE') {
          return respond('delete realm', request, response, () => {
            if (!realms.delete(name)) {
              response.writeHead(404).end()
              return
            }
            deleted.push(name)
            response.writeHead(204).end()
          })
        }
        if (admin[2] === '/clients' && realm && request.method === 'POST') {
          const client = JSON.parse(await text(request)) as Client
          return respond('create SAML client', request, response, (fault) => {
            if (realm.clients.some((existing) => existing.clientId === client.clientId)) {
              response.writeHead(409).end(privateResponse)
              return
            }
            client.id ??= randomUUID()
            client.attributes = { 'saml.server.signature': 'true', ...client.attributes }
            realm.clients.push(client)
            if (fault === 'drop after commit') request.socket.destroy()
            else response.writeHead(201, { location: `${pathname}/${client.id}` }).end()
          })
        }
        const clientId = admin[2]?.split('/')[2]
        const client = realm?.clients.find((entry) => entry.id === clientId)
        if (admin[2]?.startsWith('/clients/')) {
          if (request.method === 'GET') {
            return respond('read SAML client', request, response, () =>
              client
                ? response.writeHead(200).end(JSON.stringify(client))
                : response.writeHead(404).end(),
            )
          }
          if (request.method === 'PUT' && client) {
            const { attributes } = JSON.parse(await text(request)) as Client
            return respond('update SAML client', request, response, (fault) => {
              client.attributes = attributes
              if (fault === 'drop after commit') request.socket.destroy()
              else response.writeHead(204).end()
            })
          }
        }
      }
      const resource = /^\/realms\/([^/]+)(.*)$/.exec(pathname)
      if (resource && realms.has(resource[1] ?? '')) {
        const issuer = `${origin}/realms/${resource[1]}`
        if (resource[2] === '/protocol/openid-connect/auth') {
          return respond('load login form', request, response, () => {
            const valid =
              searchParams.get('redirect_uri') === callback &&
              searchParams.get('code_challenge_method') === 'S256' &&
              /^[A-Za-z0-9_-]{43}$/.test(searchParams.get('code_challenge') ?? '')
            response.writeHead(valid ? 200 : 400).end()
          })
        }
        if (resource[2] === '/protocol/openid-connect/certs') {
          return respond('load signing keys', request, response, () =>
            response.writeHead(200).end(),
          )
        }
        if (resource[2] === '/protocol/saml/descriptor') {
          const signingCert = certificate.replace(/-----(?:BEGIN|END) CERTIFICATE-----|\s/g, '')
          return response.writeHead(200).end(samlMetadata(issuer, signingCert))
        }
        return response.writeHead(200).end(JSON.stringify({ issuer }))
      }
      response.writeHead(404).end()
    } catch {
      response.writeHead(500).end()
    }
  })
  const listener = await listenOwned(server)
  cleanup.push(listener.close)
  origin = `https://127.0.0.1:${listener.port}`
  const createRealm = realmFactory(
    origin,
    certificate,
    keycloakAdmin(origin, certificate, adminSecret),
  )
  return { createRealm, realms, created, deleted, operations, otherRealm }
}

function samlMetadata(issuer: string, signingCert: string) {
  return `<EntityDescriptor xmlns="urn:oasis:names:tc:SAML:2.0:metadata" entityID="${issuer}">
  <IDPSSODescriptor protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">
    <KeyDescriptor use="signing">
      <KeyInfo xmlns="http://www.w3.org/2000/09/xmldsig#">
        <X509Data><X509Certificate>${signingCert}</X509Certificate></X509Data>
      </KeyInfo>
    </KeyDescriptor>
    <SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" Location="${issuer}/protocol/saml"/>
  </IDPSSODescriptor>
</EntityDescriptor>`
}

it('retries admin authentication and realm creation after dropped connections', async () => {
  const fixture = await fakeKeycloak({
    token: ['drop before commit'],
    'create realm': ['drop before commit', 'drop before commit'],
  })
  const setup = fixture.createRealm(callback)
  await expect(setup.then(({ issuer }) => issuer)).resolves.toMatch(/\/realms\//)
  const realm = await setup
  expect(fixture.operations.filter((operation) => operation === 'token').length).toBeGreaterThan(1)
  expect(fixture.operations.filter((operation) => operation === 'create realm')).toHaveLength(3)
  expect(fixture.created).toEqual([new URL(realm.issuer).pathname.split('/').at(-1)])
  await realm.close()
  expect([...fixture.realms.keys()]).toEqual([fixture.otherRealm])
})

it('recovers a realm created before its response was lost and leaves another setup alone', async () => {
  const fixture = await fakeKeycloak({ 'create realm': ['drop after commit'] })
  const setups = Promise.all([fixture.createRealm(callback), fixture.createRealm(callback)])
  const names = setups.then((realms) =>
    realms.map(({ issuer }) => new URL(issuer).pathname.split('/').at(-1)),
  )
  await expect(names).resolves.toHaveLength(2)
  const [first, second] = await setups
  const ownedNames = await names
  expect(new Set(ownedNames).size).toBe(2)
  expect([...fixture.realms.keys()]).toEqual(
    expect.arrayContaining([fixture.otherRealm, ...ownedNames]),
  )
  expect(fixture.realms.size).toBe(3)
  expect(fixture.operations.filter((operation) => operation === 'create realm')).toHaveLength(2)
  expect(fixture.deleted.every((realm) => ownedNames.includes(realm))).toBe(true)
  await first.close()
  await second.close()
  expect([...fixture.realms.keys()]).toEqual([fixture.otherRealm])
})

it('reuses the same realm when the first request commits during recovery', async () => {
  const fixture = await fakeKeycloak({ 'create realm': ['drop during commit'] })
  const realm = await fixture.createRealm(callback)
  expect(fixture.operations.filter((operation) => operation === 'create realm')).toHaveLength(2)
  expect(fixture.created).toHaveLength(1)
  await realm.close()
  expect([...fixture.realms.keys()]).toEqual([fixture.otherRealm])
})

it.each(['load login form', 'load signing keys'] as const)(
  'fails setup and removes the owned realm when Keycloak cannot %s',
  async (operation) => {
    const fixture = await fakeKeycloak({ [operation]: [503] })
    const error = await fixture.createRealm(callback).then(() => 'realm setup succeeded', String)
    expect(error).toMatch(/Unable to load the owned Keycloak .+ \(HTTP 503\)/)
    expect(error).not.toContain(privateResponse)
    expect(fixture.operations.filter((entry) => entry === operation)).toHaveLength(1)
    expect(fixture.deleted).toEqual(fixture.created)
    expect([...fixture.realms.keys()]).toEqual([fixture.otherRealm])
  },
)

it('recovers a SAML client created before its response was lost', async () => {
  const fixture = await fakeKeycloak({
    'create SAML client': ['drop after commit'],
    'read SAML client': ['drop before commit'],
    'update SAML client': ['drop after commit'],
  })
  const spEntityId = 'http://127.0.0.1:3010/saml/entity'
  const realm = await fixture.createRealm(callback, {
    spEntityId,
    acsUrl: 'http://127.0.0.1:3010/saml/acs',
  })
  expect(realm.saml?.entityId).toBe(realm.issuer)
  const name = new URL(realm.issuer).pathname.split('/').at(-1) ?? ''
  expect(
    fixture.realms.get(name)?.clients.filter((client) => client.clientId === spEntityId),
  ).toHaveLength(1)
  expect(fixture.operations.filter((operation) => operation === 'create SAML client')).toHaveLength(
    1,
  )
  await realm.saml?.setSignAssertions(true)
  expect(await realm.saml?.signingSettings()).toEqual({ signDocuments: true, signAssertions: true })
  expect(fixture.operations.filter((operation) => operation === 'update SAML client')).toHaveLength(
    2,
  )
  await realm.close()
  expect([...fixture.realms.keys()]).toEqual([fixture.otherRealm])
})

it('refuses to reuse or delete a realm whose identifier does not match', async () => {
  const fixture = await fakeKeycloak({ 'create realm': ['drop with ownership mismatch'] })
  const setup = fixture.createRealm(callback).then(() => 'realm creation succeeded')
  await expect(setup).rejects.toThrow(/ownership could not be confirmed/)
  expect(fixture.operations.filter((operation) => operation === 'create realm')).toHaveLength(1)
  expect(fixture.deleted).toEqual([])
  expect([...fixture.realms.keys()]).toEqual([fixture.otherRealm, ...fixture.created])
})

it.each([400, 409, 500])('does not retry realm creation after HTTP %s', async (status) => {
  const fixture = await fakeKeycloak({ 'create realm': [status] })
  const error = await fixture.createRealm(callback).then(() => 'realm creation succeeded', String)
  expect(error).toMatch(new RegExp(`HTTP ${status}\\b`))
  expect(error).not.toContain(privateResponse)
  expect(fixture.operations.filter((operation) => operation === 'create realm')).toHaveLength(1)
  expect(fixture.deleted).toEqual([])
})

it('bounds repeated resets and reports the last attempt without exposing request data', async () => {
  const fixture = await fakeKeycloak({ 'create realm': Array<Fault>(5).fill('drop before commit') })
  const error = await fixture.createRealm(callback).then(() => 'realm creation succeeded', String)
  expect(error).toMatch(/create the owned Keycloak test realm.*ECONNRESET/)
  expect(error).toMatch(/attempt 3\/3, elapsed \d+ms/)
  expect(error).not.toContain(adminSecret)
  expect(error).not.toContain(privateResponse)
  const attempts = fixture.operations.filter((operation) => operation === 'create realm').length
  expect(attempts).toBe(3)
})
