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
    let frame = 0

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
      if (!media.matches || (viewport && viewport.scale !== 1)) {
        reset()
        return
      }
      const height = viewport?.height ?? window.innerHeight
      const inset = Math.max(0, window.innerHeight - height - (viewport?.offsetTop ?? 0))
      // Keep the keyboard inset when the submit button returns to normal form flow.
      action.toggleAttribute('data-viewport-constrained', height < window.innerHeight)
      root.style.setProperty('--booking-viewport-inset', `${inset}px`)
      action.dataset.docked = ''
      const barHeight = action.getBoundingClientRect().height
      if (barHeight > height / 4) {
        undock()
        return
      }
      root.style.setProperty('--booking-actions-height', `${barHeight}px`)
    }

    const revealFocus = () => {
      cancelAnimationFrame(frame)
      // Native focus scrolling does not consistently respect the root's scroll padding.
      frame = requestAnimationFrame(() => {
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
          : viewportTop + (viewport?.height ?? window.innerHeight)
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

    resize()
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(resize)
    observer?.observe(action)
    media.addEventListener('change', resize)
    window.addEventListener('resize', resize)
    viewport?.addEventListener('resize', resize)
    viewport?.addEventListener('scroll', position)
    page.addEventListener('focusin', revealFocus)
    return () => {
      observer?.disconnect()
      media.removeEventListener('change', resize)
      window.removeEventListener('resize', resize)
      viewport?.removeEventListener('resize', resize)
      viewport?.removeEventListener('scroll', position)
      page.removeEventListener('focusin', revealFocus)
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
