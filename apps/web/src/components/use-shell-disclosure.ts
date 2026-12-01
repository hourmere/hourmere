import { type KeyboardEvent, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'

export function useShellDisclosure({ revealFocusOnClose = false } = {}) {
  const [open, setOpen] = useState(false)
  const container = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const focusAfterClose = useRef<HTMLElement | null>(null)
  const panelId = useId()

  function closeAndRestoreFocus() {
    setOpen(false)
    trigger.current?.focus()
  }

  useLayoutEffect(() => {
    const target = focusAfterClose.current
    focusAfterClose.current = null
    if (open || !target || target !== document.activeElement) return

    // Collapsing an inline panel can shift the focused control out of view after native Tab scrolls.
    const { top, bottom } = target.getBoundingClientRect()
    if (bottom <= 0 || top >= window.innerHeight) target.scrollIntoView({ block: 'nearest' })
  }, [open])

  useEffect(() => {
    if (!open) return
    function closeOutside(event: Event) {
      const target = event.target
      if (!(target instanceof Node) || container.current?.contains(target)) return
      if (
        revealFocusOnClose &&
        event instanceof FocusEvent &&
        event.relatedTarget instanceof Node &&
        container.current?.contains(event.relatedTarget) &&
        target instanceof HTMLElement &&
        target.matches(':focus-visible')
      ) {
        focusAfterClose.current = target
      }
      setOpen(false)
    }
    document.addEventListener('pointerdown', closeOutside)
    document.addEventListener('focusin', closeOutside)
    return () => {
      document.removeEventListener('pointerdown', closeOutside)
      document.removeEventListener('focusin', closeOutside)
    }
  }, [open, revealFocusOnClose])

  return {
    open,
    panelId,
    closeAndRestoreFocus,
    triggerProps: {
      ref: trigger,
      'aria-controls': panelId,
      'aria-expanded': open,
      onClick: () => setOpen(!open),
    },
    containerProps: {
      ref: container,
      onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
        if (open && event.key === 'Escape' && !event.defaultPrevented) {
          event.preventDefault()
          event.stopPropagation()
          closeAndRestoreFocus()
        }
      },
    },
  }
}
