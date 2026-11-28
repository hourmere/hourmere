const colorSchemes = ['light', 'dark', 'auto'] as const
const borderRadii = ['none', 'sm', 'md', 'lg'] as const
const fontFamilies = ['system', 'inherit-from-host'] as const
const hostFonts = ['serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui'] as const

export interface EmbedThemeOptions {
  colorScheme?: (typeof colorSchemes)[number]
  accentColor?: string
  borderRadius?: (typeof borderRadii)[number]
  fontFamily?: (typeof fontFamilies)[number]
}

export const EMBED_THEME_KEYS = [
  'colorScheme',
  'accentColor',
  'borderRadius',
  'fontFamily',
] as const satisfies readonly (keyof EmbedThemeOptions)[]
export type EmbedThemeKey = (typeof EMBED_THEME_KEYS)[number]

type HostFont = (typeof hostFonts)[number]

function token<T extends string>(choices: readonly T[], value: unknown): T | undefined {
  return choices.find((choice) => choice === value)
}

export function embedHostFont(value: unknown): HostFont | undefined {
  return token(hostFonts, value)
}

function hexColor(value: unknown): string | undefined {
  if (
    typeof value !== 'string' ||
    (value.length !== 4 && value.length !== 7) ||
    !/^#(?:[\da-f]{3}|[\da-f]{6})$/i.test(value)
  )
    return undefined
  const hex = value.toUpperCase()
  return hex.length === 7 ? hex : hex.replace(/[\dA-F]/g, (digit) => digit.repeat(2))
}

const validators: { [K in EmbedThemeKey]: (value: unknown) => EmbedThemeOptions[K] } = {
  colorScheme: (value: unknown) => token(colorSchemes, value),
  accentColor: hexColor,
  borderRadius: (value: unknown) => token(borderRadii, value),
  fontFamily: (value: unknown) => token(fontFamilies, value),
}

export function parseEmbedTheme(
  input: Partial<Record<EmbedThemeKey, unknown>>,
  warn: (key: EmbedThemeKey) => void = (key) => console.warn(`Hourmere: invalid embed ${key}`),
): EmbedThemeOptions {
  const theme: EmbedThemeOptions = {}
  function read<K extends EmbedThemeKey>(key: K) {
    if (!Object.hasOwn(input, key) || input[key] === undefined) return
    const value: EmbedThemeOptions[K] = validators[key](input[key])
    if (value === undefined) warn(key)
    else theme[key] = value
  }
  for (const key of EMBED_THEME_KEYS) read(key)
  return theme
}
