import { type KeyboardEvent, type PointerEvent, useId, useRef, useState } from 'react'
import { useAdminTimePreferences } from '../admin-time-preferences.ts'
import type { Schemas } from '../api/client.ts'
import { useI18n } from '../i18n/runtime.tsx'
import { firstDayOfWeek } from '../time-preferences.ts'

const actions = [
  ['created', 'Bookings created'],
  ['rescheduled', 'Reschedules'],
  ['cancelled', 'Cancellations'],
] as const

type ActivityDay = Pick<
  Schemas['BookingActivity']['data'][number],
  'date' | (typeof actions)[number][0]
>

type Report = Pick<Schemas['BookingActivity'], 'data' | 'startDate' | 'endDate' | 'totals'>

const KEYBOARD_INSTRUCTIONS =
  'Use the arrow keys to move by day, Home or End to jump, and Escape to leave the chart.'

export function shapeBookingActions(days: readonly ActivityDay[]) {
  const series = actions.map(([action, label]) => ({
    action,
    label,
    points: days.map((day) => ({ date: day.date, count: day[action] })),
  }))
  return {
    series,
    maxCount: Math.max(0, ...series.flatMap(({ points }) => points.map(({ count }) => count))),
  }
}

export function BookingActionCharts({
  report,
  tableId,
  displayLocale,
  range,
}: {
  report: Report
  tableId: string
  displayLocale: string
  range: string
}) {
  const { t } = useI18n()
  const { weekStart } = useAdminTimePreferences()
  const headingId = useId()
  const instructionsId = useId()
  const tableLink = useRef<HTMLAnchorElement>(null)
  const { series, maxCount } = shapeBookingActions(report.data)
  const number = new Intl.NumberFormat(displayLocale).format
  const shortDay = new Intl.DateTimeFormat(displayLocale, {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  }).format
  const longDay = new Intl.DateTimeFormat(displayLocale, {
    dateStyle: 'full',
    timeZone: 'UTC',
  }).format
  const firstWeekday = firstDayOfWeek(displayLocale, weekStart)
  const weekStarts = report.data.flatMap(({ date }, index) =>
    index > 0 && new Date(date).getUTCDay() === firstWeekday ? [index] : [],
  )

  return (
    <section className="analytics-charts" aria-labelledby={headingId}>
      <h3 id={headingId}>{t('Booking actions over time')}</h3>
      {maxCount === 0 ? (
        <p>
          {t(
            report.totals.noShows === 0
              ? 'No booking activity was recorded in this range.'
              : 'No booking actions were recorded in this range.',
          )}
        </p>
      ) : (
        <>
          <p className="hint">
            {t('The charts share a count scale. See the daily table below for exact counts.')}
          </p>
          <p className="visually-hidden" id={instructionsId}>
            {t(KEYBOARD_INSTRUCTIONS)}
          </p>
          <div className="analytics-chart-grid">
            {series.map((chart) => (
              <BookingActionChart
                key={chart.action}
                chart={chart}
                total={report.totals[chart.action]}
                maxCount={maxCount}
                range={range}
                number={number}
                shortDay={shortDay}
                longDay={longDay}
                weekStarts={weekStarts}
                instructionsId={instructionsId}
                onExit={() => tableLink.current?.focus()}
              />
            ))}
          </div>
          <a className="analytics-table-link" ref={tableLink} href={`#${tableId}`}>
            {t('View daily booking activity table')}
          </a>
        </>
      )}
    </section>
  )
}

