import { type ReactNode, useLayoutEffect, useRef } from 'react'
import { useEmbedded } from './embed-context.ts'
import './BookingFormActions.css'

const phone = 'screen and (max-width: 639px)'

/** Keep the submit button in flow. Safari can move a fixed bar under a tap as its toolbar changes. */
export function BookingFormActions({ active, children }: { active: boolean; children: ReactNode }) {
  const bar = useRef<HTMLDivElement>(null)
  const embedded = useEmbedded()

  useLayoutEffect(() => {
    if (!active || embedded) return
    const action = bar.current
    const page = action?.closest('.public')
    const media = window.matchMedia?.(phone)
    const viewport = window.visualViewport
    if (!action || !page || !media || !viewport) return

    const root = document.documentElement
    let frame = 0
    let touching = false
    let pendingInset = false
    let pendingFocus = false
    let releaseTimer: number | undefined

    const reset = () => {
      action.removeAttribute('data-viewport-constrained')
      root.style.removeProperty('--booking-viewport-inset')
    }

    // Only extend the scroll range below the page when the keyboard limits it.
    const updateInset = () => {
      if (touching) {
        pendingInset = true
        return
      }
      pendingInset = false
      const height = viewport.height
      if (
        !media.matches ||
        !height ||
        height >= window.innerHeight ||
        Math.abs(viewport.scale - 1) > 0.001
      ) {
        reset()
        return
      }
      const inset = Math.max(0, window.innerHeight - height - viewport.offsetTop)
      action.dataset.viewportConstrained = ''
      root.style.setProperty('--booking-viewport-inset', `${inset}px`)
    }

    const revealFocus = () => {
      cancelAnimationFrame(frame)
      // Native focus scrolling does not consistently respect the root's scroll padding.
      frame = requestAnimationFrame(() => {
        if (touching) {
          pendingFocus = true
          return
        }
        const focused = document.activeElement
        if (
          !action.hasAttribute('data-viewport-constrained') ||
          !(focused instanceof HTMLElement) ||
          !page.contains(focused)
        )
          return
        const field = focused.getBoundingClientRect()
        if (field.height <= 0) return
        const viewportTop = viewport.offsetTop
        const availableBottom = viewportTop + viewport.height
        const targetTop = Math.max(
          viewportTop + 8,
          Math.min(field.top, availableBottom - field.height - 8),
        )
        const delta = field.top - targetTop
        if (delta !== 0) window.scrollBy({ top: delta, behavior: 'instant' })
      })
    }

    const resize = () => {
      updateInset()
      revealFocus()
    }

    // Defer even keyboard-driven scrolling until the tap's compatibility click.
    const startTouch = (event: PointerEvent) => {
      if (!event.isPrimary || event.pointerType === 'mouse') return
      window.clearTimeout(releaseTimer)
      touching = true
    }
    const release = () => {
      if (!touching) return
      window.clearTimeout(releaseTimer)
      touching = false
      if (pendingInset) updateInset()
      if (pendingFocus) revealFocus()
      pendingFocus = false
    }
    const endTouch = (event: PointerEvent) => {
      // A long press may end without a click.
      if (touching && event.isPrimary) releaseTimer = window.setTimeout(release, 500)
    }

    resize()
    media.addEventListener('change', resize)
    window.addEventListener('resize', resize)
    viewport.addEventListener('resize', resize)
    viewport.addEventListener('scroll', updateInset)
    page.addEventListener('focusin', revealFocus)
    window.addEventListener('pointerdown', startTouch, true)
    window.addEventListener('pointerup', endTouch, true)
    window.addEventListener('pointercancel', release, true)
    window.addEventListener('click', release)
    return () => {
      media.removeEventListener('change', resize)
      window.removeEventListener('resize', resize)
      viewport.removeEventListener('resize', resize)
      viewport.removeEventListener('scroll', updateInset)
      page.removeEventListener('focusin', revealFocus)
      window.removeEventListener('pointerdown', startTouch, true)
      window.removeEventListener('pointerup', endTouch, true)
      window.removeEventListener('pointercancel', release, true)
      window.removeEventListener('click', release)
      window.clearTimeout(releaseTimer)
      cancelAnimationFrame(frame)
      reset()
    }
  }, [active, embedded])

  return (
    <div className="booking-form-actions" ref={bar}>
      {children}
    </div>
  )
}
