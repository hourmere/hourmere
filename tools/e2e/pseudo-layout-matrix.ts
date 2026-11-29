import { auditPages } from './audit-pages.ts'
import { layoutViewports } from './layout.ts'

export const pseudoLocales = ['en-XA', 'ar-XB'] as const

export const pseudoLayoutViewports = layoutViewports.filter(
  ({ width, height }) => [320, 390, 768, 1280].includes(width) && height !== 256,
)

// Keep one disposable app per batch with headroom under the two-minute test timeout.
const batchSize = 20
export const pseudoLayoutPageBatches = Array.from(
  { length: Math.ceil(auditPages.length / batchSize) },
  (_, index) => auditPages.slice(index * batchSize, (index + 1) * batchSize),
)

export function pseudoLayoutBatchTitle(
  batch: (typeof pseudoLayoutPageBatches)[number],
  index: number,
) {
  return `batch ${index + 1}: ${batch[0]?.id}`
}
