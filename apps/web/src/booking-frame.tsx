import { publicBookingPath } from '@hourmere/core/embed'
import { explicitLanguage } from '@hourmere/core/language'
import type { Middleware } from 'openapi-fetch'
import { lazy, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router'
import { api } from './api/client.ts'
import { usePageTitle } from './hooks.ts'
import { MemoryLanguage, useDocumentLanguage, useI18n } from './i18n/runtime.tsx'
import { BookingFrameContext } from './public/embed-context.ts'
import '@hourmere/design-tokens/tokens.css'
import './styles.css'

// This entry has no application router, session layout, service worker or widget channel.
const BookingPage = lazy(async () => ({
  default: (await import('./public/BookingPage.tsx')).BookingPage,
}))

function Unavailable({ page }: { page: URL }) {
  const { locale, t } = useI18n()
  useDocumentLanguage(locale)
  usePageTitle('This booking link is unavailable')
  return (
    <main className="page-status">
      <p role="alert">{t('This booking link is unavailable')}</p>
      <a className="button" href={page.href} target="_blank" rel="noopener noreferrer">
        {t('Open on Hourmere')}
      </a>
    </main>
  )
}

/** Compare against the document the server admitted, including changes before JS loaded. */
export function mountBookingFrame(root: HTMLElement, reload = () => location.reload()) {
  const { booking, context } = root.dataset
  if (window.parent === window || !booking?.startsWith('%2F') || !context) return
  let page: URL
  try {
    page = new URL(decodeURIComponent(booking), location.origin)
  } catch {
    return
  }
  if (page.origin !== location.origin || publicBookingPath(page.pathname) !== page.pathname) return
  const initial = `/booking/frame${page.pathname}?context=${context}`
  if (location.pathname + location.search !== initial) {
    reload()
    return
  }

  const tree = createRoot(root)
  const language = explicitLanguage(page.searchParams.get('language'))
  let stopped = false
  function readmit() {
    stopped = true
    tree.render(null)
    reload()
  }
  function checkAddress() {
    if (location.pathname + location.search !== initial) readmit()
  }
  function restore(event: PageTransitionEvent) {
    if (event.persisted) readmit()
  }
  window.addEventListener('popstate', checkAddress)
  window.addEventListener('pageshow', restore)
  // pushState and replaceState do not emit popstate.
  const original = { pushState: history.pushState, replaceState: history.replaceState }
  for (const method of ['pushState', 'replaceState'] as const) {
    history[method] = (...args) => {
      original[method].apply(history, args)
      checkAddress()
    }
  }
  const anonymous: Middleware = {
    onRequest({ request }) {
      checkAddress()
      const url = new URL(request.url)
      const discovery = url.pathname === '/api/v1/instance' && request.method === 'GET'
      if (
        stopped ||
        url.origin !== location.origin ||
        (!discovery && !url.pathname.startsWith('/api/v1/public/'))
      )
        throw new Error('Booking frame unavailable')
      request.headers.delete('Authorization')
      if (!discovery) request.headers.set('X-Hourmere-Booking-Context', context)
      return new Request(request, {
        credentials: 'omit',
        cache: 'no-store',
        mode: 'same-origin',
        redirect: 'error',
        // Omit Referer without making the browser serialize the write Origin as null.
        referrer: '',
        referrerPolicy: 'same-origin',
      })
    },
    onResponse({ request, response }) {
      if (!stopped && !request.signal.aborted && response.headers.has('X-Hourmere-Frame-Invalid')) {
        stopped = true
        tree.render(
          <MemoryLanguage language={language}>
            <Unavailable page={page} />
          </MemoryLanguage>,
        )
      }
    },
  }
  api.use(anonymous)
  tree.render(
    <MemoryLanguage language={language}>
      <MemoryRouter initialEntries={[page.pathname + page.search]}>
        <BookingFrameContext value={true}>
          <Suspense fallback={null}>
            <Routes>
              <Route path="/:handle/:slug" element={<BookingPage />} />
              <Route path="/team/:teamSlug/:slug" element={<BookingPage team />} />
            </Routes>
          </Suspense>
        </BookingFrameContext>
      </MemoryRouter>
    </MemoryLanguage>,
  )
  return () => {
    stopped = true
    tree.unmount()
    api.eject(anonymous)
    window.removeEventListener('popstate', checkAddress)
    window.removeEventListener('pageshow', restore)
    Object.assign(history, original)
  }
}

const root = document.getElementById('root')
if (root) mountBookingFrame(root)
