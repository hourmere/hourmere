type ReplyFrom = { address: string; domain: string; localPart: string }

type ReplyAuthentication = {
  authservId: string
  dmarc: 'pass' | 'fail' | 'none'
  headerFrom: string | null
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: validate unfolded header values
const headerControls = /[\x00-\x08\x0a-\x1f\x7f]/u

function trimHeaderWhitespace(value: string): string {
  let start = 0
  let end = value.length
  while (value[start] === ' ' || value[start] === '\t') start++
  while (value[end - 1] === ' ' || value[end - 1] === '\t') end--
  return value.slice(start, end)
}

/** Split header syntax before inspecting any values. Comments act as whitespace. */
function splitHeader(value: string, separator: string): string[] | null {
  if (headerControls.test(value)) return null
  const segments: string[] = []
  let pieces: string[] = []
  let start = 0
  let commentDepth = 0
  let quoted = false
  for (let index = 0; index < value.length; index++) {
    const character = value[index]
    if ((commentDepth > 0 || quoted) && character === '\\') {
      index++
      continue
    }
    if (commentDepth > 0) {
      if (character === '(') commentDepth++
      if (character === ')') {
        commentDepth--
        if (commentDepth === 0) start = index + 1
      }
      continue
    }
    if (character === '"') {
      quoted = !quoted
      continue
    }
    if (quoted) continue
    if (character === '(') {
      pieces.push(value.slice(start, index), ' ')
      commentDepth = 1
    } else if (character === ')') {
      return null
    } else if (character === separator) {
      pieces.push(value.slice(start, index))
      segments.push(trimHeaderWhitespace(pieces.join('')))
      pieces = []
      start = index + 1
    }
  }
  if (quoted || commentDepth !== 0) return null
  pieces.push(value.slice(start))
  segments.push(trimHeaderWhitespace(pieces.join('')))
  return segments
}

function normalizeDomain(value: string): string | null {
  if (
    value.length > 253 ||
    !value.split('.').every((label) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label))
  ) {
    return null
  }
  return value.toLowerCase()
}

export function parseCalendarReplyFrom(values: readonly string[]): ReplyFrom | null {
  const value = values[0]
  if (values.length !== 1 || value === undefined) return null

  const parts = splitHeader(value, '<')
  const first = parts?.[0]
  if (!parts || first === undefined || parts.length > 2) return null
  const angleAddress = parts[1]
  let mailbox = first
  if (angleAddress !== undefined) {
    // RFC 2047 encoded words are opaque display-name text. Decoding them could
    // introduce address delimiters, and the display name is discarded.
    const unquotedName = first.replace(/"(?:[^"\\]|\\.)*"/gu, ' ')
    if (/["<>@,;:()[\]\\]/u.test(unquotedName) || !angleAddress.endsWith('>')) return null
    mailbox = trimHeaderWhitespace(angleAddress.slice(0, -1))
  }

  if (mailbox.length > 254) return null
  const [local, domain, ...extra] = mailbox.split('@')
  if (
    !local ||
    !domain ||
    extra.length > 0 ||
    local.length > 64 ||
    !/^[a-z0-9!#$%&'*+/=?^`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^`{|}~-]+)*$/i.test(local)
  ) {
    return null
  }
  const normalizedDomain = normalizeDomain(domain)
  return normalizedDomain
    ? {
        address: `${local.toLowerCase()}@${normalizedDomain}`,
        domain: normalizedDomain,
        localPart: local,
      }
    : null
}

function unquote(value: string): string {
  return value.startsWith('"') ? value.slice(1, -1).replace(/\\(.)/gu, '$1') : value
}

/** The caller supplies only the topmost Authentication-Results field. */
export function parseCalendarReplyAuthentication(
  value: string | undefined,
  trustedAuthservId: string,
): ReplyAuthentication | null {
  if (value === undefined || !trustedAuthservId) return null
  const segments = splitHeader(value, ';')
  if (!segments || segments.length < 2) return null

  const [service = '', ...results] = segments
  const serviceMatch =
    /^("(?:[^"\\]|\\.)*"|[a-z0-9!#$%&'*+.\-^`_{|}~]+)(?:[ \t]+([0-9]+))?$/iu.exec(service)
  if (!serviceMatch?.[1] || unquote(serviceMatch[1]) !== trustedAuthservId) return null
  const noResult = { authservId: trustedAuthservId, dmarc: 'none', headerFrom: null } as const
  if (serviceMatch[2] && serviceMatch[2] !== '1') return noResult

  let evaluation: ReplyAuthentication | null = null
  for (const [index, result] of results.entries()) {
    if (result === '' && index === results.length - 1) break // Some receivers append a final semicolon.
    const method =
      /^([a-z][a-z0-9_-]*)(?:[ \t]*\/[ \t]*([0-9]+))?[ \t]*=[ \t]*([a-z][a-z0-9_-]*)(?=[ \t]|$)/i.exec(
        result,
      )
    if (!method?.[1] || !method[3]) return noResult
    if (method[1].toLowerCase() !== 'dmarc') continue
    if (evaluation || (method[2] && method[2] !== '1')) return noResult

    const dmarc = method[3].toLowerCase()
    const properties =
      /[ \t]+([a-z][a-z0-9_-]*)(?:[ \t]*\.[ \t]*([a-z][a-z0-9_-]*))?[ \t]*=[ \t]*("(?:[^"\\]|\\.)*"|[^ \t";=]+)(?=[ \t]|$)/iy
    let headerFrom: string | null | undefined
    let offset = method[0].length
    while (offset < result.length) {
      properties.lastIndex = offset
      const property = properties.exec(result)
      if (!property?.[3]) return noResult
      offset = properties.lastIndex
      if (property[1]?.toLowerCase() === 'header' && property[2]?.toLowerCase() === 'from') {
        if (headerFrom !== undefined) return noResult
        headerFrom = normalizeDomain(unquote(property[3]))
      }
    }
    evaluation = {
      authservId: trustedAuthservId,
      dmarc: dmarc === 'pass' || dmarc === 'fail' ? dmarc : 'none',
      headerFrom: headerFrom ?? null,
    }
  }
  return evaluation ?? noResult
}
