import { expect, it } from 'vitest'
import styles from '../styles.css?raw'

it('keeps narrow save actions compact and applies the measured viewport budget', () => {
  const bar = styles.match(/\.sticky-form-actions \{([^{}]*)\}/)?.[1]
  expect(bar).toContain('flex-wrap: nowrap;')
  expect(bar).toContain('padding: 10px var(--space-3);')
  const status = styles.match(/\.sticky-form-actions \.form-status \{([^{}]*)\}/)?.[1]
  expect(status).toContain('flex: 1 1 0;')
  expect(status).toContain('min-width: 0;')
  expect(bar).toContain('position: static;')
  expect(styles).toMatch(/\.sticky-form-actions\[data-sticky="true"\] \{\s*position: sticky;/)
})
