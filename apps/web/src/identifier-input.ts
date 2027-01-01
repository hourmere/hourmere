/**
 * For inputs whose value is an address, a key or another identifier rather than prose: a phone's
 * keyboard must save exactly what was typed. iOS still autocorrects with only the other two.
 */
export const IDENTIFIER_INPUT = {
  autoCapitalize: 'none',
  autoCorrect: 'off',
  spellCheck: false,
} as const
