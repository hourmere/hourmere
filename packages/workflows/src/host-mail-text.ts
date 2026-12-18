// Never decode, render or follow a host-supplied link. The comparison copy is
// disposable: transformations used to detect disguises must not rewrite the mail.
import { DomainError } from '@hourmere/scheduling/errors'
import { templatePlaceholders } from './variables.ts'

const invalid = () => new DomainError('invalid', 'invalid_workflow', 'Invalid host message')

function linkLike(text: string): boolean {
  const folded = text
    .normalize('NFKC')
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[。｡․﹒·∙⋅]/gu, '.')
    .replace(/[⁄∕]/gu, '/')
    .replace(/[∶꞉]/gu, ':')
    .replace(/[[({]\s*(?:\.|d\s*o\s*t)\s*[\])}]/gu, '.')
    .replace(/\s+d\s*o\s*t\s+/gu, '.')
  // Refuse ambiguous escapes outright, including nested percent escapes,
  // HTML references, quoted-printable delimiters and encoded header words.
  if (/@|\\|%[a-z0-9]|%\s+[a-f0-9u]|&\s*(?:#|[a-z]+;)|=\?|=[a-f0-9]{2}/u.test(folded)) return true
  if (/(?:^|[^a-z0-9+.-])[a-z][a-z0-9+.-]*\s*:(?=\s*\S)/u.test(folded)) return true
  const compact = folded.replace(/\s/gu, '')
  return (
    /\/\/|:\/|(?:https?|hxxps?|ftp|mailto|tel|data|javascript|file):/u.test(compact) ||
    /[\p{L}\p{N}\p{S}_-]\.\p{N}*[\p{L}\p{S}]/u.test(compact) ||
    /(?:\d{1,3}\.){3}\d{1,3}|::|(?:[a-f0-9]{1,4}:){3}/u.test(compact)
  )
}

/** Check source before trim, then check the fully joined expansion separately.
 * Removing allowed placeholders also exposes delimiters split between literals. */
export function hostMailText(raw: string, kind: 'subject' | 'body' | 'expanded' | 'label') {
  const multiline = kind === 'body' || kind === 'expanded'
  const max = multiline ? 2000 : 120
  if (raw.length > max || Buffer.byteLength(raw) > max || !raw.isWellFormed()) throw invalid()
  const lines = multiline ? raw.replaceAll('\r\n', '\n') : raw
  if (
    /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/u.test(
      multiline ? lines.replaceAll('\n', '') : lines,
    ) ||
    lines.split('\n').length > 20
  )
    throw invalid()
  const text = lines.normalize('NFC').trim()
  if (!text || Buffer.byteLength(text) > max) throw invalid()
  const names = templatePlaceholders(text)
  if (
    !names ||
    names.some((name) => kind !== 'body' || (name !== 'booking.start' && name !== 'booking.end'))
  )
    throw invalid()
  if (linkLike(text.replace(/\{\{\s*booking\.(?:start|end)\s*\}\}/gu, ''))) throw invalid()
  return text
}

export function hostMailLabel(raw: string | null | undefined, fallback: string) {
  try {
    return raw ? hostMailText(raw, 'label') : fallback
  } catch (error) {
    if (!(error instanceof DomainError)) throw error
    return fallback
  }
}
