import { Fragment } from 'react'
import { dateTimeRangePieces, type zoned } from '../format.ts'

/**
 * Dates and times that move to the next line whole. Text only breaks inside a piece that is
 * wider than its container, or never with `whole`, for a container that grows or scrolls.
 */
export function DateTimePieces({
  pieces,
  dateTime,
  whole = false,
}: {
  pieces: readonly string[]
  dateTime: string
  whole?: boolean
}) {
  return (
    <time dateTime={dateTime} className={whole ? 'date-time' : 'date-time date-time-fit'}>
      {pieces.map((piece, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: positions identify the parts of one time
        <Fragment key={index}>
          {index > 0 && ' '}
          <span>{piece}</span>
        </Fragment>
      ))}
    </time>
  )
}

/** A booking's start and end, with the date once when they share it, as the booking lists do. */
export function DateTimeRange({
  start,
  end,
  format,
}: {
  start: string
  end: string
  format: ReturnType<typeof zoned>
}) {
  return <DateTimePieces dateTime={start} pieces={dateTimeRangePieces(format, start, end)} />
}
