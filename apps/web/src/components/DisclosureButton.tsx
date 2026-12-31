import type { ReactNode } from 'react'

/** The row of a disclosure whose section is loaded on opening, or guarded on closing. */
export function DisclosureButton({
  open,
  controls,
  disabled,
  onToggle,
  children,
}: {
  open: boolean
  /** The id of the section it opens. */
  controls: string
  disabled?: boolean
  onToggle: () => void
  children: ReactNode
}) {
  return (
    <button
      type="button"
      className="disclosure-button"
      aria-expanded={open}
      aria-controls={controls}
      disabled={disabled}
      onClick={onToggle}
    >
      {children}
    </button>
  )
}
