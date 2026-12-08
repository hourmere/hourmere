import {
  EMBED_THEME_KEYS,
  type EmbedThemeKey,
  type EmbedThemeOptions,
  embedHostFont,
  parseEmbedTheme,
} from '@hourmere/core/embed-theme'

type ThemeInput = Partial<Record<EmbedThemeKey, unknown>>

const attributes: Record<EmbedThemeKey, string> = {
  colorScheme: 'data-hourmere-color-scheme',
  accentColor: 'data-hourmere-accent-color',
  borderRadius: 'data-hourmere-border-radius',
  fontFamily: 'data-hourmere-font-family',
}

function themeAttributes(element?: HTMLElement): ThemeInput {
  const values: ThemeInput = {}
  for (const key of EMBED_THEME_KEYS) {
    const value = element?.getAttribute(attributes[key])
    if (value != null) values[key] = value
  }
  return values
}

let defaults: ThemeInput = {}

export function setWidgetThemeDefaults(script?: HTMLScriptElement) {
  defaults = themeAttributes(script)
}

function widgetTheme(options: unknown, element: HTMLElement): EmbedThemeOptions {
  const values = { ...defaults, ...themeAttributes(element) }
  if (options !== undefined) {
    if (options && typeof options === 'object' && !Array.isArray(options)) {
      const input = options as ThemeInput
      for (const key of EMBED_THEME_KEYS) {
        if (!Object.hasOwn(input, key)) continue
        const value = input[key]
        if (value !== undefined) values[key] = value
      }
    } else console.warn('Hourmere: Ignoring invalid embed theme options')
  }
  return parseEmbedTheme(values)
}

function widgetHostFont(element: HTMLElement) {
  // Quoted family names and escaped characters can contain commas. Ignore those names
  // before selecting a generic family the iframe can use without fetching a host font.
  const stack = getComputedStyle(element).fontFamily.replace(
    /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\\./g,
    '',
  )
  for (const family of stack.split(',')) {
    const generic = embedHostFont(family.trim().toLowerCase())
    if (generic) return generic
  }
  return 'system-ui'
}

export function applyWidgetTheme(
  iframe: HTMLIFrameElement,
  target: URL,
  options: EmbedThemeOptions | undefined,
  element: HTMLElement,
) {
  const theme = widgetTheme(options, element)
  for (const key of EMBED_THEME_KEYS) {
    const value = theme[key]
    if (value !== undefined) target.searchParams.set(key, value)
  }
  if (theme.fontFamily === 'inherit-from-host')
    target.searchParams.set('hostFont', widgetHostFont(element))
  if (theme.colorScheme === 'auto') {
    // Embedded prefers-color-scheme follows the iframe element's used scheme. Allow
    // both schemes on this element so a host reset cannot force auto to one scheme.
    iframe.style.setProperty('color-scheme', 'light dark', 'important')
  }
}
