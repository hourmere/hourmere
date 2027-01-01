import { expect } from 'vitest'

/** A phone's keyboard may not rewrite this field. iOS needs `autocorrect`; the others do not stop it. */
export function expectIdentifierInput(input: HTMLElement) {
  expect(input.getAttribute('autocorrect')).toBe('off')
  expect(input.getAttribute('autocapitalize')).toBe('none')
  expect(input.getAttribute('spellcheck')).toBe('false')
}
