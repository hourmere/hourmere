import { readFileSync, writeFileSync } from 'node:fs'
import { darkTokens, tokens } from '../src/index.ts'

function declarations(values: Record<string, string>, indent: string): string {
  return Object.entries(values)
    .map(([name, value]) => `${indent}${name}: ${value};`)
    .join('\n')
}

const css = `/* Generated from src/index.ts by npm run generate --workspace @hourmere/design-tokens. */

:root {
${declarations(tokens, '  ')}
}

@media (prefers-color-scheme: dark) {
  :root {
${declarations(darkTokens, '    ')}
  }
}
`

// Explicit theme and print selectors need values that do not follow system preference.
const themeValues: Record<string, string> = { ...tokens }
for (const name of Object.keys(darkTokens) as (keyof typeof darkTokens)[]) {
  const suffix = name.slice('--hm-'.length)
  themeValues[`--hm-light-${suffix}`] = tokens[name]
  themeValues[`--hm-dark-${suffix}`] = darkTokens[name]
}
const explicitCss = `/* Generated from src/index.ts by npm run generate --workspace @hourmere/design-tokens. */

:root {
${declarations(themeValues, '  ')}
}
`

for (const [filename, contents] of Object.entries({
  'tokens.css': css,
  'theme-values.css': explicitCss,
})) {
  const stylesheet = new URL(`../${filename}`, import.meta.url)
  if (process.argv.includes('--check')) {
    if (readFileSync(stylesheet, 'utf8') !== contents) {
      console.error(
        `${filename} is out of date. Run npm run generate --workspace @hourmere/design-tokens.`,
      )
      process.exitCode = 1
    }
  } else {
    writeFileSync(stylesheet, contents)
  }
}
