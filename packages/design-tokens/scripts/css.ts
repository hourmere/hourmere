import { readFileSync, writeFileSync } from 'node:fs'
import { darkTokens, spacing, tokens } from '../src/index.ts'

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

function toRem(value: `${number}px`): string {
  return `${Number(value.slice(0, -2)) / 16}rem`
}

// The site scales these lengths with browser text size. Other consumers retain pixel values.
const relativeSpacing = Object.fromEntries(
  Object.entries(spacing).map(([name, value]) => [`${name}-rem`, toRem(value)]),
)

// Explicit theme and print selectors need values that do not follow system preference.
const themeValues: Record<string, string> = {
  ...tokens,
  ...relativeSpacing,
  '--hm-radius-rem': toRem(tokens['--hm-radius']),
}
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
