import * as brandColors from '@hourmere/core/brand-contrast'
import { screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { fakeApi, json, renderApp } from '../test/fake-api.tsx'
import { EVENT, slotsAnswer } from '../test/public-fixtures.ts'

const BRAND = {
  name: 'Example organization',
  primaryColor: '#5C248A',
  logoDataUrl: null,
  logoUrl: `/api/v1/public/branding/example/logo/${'a'.repeat(64)}`,
}

async function openEmbed(theme: Record<string, string>, branding?: typeof BRAND) {
  fakeApi({
    'GET /api/v1/public/ada/intro': () => json(200, { ...EVENT, branding }),
    'GET /api/v1/public/ada/intro/slots': slotsAnswer([]),
  })
  const view = renderApp(`/embed/ada/intro?${new URLSearchParams(theme)}`)
  await screen.findByRole('heading', { name: 'Intro call' })
  const frame = screen.getByRole('main').parentElement as HTMLElement
  return { ...view, frame, root: frame.parentElement as HTMLElement }
}

describe('booking iframe theme', () => {
  it('overrides the accent without removing the public brand and scopes other choices to the frame', async () => {
    const { frame, root, unmount } = await openEmbed(
      {
        colorScheme: 'light',
        accentColor: '#063',
        borderRadius: 'none',
        fontFamily: 'inherit-from-host',
        hostFont: 'serif',
      },
      BRAND,
    )
    expect(document.documentElement.dataset.embedColorScheme).toBe('light')
    expect(frame.style.getPropertyValue('--brand-light-accent')).toBe('#006633')
    expect(frame.style.getPropertyValue('--brand-dark-accent')).toBe('#006633')
    expect(root.dataset.embedRadius).toBe('none')
    expect(root.style.getPropertyValue('--embed-font')).toBe('serif')
    expect(screen.getByRole('img', { name: BRAND.name }).getAttribute('src')).toBe(BRAND.logoUrl)
    unmount()
    expect(document.documentElement.hasAttribute('data-embed-color-scheme')).toBe(false)
  })

  it.each([BRAND, undefined])(
    'resolves auto contrast separately for each scheme (%j)',
    async (brand) => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const { frame } = await openEmbed({ colorScheme: 'auto', accentColor: '#fff' }, brand)
      expect(frame.style.getPropertyValue('--brand-light-accent')).toBe(
        brandColors.brandPalette(brand?.primaryColor)?.light.accent ?? '',
      )
      expect(frame.style.getPropertyValue('--brand-dark-accent')).toBe('#FFFFFF')
      expect(document.documentElement.hasAttribute('data-embed-color-scheme')).toBe(false)
      expect(warn.mock.calls).toContainEqual([
        'Hourmere: embed accentColor has insufficient contrast in light mode',
      ])
    },
  )

  it.each([
    { colorScheme: 'auto', modes: ['light', 'dark'] },
    { colorScheme: 'dark', modes: ['dark'] },
  ])(
    'warns and falls back when the accent palette rejects a color in $colorScheme mode',
    async ({ colorScheme, modes }) => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const { brandPalette } = brandColors
      // The better of black and white reaches 4.5:1 for any opaque sRGB color.
      // Simulate the palette rejecting only the requested accent.
      vi.spyOn(brandColors, 'brandPalette').mockImplementation((color) =>
        color === '#FFFFFF' ? null : brandPalette(color),
      )
      const { frame } = await openEmbed({ colorScheme, accentColor: '#fff' }, BRAND)
      const brand = brandPalette(BRAND.primaryColor)
      expect(frame.style.getPropertyValue('--brand-light-accent')).toBe(
        colorScheme === 'dark' ? brand?.dark.accent : brand?.light.accent,
      )
      expect(frame.style.getPropertyValue('--brand-dark-accent')).toBe(brand?.dark.accent)
      expect(warn.mock.calls).toEqual(
        modes.map((mode) => [
          `Hourmere: embed accentColor has insufficient contrast in ${mode} mode`,
        ]),
      )
    },
  )

  it('keeps links readable on the derived dark hover surface while retaining the requested fill', async () => {
    const { frame } = await openEmbed({ colorScheme: 'dark', accentColor: '#848484' })
    expect(frame.style.getPropertyValue('--brand-dark-accent')).toBe('#848484')
    const link = frame.style.getPropertyValue('--brand-dark-link')
    const hoverSurface = frame.style.getPropertyValue('--brand-dark-accent-soft')
    expect(brandColors.brandColorContrast(link, hoverSurface)).toBeGreaterThanOrEqual(4.5)
  })

  it.each(['#123; color: red', '#123\n', '#1234', 'var(--accent)'])(
    'ignores invalid accent colors and untrusted font values from a direct iframe URL (%j)',
    async (accentColor) => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const { frame, root } = await openEmbed({
        accentColor,
        fontFamily: 'inherit-from-host',
        hostFont: 'font-from-host, serif',
        borderRadius: '100px',
        colorScheme: 'system',
        futureOption: 'ignored',
      })
      expect(frame.hasAttribute('style')).toBe(false)
      expect(root.outerHTML.split('>')[0]).toBe('<div class="embed-content"')
      expect(document.documentElement.hasAttribute('data-embed-color-scheme')).toBe(false)
      expect(warn.mock.calls).toEqual([
        ['Hourmere: invalid embed colorScheme'],
        ['Hourmere: invalid embed accentColor'],
        ['Hourmere: invalid embed borderRadius'],
        ['Hourmere: invalid embed hostFont'],
      ])
    },
  )
})
