import {
  type CSSProperties,
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { useLocation } from 'react-router'
import { embedQueryLanguage } from '../embed/query-language.ts'
import { EmbedLanguage } from '../i18n/runtime.tsx'
import { BookingPage } from './BookingPage.tsx'
import { EmbeddedContext, embedMessageContext } from './embed-context.ts'
import { EmbedPaletteContext, readEmbedTheme } from './embed-theme.ts'
import './embed.css'

function EmbedFrame({ children }: { children: ReactNode }) {
  const [language] = useState(() => embedQueryLanguage(window.location.search))
  const { search } = useLocation()
  const [theme] = useState(() => readEmbedTheme(search))
  const root = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!theme.scheme) return
    const html = document.documentElement
    html.dataset.embedColorScheme = theme.scheme
    return () => {
      delete html.dataset.embedColorScheme
    }
  }, [theme.scheme])
  useEffect(() => {
    for (const warning of theme.warnings) console.warn(warning)
  }, [theme.warnings])
  useEffect(() => {
    const target = embedMessageContext(),
      element = root.current
    if (!target || !element) return
    const size = () =>
      window.parent.postMessage(
        {
          type: 'hourmere:resize',
          id: target.id,
          height: Math.min(2000, Math.max(240, Math.ceil(element.getBoundingClientRect().height))),
        },
        target.origin,
      )
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(size) : undefined
    const onEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault()
        window.parent.postMessage({ type: 'hourmere:close', id: target.id }, target.origin)
      }
    }
    window.addEventListener('keydown', onEscape)
    observer?.observe(element)
    window.addEventListener('resize', size)
    size()
    return () => {
      window.removeEventListener('keydown', onEscape)
      observer?.disconnect()
      window.removeEventListener('resize', size)
    }
  }, [])
  return (
    <EmbeddedContext.Provider value={true}>
      <EmbedPaletteContext.Provider value={theme}>
        <EmbedLanguage language={language}>
          <div
            ref={root}
            className="embed-content"
            data-embed-radius={theme.radius}
            style={
              theme.hostFont ? ({ '--embed-font': theme.hostFont } as CSSProperties) : undefined
            }
          >
            {children}
          </div>
        </EmbedLanguage>
      </EmbedPaletteContext.Provider>
    </EmbeddedContext.Provider>
  )
}
export function EmbeddedBookingPage() {
  return (
    <EmbedFrame>
      <BookingPage />
    </EmbedFrame>
  )
}
export function EmbeddedTeamBookingPage() {
  return (
    <EmbedFrame>
      <BookingPage team />
    </EmbedFrame>
  )
}