function BookingActionChart({
  chart: { label, points },
  total,
  maxCount,
  range,
  number,
  shortDay,
  longDay,
  weekStarts,
  instructionsId,
  onExit,
}: {
  chart: ReturnType<typeof shapeBookingActions>['series'][number]
  total: number
  maxCount: number
  range: string
  number: (value: number) => string
  shortDay: (date: Date) => string
  longDay: (date: Date) => string
  weekStarts: readonly number[]
  instructionsId: string
  onExit: () => void
}) {
  const { t } = useI18n()
  const captionId = useId()
  const summaryId = useId()
  const [keyboardIndex, setKeyboardIndex] = useState<number | null>(null)
  const [pointer, setPointer] = useState<{ index: number; type: 'hover' | 'touch' } | null>(null)
  const activeIndex = pointer?.index ?? keyboardIndex
  const action = t(label)
  const last = points.length - 1
  const peak = points.reduce<(typeof points)[number] | undefined>(
    (current, point) => (!current || point.count > current.count ? point : current),
    undefined,
  )
  const summary = peak?.count
    ? t('Total {total}. Peak: {date}, {count}.', {
        total: number(total),
        date: longDay(new Date(peak.date)),
        count: number(peak.count),
      })
    : t('Total {total}. No activity in this chart.', { total: number(total) })

  function dayText(index: number | null) {
    const point = index === null ? undefined : points[index]
    return point
      ? t('{date}. {action}: {count}.', {
          date: longDay(new Date(point.date)),
          action,
          count: number(point.count),
        })
      : ''
  }

  function selectWithKeyboard(event: KeyboardEvent<HTMLDivElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    const index = keyboardIndex ?? activeIndex ?? 0
    let next: number
    switch (event.key) {
      case 'ArrowLeft':
      case 'ArrowDown':
        next = Math.max(0, index - 1)
        break
      case 'ArrowRight':
      case 'ArrowUp':
        next = Math.min(last, index + 1)
        break
      case 'Home':
        next = 0
        break
      case 'End':
        next = last
        break
      case 'Escape':
        event.preventDefault()
        onExit()
        return
      default:
        return
    }
    event.preventDefault()
    setPointer(null)
    setKeyboardIndex(next)
  }

  function pointerIndex(event: PointerEvent<HTMLDivElement>) {
    const { left, width } = event.currentTarget.getBoundingClientRect()
    return Math.max(0, Math.min(last, Math.floor(((event.clientX - left) / width) * points.length)))
  }

  const barWidth = Math.min(0.8, points.length / 8)
  const firstPoint = points[0]
  const lastPoint = points[last]
  return (
    <figure
      className="analytics-chart"
      onPointerLeave={() => setPointer((current) => (current?.type === 'hover' ? null : current))}
    >
      <figcaption id={captionId}>{action}</figcaption>
      <p id={summaryId} hidden>
        {range}. {summary}
      </p>
      <div className="analytics-chart-plot">
        <div className="analytics-chart-counts" aria-hidden="true">
          <span>{number(maxCount)}</span>
          <span>{number(0)}</span>
        </div>
        <div
          className="analytics-chart-surface"
          role="application"
          // biome-ignore lint/a11y/noNoninteractiveTabindex: this chart provides scoped keyboard navigation
          tabIndex={0}
          aria-labelledby={captionId}
          aria-describedby={`${summaryId} ${instructionsId}`}
          onFocus={(event) => {
            if (event.currentTarget.matches(':focus-visible')) {
              setPointer(null)
              setKeyboardIndex(0)
            }
          }}
          onBlur={() => {
            setKeyboardIndex(null)
            setPointer(null)
          }}
          onKeyDown={selectWithKeyboard}
          onPointerMove={(event) => {
            if (event.pointerType === 'touch') return
            const index = pointerIndex(event)
            setPointer((current) =>
              current?.type === 'hover' && current.index === index
                ? current
                : { index, type: 'hover' },
            )
          }}
          onPointerUp={(event) => {
            if (event.pointerType !== 'touch') return
            const index = pointerIndex(event)
            setKeyboardIndex(null)
            setPointer((current) =>
              current?.type === 'touch' && current.index === index
                ? null
                : { index, type: 'touch' },
            )
          }}
        >
          <svg
            aria-hidden="true"
            viewBox={`0 0 ${points.length} ${maxCount}`}
            preserveAspectRatio="none"
          >
            {weekStarts.map((index) => (
              <line
                className="analytics-chart-week-start"
                key={index}
                x1={index}
                x2={index}
                y1={0}
                y2={maxCount}
                vectorEffect="non-scaling-stroke"
              />
            ))}
            {points.map(({ date, count }, index) =>
              count > 0 ? (
                <rect
                  key={date}
                  x={index + (1 - barWidth) / 2}
                  y={maxCount - count}
                  width={barWidth}
                  height={count}
                />
              ) : null,
            )}
          </svg>
          {activeIndex !== null && (
            <span
              aria-hidden="true"
              className="analytics-chart-indicator"
              style={{ left: `${((activeIndex + 0.5) / points.length) * 100}%` }}
            />
          )}
        </div>
        <div className="analytics-chart-dates" aria-hidden="true">
          {firstPoint && <span>{shortDay(new Date(firstPoint.date))}</span>}
          {last > 0 && lastPoint && <span>{shortDay(new Date(lastPoint.date))}</span>}
        </div>
      </div>
      <div className="analytics-chart-readout" aria-hidden="true">
        {activeIndex !== null && (
          <div className="analytics-chart-tooltip">{dayText(activeIndex)}</div>
        )}
        {/* The chart is already described by the shared instructions; this copy is for the eye. */}
        {keyboardIndex !== null && (
          <p className="analytics-chart-instructions">{t(KEYBOARD_INSTRUCTIONS)}</p>
        )}
      </div>
      <div className="visually-hidden" role="status" aria-live="polite" aria-atomic="true">
        {dayText(keyboardIndex)}
      </div>
    </figure>
  )
}
