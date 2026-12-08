export type PseudoLayoutFinding = {
  code: 'inline-overflow' | 'clipping' | 'overlap' | 'unmarked-copy'
  selector: string
}

type Bounds = Pick<DOMRect, 'left' | 'right' | 'top' | 'bottom' | 'height'>

// This runs inside the browser. Reports contain selector hints, never DOM copy,
// account data, form values, or link destinations.
export function measurePseudoLayout(
  width = document.documentElement.clientWidth,
): PseudoLayoutFinding[] {
  const findings = new Map<string, PseudoLayoutFinding>()
  const visibleText: { owner: Element; rect: Bounds }[] = []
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
  const copy = (value: string, owner: Element, attribute = false) => {
    if (value.includes('[!!')) return
    if (
      !attribute &&
      (owner.matches(
        '[data-l10n-value="name"],[data-l10n-value="identifier"],[data-l10n-value="date"],[data-l10n-value="brand"],[data-l10n-value="content"]',
      ) ||
        owner.closest(
          'bdi,time,span[lang],legend[lang],.calendar-month,.slots-day,.time-zone-segment,.logo,.booking-link-handle,.booking-link-slug',
        ) ||
        /^(?:[^\s@]+@[^\s@]+|https?:\/\/\S+)$/i.test(value))
    )
      return
    const control =
      attribute || owner.closest('button,label,summary,[role="button"],[role="menuitem"]')
    const ascii = !/[^\u0020-\u007e\s]/.test(value.replace(/[’‘“”–—…]/g, ''))
    // Longer ASCII prose is a page-wide heuristic. Inspect short and non-Latin
    // control labels too, where catalogue copy is expected.
    if (
      (ascii && /[a-z]{4}/i.test(value)) ||
      (control && (/^[a-z]{2,3}$/i.test(value) || /[^\P{L}\p{Script=Latin}]/u.test(value)))
    )
      record('unmarked-copy', owner)
  }
  const shown = (owner: Element) => {
    const style = styleOf(owner)
    return (
      // Closed details can produce client rectangles for content the browser does not paint.
      owner.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
      !/^inset\(\s*(?:50|100)%/.test(style.clipPath) &&
      !owner.closest('script,style,svg,option,[hidden],.sr-only,.visually-hidden,.skip-link')
    )
  }
  type Clip = {
    x: boolean
    y: boolean
    hardX: boolean
    hardY: boolean
    box: Omit<Bounds, 'height'>
  }
  const clipRects = new Map<Element, Clip[]>()
  const clippingAncestors = (owner: Element) => {
    const cached = clipRects.get(owner)
    if (cached) return cached
    const clips: Clip[] = []
    let ancestor: Element | null = owner
    while (ancestor) {
      const parent: Element = ancestor
      const style = styleOf(parent)
      // Out-of-flow boxes can escape overflow clips between them and their containing block.
      ancestor =
        parent instanceof HTMLElement &&
        style.display !== 'contents' &&
        (style.position === 'absolute' || style.position === 'fixed')
          ? parent.offsetParent
          : parent.parentElement
      // Keep scanning below the document fold. Nested scrollports clip their contents.
      if (
        parent === document.scrollingElement ||
        style.display === 'inline' ||
        style.display === 'contents'
      )
        continue
      const x = style.overflowX !== 'visible'
      const y = style.overflowY !== 'visible'
      if (!x && !y) continue
      const hardX = ['hidden', 'clip'].includes(style.overflowX)
      const hardY = ['hidden', 'clip'].includes(style.overflowY)
      const rect = parent.getBoundingClientRect()
      const left = rect.left + parent.clientLeft
      const top = rect.top + parent.clientTop
      clips.push({
        x,
        y,
        hardX,
        hardY,
        box: { left, top, right: left + parent.clientWidth, bottom: top + parent.clientHeight },
      })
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
      let { left, right, top, bottom } = rect
      for (const { x, y, hardX, hardY, box } of clips) {
        if (
          (hardX && (left < box.left - 3 || right > box.right + 3)) ||
          (hardY && (top < box.top - 3 || bottom > box.bottom + 3))
        ) {
          record('clipping', owner)
        }
        if (x) {
          left = Math.max(left, box.left)
          right = Math.min(right, box.right)
        }
        if (y) {
          top = Math.max(top, box.top)
          bottom = Math.min(bottom, box.bottom)
        }
        if (right <= left || bottom <= top) break
      }
      if (right - left <= 2 || bottom - top <= 2) continue
      if ((rtl ? right > width + 3 : left < -3) && !owner.closest('[data-layout-scroll]')) {
        record('inline-overflow', owner)
      }
      visibleText.push({ owner, rect: { left, right, top, bottom, height: bottom - top } })
    }
  }
  for (const element of document.querySelectorAll('[aria-label],[placeholder]')) {
    if (!shown(element)) continue
    for (const attribute of ['aria-label', 'placeholder']) {
      const label = element.getAttribute(attribute)
      if (label) copy(label.trim(), element, true)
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
