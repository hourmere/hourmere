/** The date and time pieces under `root` that are drawn on more than one line. Runs in the page. */
export function brokenDateTimes(root: Element, selector: string): string[] {
  const pieces = [...root.querySelectorAll(selector)].filter((piece) => piece.checkVisibility())
  if (!pieces.length) return ['no date or time is shown']
  return pieces.flatMap((piece) => {
    const range = document.createRange()
    range.selectNodeContents(piece)
    // An offset after the time is not part of it.
    const text = piece.firstChild
    const offset = piece.textContent.search(/ GMT\S*$/)
    if (text && offset > 0) range.setEnd(text, offset)
    const lines = new Set([...range.getClientRects()].map(({ top }) => Math.round(top)))
    if (lines.size <= 1) return []
    // Text wider than the whole line has to break; anything else could have moved down whole.
    let block = (piece.closest('.date-time')?.parentElement ?? piece) as HTMLElement
    while (block.parentElement && getComputedStyle(block).display.startsWith('inline'))
      block = block.parentElement
    const { whiteSpace } = (piece as HTMLElement).style
    ;(piece as HTMLElement).style.whiteSpace = 'nowrap'
    const width = range.getBoundingClientRect().width
    ;(piece as HTMLElement).style.whiteSpace = whiteSpace
    return width > block.clientWidth ? [] : [`"${piece.textContent}" is broken`]
  })
}
