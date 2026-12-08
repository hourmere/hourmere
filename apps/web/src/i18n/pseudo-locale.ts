// Keep this module side-effect-free. Only the explicitly enabled audit build uses it.
export type PseudoLocale = 'en-XA' | 'ar-XB'

const accentedLetters = 'àƀçđëƒğħïĵķľɱñöþɋřšţüṽŵẋÿž'
const placeholder = /^\{\w+\}$/

/** Expand only English literal text. Interpolation and user data stay with the normal renderer. */
export function pseudoLocalise(template: string, locale: PseudoLocale): string {
  const parts = template.split(/(\{\w+\})/g)
  const literal = parts.filter((part) => !placeholder.test(part)).join('')
  const letters = literal.match(/[a-z]/gi)?.length ?? 0
  const extra = Math.round([...literal].length * 0.4)
  let seen = 0
  let added = 0
  const expanded = parts.map((part) => {
    if (placeholder.test(part)) return part
    const accented = part.replace(/[a-z]/gi, (letter) => {
      const lower = letter.toLowerCase()
      const glyph = accentedLetters[lower.charCodeAt(0) - 97] ?? lower
      const target = Math.round((++seen * extra) / letters)
      const result = (letter === lower ? glyph : glyph.toUpperCase()).repeat(target - added + 1)
      added = target
      return result
    })
    // End the visual RTL override before every placeholder and paragraph boundary.
    return locale === 'ar-XB'
      ? accented.replace(/[^\r\n\u2028\u2029]+/gu, (line) => `\u202e${line}\u202c`)
      : accented
  })
  return `[!! ${expanded.join('')} !!]`
}

let current: PseudoLocale | undefined
let templates: Map<string, string> | undefined
let listeners: Set<() => void> | undefined

export function pseudoLocale() {
  return current
}

export function subscribePseudoLocale(listener: () => void) {
  listeners ??= new Set()
  listeners.add(listener)
  return () => listeners?.delete(listener)
}

export function pseudoTemplate(english: string, locale: PseudoLocale) {
  templates ??= new Map()
  const key = `${locale}:${english}`
  let result = templates.get(key)
  if (result === undefined) {
    result = pseudoLocalise(english, locale)
    templates.set(key, result)
  }
  return result
}

/** The audit drives controls in English, then switches the already mounted React page. */
export function installPseudoLocale() {
  const root = document.documentElement
  let original: { lang: string; dir: string } | undefined
  function applyLocale() {
    if (!current) return
    const direction = current === 'ar-XB' ? 'rtl' : 'ltr'
    if (root.lang !== current) root.lang = current
    if (root.dir !== direction) root.dir = direction
  }
  // Some page states mount language controls asynchronously after an audit interaction.
  const observer = new MutationObserver(applyLocale)
  Object.defineProperty(window, '__hourmereSetPseudoLocale', {
    value: (locale: unknown) => {
      if (locale !== undefined && locale !== 'en-XA' && locale !== 'ar-XB') {
        throw new TypeError('Unknown pseudo-locale')
      }
      if (locale === current) return
      current = locale
      if (locale) {
        original ??= { lang: root.lang, dir: root.dir }
        applyLocale()
        observer.observe(root, { attributeFilter: ['lang', 'dir'] })
      } else if (original) {
        observer.disconnect()
        root.lang = original.lang
        root.dir = original.dir
        original = undefined
      }
      for (const listener of listeners ?? []) listener()
    },
  })
}
