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
    return lines.size > 1 ? [`"${piece.textContent}" is broken`] : []
  })
}
