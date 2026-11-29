import { readFileSync, writeFileSync } from 'node:fs'
import { darkTokens, tokens } from '../src/index.ts'

function declarations(values: Record<string, string>, indent: string): string {
  return Object.entries(values)
    .map(([name, value]) => `${indent}${name}: ${value};`)
    .join('\n')
}

const fixedSchemeTokens = Object.fromEntries(
  (Object.keys(darkTokens) as (keyof typeof darkTokens)[]).flatMap((name) => {
    const role = name.slice('--hm-'.length)
    return [
      [`--hm-light-${role}`, tokens[name]],
      [`--hm-dark-${role}`, darkTokens[name]],
    ]
  }),
)

const css = `/* Generated from src/index.ts by npm run generate --workspace @hourmere/design-tokens. */

:root {
${declarations(tokens, '  ')}

  /* Fixed values for consumers that choose a scheme independently of the system. */
${declarations(fixedSchemeTokens, '  ')}
}

@media (prefers-color-scheme: dark) {
  :root {
${declarations(darkTokens, '    ')}
  }
}
`

const stylesheet = new URL('../tokens.css', import.meta.url)
if (process.argv.includes('--check')) {
  if (readFileSync(stylesheet, 'utf8') !== css) {
    console.error(
      'Design token CSS is out of date. Run npm run generate --workspace @hourmere/design-tokens.',
    )
    process.exitCode = 1
  }
} else {
  writeFileSync(stylesheet, css)
}
