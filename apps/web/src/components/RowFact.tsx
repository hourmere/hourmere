import type { ReactNode } from 'react'

/**
 * One detail of a compact list row, with the name a table's column header would have given it.
 * The name is only read aloud unless the value alone would be unclear to someone looking.
 */
export function RowFact({
  label,
  showLabel = false,
  className,
  children,
}: {
  label: string
  showLabel?: boolean
  className?: string
  children: ReactNode
}) {
  return (
    <span className={className}>
      {/* The space belongs to the name, so that a hidden one leaves no gap. */}
      <span className={showLabel ? undefined : 'visually-hidden'}>{`${label} `}</span>
      {children}
    </span>
  )
}
