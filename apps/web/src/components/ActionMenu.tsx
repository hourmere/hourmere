import './ActionMenu.css'
import {
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { Link } from 'react-router'
import { useI18n } from '../i18n/runtime.tsx'

export type MenuAction = {
  key: string
  label: ReactNode
  /** Only when the visible label needs the record's name added. */
  accessibleLabel?: string
  /** For an action that a wide list row already shows as a button or link of its own. */
  narrowOnly?: boolean
  danger?: boolean
  /** The label contains user content, so it may need several lines. */
  long?: boolean
} & (
  | { to: string }
  | {
      disabled?: boolean
      describedBy?: string | undefined
      /** Receives the menu's trigger, where focus belongs once the action is over. */
      onSelect: (trigger: HTMLButtonElement | null) => void
    }
)

function availableItems(menu: HTMLElement) {
  return Array.from(menu.querySelectorAll<HTMLElement>('[role=menuitem]:not(:disabled)')).filter(
    (item) => getComputedStyle(item).display !== 'none',
  )
}

/** The "…" menu at the end of a list row: one keyboard-operable menu for a record's actions. */
export function ActionMenu({
  name,
  actions,
  disabled = false,
  triggerRef,
}: {
  /** The record's name, which completes the names of the trigger and the menu. */
  name: string
  actions: MenuAction[]
  disabled?: boolean
  triggerRef?: RefObject<HTMLButtonElement | null>
}) {
  const { t } = useI18n()
  const initialItem = useRef<'first' | 'last'>('first')
  const [menu, setMenu] = useState(false)
  const menuOpenOnPress = useRef(false)
  const ownTrigger = useRef<HTMLButtonElement>(null)
  const trigger = triggerRef ?? ownTrigger
  const panel = useRef<HTMLSpanElement>(null)
  const container = useRef<HTMLSpanElement>(null)
  const menuId = useId()
  const label = t('More actions for {0}', { '0': name })

  useLayoutEffect(() => {
    const popup = panel.current
    const anchor = container.current
    if (!menu || !popup || !anchor) return

    // Place before focusing. The last row may have no scroll range left below it.
    const viewport = window.visualViewport
    const place = () => {
      const top = viewport?.offsetTop ?? 0
      const bottom = top + (viewport?.height ?? window.innerHeight)
      const rect = anchor.getBoundingClientRect()
      if (rect.bottom < top || rect.top > bottom) return false
      const margin = Number.parseFloat(getComputedStyle(popup).scrollMarginBottom) || 0
      const { height } = popup.getBoundingClientRect()
      const lastTop = bottom - margin - height
      // Prefer below, then above. In a short viewport the menu can overlap the trigger.
      const preferred = rect.bottom <= lastTop ? rect.bottom : rect.top - height
      popup.style.top = `${Math.max(top, Math.min(preferred, lastTop)) - rect.top}px`
      return true
    }
    if (!place()) {
      // The focused trigger may have scrolled away before an arrow key opened it.
      anchor.scrollIntoView({ block: 'nearest', behavior: 'instant' })
      place()
    }
    availableItems(popup)
      .at(initialItem.current === 'last' ? -1 : 0)
      ?.focus({ preventScroll: true })
    window.addEventListener('resize', place)
    viewport?.addEventListener('resize', place)
    return () => {
      window.removeEventListener('resize', place)
      viewport?.removeEventListener('resize', place)
    }
  }, [menu])

  useEffect(() => {
    if (!menu) return
    const outside = (event: Event) => {
      if (event.target instanceof Node && !container.current?.contains(event.target)) setMenu(false)
    }
    // Scrolling cancels a touch after pointerdown. Only a completed tap sends a click.
    const press = (event: PointerEvent) => {
      if (event.pointerType !== 'touch') outside(event)
    }
    document.addEventListener('pointerdown', press)
    document.addEventListener('click', outside)
    document.addEventListener('focusin', outside)
    return () => {
      document.removeEventListener('pointerdown', press)
      document.removeEventListener('click', outside)
      document.removeEventListener('focusin', outside)
    }
  }, [menu])

  if (actions.length === 0) return null
  return (
    <span
      // A wide row would open an empty menu if everything in it is already shown there.
      className={`action-menu${actions.every((action) => action.narrowOnly) ? ' row-narrow' : ''}`}
      ref={container}
    >
      <button
        ref={trigger}
        type="button"
        className="button row-icon action-menu-trigger"
        disabled={disabled || actions.every((action) => 'onSelect' in action && action.disabled)}
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={menu}
        aria-controls={menu ? menuId : undefined}
        onPointerDown={() => {
          // Safari can focus an ancestor and dismiss the menu before click, even after touch up.
          menuOpenOnPress.current = menu
        }}
        onPointerCancel={() => {
          menuOpenOnPress.current = false
        }}
        onClick={(event) => {
          initialItem.current = 'first'
          // Keyboard clicks have no preceding pointerdown and must ignore abandoned presses.
          const closingPress = event.detail > 0 && menuOpenOnPress.current
          menuOpenOnPress.current = false
          setMenu(!menu && !closingPress)
        }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            initialItem.current = event.key === 'ArrowUp' ? 'last' : 'first'
            setMenu(true)
          }
        }}
      >
        <span aria-hidden="true">…</span>
      </button>
      {menu && (
        <span
          ref={panel}
          id={menuId}
          className="action-menu-panel"
          role="menu"
          aria-label={label}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault()
              event.stopPropagation()
              setMenu(false)
              trigger.current?.focus()
            } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
              event.preventDefault()
              const items = availableItems(event.currentTarget)
              const index = items.indexOf(document.activeElement as HTMLElement)
              const next =
                event.key === 'Home'
                  ? 0
                  : event.key === 'End'
                    ? items.length - 1
                    : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
              items[next]?.focus()
            } else if (event.key === 'Tab') {
              setMenu(false)
              trigger.current?.focus()
            }
          }}
        >
          {actions.map((action) => {
            const item = {
              role: 'menuitem',
              tabIndex: -1,
              className:
                [
                  action.danger && 'action-menu-danger',
                  action.long && 'action-menu-long',
                  action.narrowOnly && 'row-narrow',
                ]
                  .filter(Boolean)
                  .join(' ') || undefined,
              'aria-label': action.accessibleLabel,
            }
            return 'to' in action ? (
              <Link key={action.key} {...item} to={action.to} onClick={() => setMenu(false)}>
                {action.label}
              </Link>
            ) : (
              <button
                key={action.key}
                {...item}
                type="button"
                disabled={action.disabled}
                aria-describedby={action.describedBy}
                onClick={() => {
                  setMenu(false)
                  action.onSelect(trigger.current)
                }}
              >
                {action.label}
              </button>
            )
          })}
        </span>
      )}
    </span>
  )
}
