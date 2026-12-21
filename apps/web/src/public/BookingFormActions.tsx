import { type ReactNode, useLayoutEffect, useRef } from 'react'
import { useEmbedded } from './embed-context.ts'
import './BookingFormActions.css'

const phone = 'screen and (max-width: 639px)'

/** Keep one native submit control in form order, including when docked on a phone. */
export function BookingFormActions({ active, children }: { active: boolean; children: ReactNode }) {
  const bar = useRef<HTMLDivElement>(null)
  const embedded = useEmbedded()

  useLayoutEffect(() => {
    if (!active || embedded) return
    const action = bar.current
    const page = action?.closest('.public')
    const media = window.matchMedia?.(phone)
    if (!action || !page || !media) return

    const root = document.documentElement
    const viewport = window.visualViewport
    const details = action.closest('.booking-page .details-step')
    const heading = details?.querySelector('.step-title')
    const email = details?.querySelector('[data-field="email"]')
    let frame = 0
    let touching = false
    let pendingPosition = false
    let pendingFocus = false
    let releaseTimer: number | undefined

    // A zero-height visual viewport hasn't supplied its first measurement yet.
    const visibleHeight = () => viewport?.height || window.innerHeight

    const undock = () => {
      action.removeAttribute('data-docked')
      root.style.removeProperty('--booking-actions-height')
    }

    const reset = () => {
      undock()
      action.removeAttribute('data-viewport-constrained')
      root.style.removeProperty('--booking-viewport-inset')
    }

    const position = () => {
      if (touching) {
        pendingPosition = true
        return
      }
      pendingPosition = false
      // A fractional rounding error at initial scale isn't a pinch zoom.
      const scale = viewport?.scale || 1
      if (!media.matches || Math.abs(scale - 1) > 0.001) {
        reset()
        return
      }
      const height = visibleHeight()
      const inset = Math.max(0, window.innerHeight - height - (viewport?.offsetTop ?? 0))
      // Keep the keyboard inset when the submit button returns to normal form flow.
      action.toggleAttribute('data-viewport-constrained', height < window.innerHeight)
      root.style.setProperty('--booking-viewport-inset', `${inset}px`)
      action.dataset.docked = ''
      const barHeight = action.getBoundingClientRect().height
      // A short screen can fit the bar but leave Email straddling its top
      // edge when the heading lands at its scroll margin. Use relative
      // positions so scrolling the document never changes this decision.
      const contactHeight =
        heading && email
          ? email.getBoundingClientRect().bottom -
            heading.getBoundingClientRect().top +
            Number.parseFloat(getComputedStyle(heading).scrollMarginTop)
          : 0
      if (barHeight > height / 4 || contactHeight + barHeight > height) {
        undock()
        return
      }
      root.style.setProperty('--booking-actions-height', `${barHeight}px`)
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
        const docked = action.hasAttribute('data-docked')
        if (
          !(docked || action.hasAttribute('data-viewport-constrained')) ||
          !(focused instanceof HTMLElement) ||
          !page.contains(focused) ||
          (docked && action.contains(focused))
        )
          return
        const field = focused.getBoundingClientRect()
        if (field.height <= 0) return
        const viewportTop = viewport?.offsetTop ?? 0
        const availableBottom = docked
          ? action.getBoundingClientRect().top
          : viewportTop + visibleHeight()
        const targetTop = Math.max(
          viewportTop + 8,
          Math.min(field.top, availableBottom - field.height - 8),
        )
        const delta = field.top - targetTop
        if (delta !== 0) window.scrollBy({ top: delta, behavior: 'instant' })
      })
    }

    const resize = () => {
      position()
      revealFocus()
    }

    // Keep hit targets stationary through the compatibility click, which can
    // follow touchend. Never prevent the native focus, scroll or submit action.
    const startTouch = () => {
      window.clearTimeout(releaseTimer)
      touching = true
      // Bottom anchoring alone would still follow a layout viewport resize.
      if (action.hasAttribute('data-docked')) {
        action.style.top = `${action.getBoundingClientRect().top}px`
        action.style.bottom = 'auto'
      }
    }
    const release = () => {
      if (!touching) return
      window.clearTimeout(releaseTimer)
      touching = false
      action.style.removeProperty('top')
      action.style.removeProperty('bottom')
      if (pendingPosition) position()
      if (pendingFocus) revealFocus()
      pendingFocus = false
    }
    const endTouch = (event: TouchEvent) => {
      // Scrolling and long presses may end without a click.
      if (event.touches.length === 0) releaseTimer = window.setTimeout(release, 500)
    }

    resize()
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(resize)
    observer?.observe(action)
    media.addEventListener('change', resize)
    window.addEventListener('resize', resize)
    viewport?.addEventListener('resize', resize)
    viewport?.addEventListener('scroll', position)
    page.addEventListener('focusin', revealFocus)
    window.addEventListener('touchstart', startTouch, { capture: true, passive: true })
    window.addEventListener('touchend', endTouch, true)
    window.addEventListener('touchcancel', release, true)
    window.addEventListener('click', release)
    return () => {
      observer?.disconnect()
      media.removeEventListener('change', resize)
      window.removeEventListener('resize', resize)
      viewport?.removeEventListener('resize', resize)
      viewport?.removeEventListener('scroll', position)
      page.removeEventListener('focusin', revealFocus)
      window.removeEventListener('touchstart', startTouch, true)
      window.removeEventListener('touchend', endTouch, true)
      window.removeEventListener('touchcancel', release, true)
      window.removeEventListener('click', release)
      window.clearTimeout(releaseTimer)
      action.style.removeProperty('top')
      action.style.removeProperty('bottom')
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
