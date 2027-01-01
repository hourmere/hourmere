import { dateTimeRangePieces, utcOffset, type zoned } from '../../format.ts'

/**
 * A candidate's time in the parts that stay whole when it wraps: one date when it starts and
 * ends on the same day, and the offset the times are in, on each end where they differ.
 */
export function pollTimePieces(format: ReturnType<typeof zoned>, start: string, end: string) {
  const startOffset = utcOffset(format.timeZone, new Date(start))
  const endOffset = utcOffset(format.timeZone, new Date(end))
  if (startOffset === endOffset) {
    const pieces = dateTimeRangePieces(format, start, end)
    // Where even the last part is too wide for its line, only the offset may leave the time.
    const time = pieces.at(-1)?.replaceAll(' ', '\u00a0')
    return [...pieces.slice(0, -1), `${time} ${startOffset}`]
  }
  const from = format.date(start)
  const until = format.date(end)
  return [
    from,
    `${format.time(start)} ${startOffset} –`,
    ...(from === until ? [] : [until]),
    `${format.time(end)} ${endOffset}`,
  ]
}

/** The same parts for a narrow column, where the offset may take a line of its own. */
export function pollColumnTimePieces(format: ReturnType<typeof zoned>, start: string, end: string) {
  return pollTimePieces(format, start, end).flatMap((piece) => piece.split(/ (?=GMT)/))
}

export function pollTimeRange(format: ReturnType<typeof zoned>, start: string, end: string) {
  return pollTimePieces(format, start, end).join(' ')
}
