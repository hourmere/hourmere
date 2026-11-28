export type PseudoLayoutFinding = {
  code: 'inline-overflow' | 'clipping' | 'overlap' | 'unmarked-copy'
  selector: string
}

// This runs inside the browser. Reports contain selector hints, never DOM copy,
// account data, form values, or link destinations.
export function measurePseudoLayout(
  width = document.documentElement.clientWidth,
): PseudoLayoutFinding[] {
  const findings = new Map<string, PseudoLayoutFinding>()
  const visibleText: { owner: Element; rect: DOMRect }[] = []
  const styleCache = new Map<Element, CSSStyleDeclaration>()
  const styleOf = (element: Element) => {
    const cached = styleCache.get(element)
    if (cached) return cached
    const style = getComputedStyle(element)
    styleCache.set(element, style)
    return style
  }
  const hint = (element: Element) => {
    const tokens = [...element.classList]
      .filter(
        (token) =>
          /^[a-zA-Z_][a-zA-Z0-9_-]{0,63}$/.test(token) && !/(?:token|secret|canary)/i.test(token),
      )
      .slice(0, 3)
    return [element.localName.replace(/[^a-z0-9-]/g, '').slice(0, 24), ...tokens].join('.')
  }
  const record = (code: PseudoLayoutFinding['code'], element: Element) => {
    const selector = hint(element)
    findings.set(`${code}:${selector}`, { code, selector })
  }
  const copy = (value: string, owner: Element) => {
    if (
      /[a-z]{4}/i.test(value) &&
      !value.includes('[!!') &&
      !/[^\u0020-\u007e\s]/.test(value.replace(/[’‘“”–—…]/g, '')) &&
      !/(?:@|https?:\/\/)/i.test(value) &&
      !owner.closest(
        'bdi,time,span[lang],legend[lang],.calendar-month,.slots-day,.time-zone-segment,.user-content:not(main),.logo,.booking-link-handle,.booking-link-slug',
      )
    )
      record('unmarked-copy', owner)
  }
  const shown = (owner: Element) => {
    const style = styleOf(owner)
    return (
      owner.getClientRects().length > 0 &&
      style.visibility === 'visible' &&
      !/^inset\(\s*(?:50|100)%/.test(style.clipPath) &&
      !owner.closest('script,style,svg,option,[hidden],.sr-only,.visually-hidden,.skip-link')
    )
  }
  const clipRects = new Map<Element, { x: boolean; y: boolean; rect: DOMRect }[]>()
  const clippingAncestors = (owner: Element) => {
    const cached = clipRects.get(owner)
    if (cached) return cached
    const clips: { x: boolean; y: boolean; rect: DOMRect }[] = []
    for (let parent: Element | null = owner; parent; parent = parent.parentElement) {
      const style = styleOf(parent)
      const x = ['hidden', 'clip'].includes(style.overflowX)
      const y = ['hidden', 'clip'].includes(style.overflowY)
      if (x || y) clips.push({ x, y, rect: parent.getBoundingClientRect() })
    }
    clipRects.set(owner, clips)
    return clips
  }
  const rtl = document.documentElement.dir === 'rtl'
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const owner = node.parentElement
    const value = node.textContent?.trim() ?? ''
    if (!owner || !value || owner.closest('textarea') || !shown(owner)) continue
    const range = document.createRange()
    range.selectNodeContents(node)
    const rects = [...range.getClientRects()].filter((rect) => rect.width > 2 && rect.height > 2)
    if (rects.length === 0) continue
    copy(value, owner)
    for (const rect of rects) {
      const clips = clippingAncestors(owner)
      if (
        clips.some(
          ({ x, y, rect: box }) =>
            (x && (rect.left < box.left - 3 || rect.right > box.right + 3)) ||
            (y && (rect.top < box.top - 3 || rect.bottom > box.bottom + 3)),
        )
      ) {
        record('clipping', owner)
      } else {
        if (
          (rtl ? rect.right > width + 3 : rect.left < -3) &&
          !owner.closest('[data-layout-scroll]')
        )
          record('inline-overflow', owner)
        visibleText.push({ owner, rect })
      }
    }
  }
  for (const element of document.querySelectorAll('[aria-label],[placeholder]')) {
    if (!shown(element)) continue
    for (const attribute of ['aria-label', 'placeholder']) {
      const label = element.getAttribute(attribute)
      if (label) copy(label, element)
    }
  }
  visibleText.sort((left, right) => left.rect.top - right.rect.top)
  for (const [index, first] of visibleText.entries()) {
    for (let next = index + 1, second = visibleText[next]; second; second = visibleText[++next]) {
      if (second.rect.top >= first.rect.bottom - 4) break
      if (first.owner === second.owner) continue
      const width =
        Math.min(first.rect.right, second.rect.right) - Math.max(first.rect.left, second.rect.left)
      const height =
        Math.min(first.rect.bottom, second.rect.bottom) - Math.max(first.rect.top, second.rect.top)
      if (width > 4 && height > Math.min(first.rect.height, second.rect.height) / 2) {
        record('overlap', first.owner)
        record('overlap', second.owner)
      }
    }
  }
  return [...findings.values()]
}
