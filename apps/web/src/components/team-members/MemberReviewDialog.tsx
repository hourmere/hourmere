import { type ReactNode, type RefObject, useLayoutEffect, useRef } from 'react'

/** The review can be long. Start at its title, before consequences and actions. */
export function MemberReviewDialog({
  id,
  className,
  headingId,
  heading,
  busy,
  onCancel,
  children,
}: {
  id?: string
  className: string
  headingId: string
  heading: RefObject<HTMLHeadingElement | null>
  busy: boolean
  onCancel: () => void
  children: ReactNode
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const element = dialog.current
    if (!element) return
    if (typeof element.showModal === 'function') element.showModal()
    else element.setAttribute('open', '')
    heading.current?.focus()
    return () => element.close?.()
  }, [heading])

  return (
    <dialog
      ref={dialog}
      id={id}
      className={`one-time-link-dialog ${className}`}
      aria-labelledby={headingId}
      aria-busy={busy}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return
        event.preventDefault()
        event.stopPropagation()
        if (!busy) onCancel()
      }}
      onCancel={(event) => {
        if (event.target !== event.currentTarget) return
        event.preventDefault()
        if (!busy) onCancel()
      }}
    >
      {children}
    </dialog>
  )
}
