import { createRequire, registerHooks } from 'node:module'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'

// The n8n lint packages bundle their own TypeScript copies. Resolve every `typescript`
// import to this package's pinned compiler.
const require = createRequire(import.meta.url)
const compilerUrl = pathToFileURL(require.resolve('typescript')).href
registerHooks({
  resolve(specifier, context, nextResolve) {
    return specifier === 'typescript'
      ? { url: compilerUrl, shortCircuit: true }
      : nextResolve(specifier, context)
  },
})
const { config } = await import('@n8n/node-cli/eslint')

// The CLI pins rimraf 6.0.1 and brings in several minimatch 10 consumers; n8n-workflow pins
// axios 1.20.0, and @n8n/utils pins semver 7.7.3.
// Allow only these dev-tool fixes in the private manifest. Release packing removes them.
const manifest = require('./package.json')
const devPinsOnly =
  manifest.private === true &&
  !Object.hasOwn(manifest, 'resolutions') &&
  isDeepStrictEqual(manifest.overrides, {
    '@n8n/node-cli': { rimraf: '6.1.5' },
    axios: '1.22.0',
    'minimatch@^10': '11.0.27',
    'semver@^7': '7.8.6',
  })

export default [
  ...config,
  { ignores: ['**/*.test.ts', 'scripts/**'] },
  {
    files: ['package.json'],
    rules: {
      // This repository's code is AGPL-3.0-only; publishing cannot relicense it to MIT.
      'n8n-nodes-base/community-package-json-license-not-default': 'off',
      '@n8n/community-nodes/no-overrides-field': devPinsOnly ? 'off' : 'error',
    },
  },
]
