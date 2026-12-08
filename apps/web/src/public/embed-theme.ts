import {
  type BrandTheme,
  brandColorContrast,
  brandContrast,
  brandPalette,
  publicBrandSurfaces,
} from '@hourmere/core/brand-contrast'
import { EMBED_THEME_KEYS, embedHostFont, parseEmbedTheme } from '@hourmere/core/embed-theme'
import { createContext } from 'react'

export type EmbedScheme = keyof typeof publicBrandSurfaces
type SchemePalette = Partial<Record<EmbedScheme, BrandTheme>>

export const EmbedPaletteContext = createContext<{
  scheme: EmbedScheme | undefined
  accent: SchemePalette
} | null>(null)

export function readEmbedTheme(search: string) {
  const query = new URLSearchParams(search)
  const input = Object.fromEntries(
    EMBED_THEME_KEYS.filter((key) => query.has(key)).map((key) => [
      key,
      query.getAll(key).length === 1 ? query.get(key) : null,
    ]),
  )
  const warnings: string[] = []
  const options = parseEmbedTheme(input, (key) => warnings.push(`Hourmere: invalid embed ${key}`))
  const scheme = options.colorScheme === 'auto' ? undefined : options.colorScheme
  const accent: SchemePalette = {}
  const color = options.accentColor
  if (color) {
    const palette = brandPalette(color)
    for (const mode of scheme ? [scheme] : (['light', 'dark'] as const)) {
      if (
        palette &&
        publicBrandSurfaces[mode].every(
          (background) => brandColorContrast(color, background) >= 4.5,
        )
      ) {
        accent[mode] = {
          ...palette[mode],
          accent: color,
          accentText: brandContrast(color).buttonTextColor,
        }
      } else warnings.push(`Hourmere: embed accentColor has insufficient contrast in ${mode} mode`)
    }
  }
  let hostFont: ReturnType<typeof embedHostFont>
  if (options.fontFamily === 'inherit-from-host' && query.has('hostFont')) {
    const fonts = query.getAll('hostFont')
    hostFont = fonts.length === 1 ? embedHostFont(fonts[0]) : undefined
    if (!hostFont) warnings.push('Hourmere: invalid embed hostFont')
  }
  return { scheme, accent, radius: options.borderRadius, hostFont, warnings }
}
