import { explicitLanguage } from '@hourmere/core/language'
import { act, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { UserContentMessage } from '../components/UserContent.tsx'
import { admin } from './catalogues/en/admin.ts'
import { common } from './catalogues/en/common.ts'
import { installPseudoLocale, type PseudoLocale, pseudoLocalise } from './pseudo-locale.fixture.ts'
import { InterfaceScope, LanguageSwitcher } from './runtime.tsx'

const variants = ['en-XA', 'ar-XB'] as const
const placeholders = (message: string) => message.match(/\{\w+\}/g) ?? []

it.each(variants)(
  'preserves placeholder order and spelling across the English catalogues in %s',
  (locale) => {
    expect(explicitLanguage(locale)).toBeUndefined()
    for (const template of [...Object.values(common), ...Object.values(admin)]) {
      const generated = pseudoLocalise(template, locale)
      expect(generated.startsWith('[!! ')).toBe(true)
      expect(generated.endsWith(' !!]')).toBe(true)
      expect(placeholders(generated)).toEqual(placeholders(template))
    }
  },
)

it('expands literal text by about 40 percent and scopes the RTL override to literals', () => {
  const english = 'Planning review for {name}, {id10}, and {name}.\nSee details.'
  const ltr = pseudoLocalise(english, 'en-XA')
  const rtl = pseudoLocalise(english, 'ar-XB')
  const literal = (value: string) => value.replace(/\{\w+\}/g, '')
  const sourceLength = [...literal(english)].length
  expect([...literal(ltr.slice(4, -4))]).toHaveLength(Math.round(sourceLength * 1.4))
  expect(ltr).toMatch(/[àëïöü]/u)
  expect(rtl).toContain('\u202c{name}\u202e')
  expect(rtl).toContain('\u202c\n\u202e')
  expect(rtl.replace(/[\u202c\u202e]/gu, '')).toBe(ltr)
})

it('switches the mounted interface and direction without changing user content or preferences', () => {
  vi.stubEnv('HOURMERE_E2E_PSEUDO', '1')
  const root = document.documentElement
  const original = { lang: root.lang, dir: root.dir }
  installPseudoLocale()
  const set = Reflect.get(window, '__hourmereSetPseudoLocale') as (locale?: PseudoLocale) => void
  try {
    const name = '長い名前 🧑‍💻 e\u0301'
    render(
      <InterfaceScope surface="public" initialLanguage="en">
        <LanguageSwitcher />
        <p>
          <UserContentMessage message="Language: {0}" values={{ '0': name }} />
        </p>
        <p>Static diagnostic copy</p>
      </InterfaceScope>,
    )
    const select = screen.getByRole<HTMLSelectElement>('combobox')
    const userContent = screen.getByText(name, { selector: 'bdi' })
    for (const locale of variants) {
      act(() => set(locale))
      expect(root.lang).toBe(locale)
      expect(root.dir).toBe(locale === 'ar-XB' ? 'rtl' : 'ltr')
      expect(select.getAttribute('aria-label')).toBe(pseudoLocalise('Interface language', locale))
      expect([...select.options].map(({ value }) => value)).not.toContain(locale)
      expect(userContent.parentElement?.textContent).toBe(
        pseudoLocalise('Language: {0}', locale).replace('{0}', name),
      )
      expect(userContent.textContent).toBe(name)
      expect(screen.getByText('Static diagnostic copy')).toBeDefined()
    }
    act(() => set())
    expect(root.lang).toBe('en')
    expect(root.dir).toBe('ltr')
    expect(select.getAttribute('aria-label')).toBe('Interface language')
    expect(localStorage.getItem('hourmere-language')).toBeNull()
  } finally {
    act(() => set())
    root.lang = original.lang
    root.dir = original.dir
    vi.unstubAllEnvs()
  }
})
