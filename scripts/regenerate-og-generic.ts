import { writeFile } from 'node:fs/promises'
import { renderOgImage } from '../apps/server/src/og-image.ts'

const image = await renderOgImage(undefined)
await writeFile(new URL('../apps/server/src/og-generic.png', import.meta.url), image)
