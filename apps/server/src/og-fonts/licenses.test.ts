import { readdirSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { describe, expect, it } from 'vitest'

const fonts = readdirSync(new URL('.', import.meta.url)).filter((file) => /\.[ot]tf$/i.test(file))

describe('bundled link preview font licenses', () => {
  it.each(fonts)('includes the copyright notice for %s', async (font) => {
    const license = new URL(font.replace(/\.[ot]tf$/i, '-OFL.txt'), import.meta.url)
    expect(await readFile(license, 'utf8')).toMatch(/^Copyright[ \t]+\S/)
  })

  it('preserves the CJK Reserved Font Name notice', async () => {
    const license = await readFile(new URL('./NotoSansCJK-OFL.txt', import.meta.url), 'utf8')
    const [notice] = license.split('\n\n', 1)
    expect(notice).toMatch(/with Reserved Font\s+Name 'Source'\./)
  })
})
