import { type KeyboardEvent, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'

export function useShellDisclosure<Panel extends HTMLElement = HTMLElement>({
  compact,
  navigationOpen,
}: {
  compact: boolean
  navigationOpen: boolean
}) {
  const [open, setOpen] = useState(false)
  const container = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const focusAfterClose = useRef<HTMLElement | null>(null)
  const panel = useRef<Panel>(null)
  const panelId = useId()
  const wasCompact = useRef(compact)

  useLayoutEffect(() => {
    // A touch activation need not focus the toggle, so focus changes alone
    // cannot reset the disclosure when its parent hides or changes layout.
    if ((compact && !navigationOpen) || wasCompact.current !== compact) setOpen(false)
    wasCompact.current = compact
  }, [compact, navigationOpen])

  useLayoutEffect(() => {
    if (!compact || !navigationOpen || !open) return
    // Keyboard users can Tab into the panel immediately, before an animation would finish.
    const instant =
      window.matchMedia('(prefers-reduced-motion: reduce)').matches ||
      document.activeElement?.matches(':focus-visible')
    panel.current?.scrollIntoView?.({ block: 'nearest', behavior: instant ? 'instant' : 'smooth' })
  }, [compact, navigationOpen, open])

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
      if (compact && event instanceof FocusEvent && target instanceof HTMLElement) {
        // Pointer focus precedes click. Collapsing now can move the pressed
        // control (notably Account menu below Integrations) out from under the tap.
        if (target.matches(':active:not(:focus-visible)')) return
        if (
          event.relatedTarget instanceof Node &&
          container.current?.contains(event.relatedTarget) &&
          target.matches(':focus-visible')
        ) {
          focusAfterClose.current = target
        }
      }
      setOpen(false)
    }
    // A swipe can start outside the inline panel. Wait for a tap, since scrolling
    // cancels the pointer after pointerdown and does not dispatch a click.
    const outsideEvent = compact ? 'click' : 'pointerdown'
    // Capture the tap before the other toggle opens and measures its panel.
    document.addEventListener(outsideEvent, closeOutside, { capture: compact })
    document.addEventListener('focusin', closeOutside)
    return () => {
      document.removeEventListener(outsideEvent, closeOutside, { capture: compact })
      document.removeEventListener('focusin', closeOutside)
    }
  }, [open, compact])

  return {
    open,
    panelProps: { ref: panel, id: panelId },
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
