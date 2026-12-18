import { explicitLanguage } from '@hourmere/core/language'
import { lazy, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, Route, Routes } from 'react-router'
import { api } from './api/client.ts'
import { MemoryLanguage } from './i18n/runtime.tsx'
import { BookingFrameContext } from './public/embed-context.ts'
import '@hourmere/design-tokens/tokens.css'
import './styles.css'

// This entry has no application router, session layout, service worker or widget channel.
const BookingPage = lazy(async () => ({
  default: (await import('./public/BookingPage.tsx')).BookingPage,
}))

function mount(root: HTMLElement, address: string, context: string) {
  const initial = location.pathname + location.search
  const page = new URL(address, location.origin)
  const tree = createRoot(root)
  let stopped = false
  function stop() {
    if (!stopped) tree.unmount()
    stopped = true
  }
  function checkAddress() {
    if (location.pathname + location.search !== initial) {
      stop()
      location.reload()
    }
  }
  window.addEventListener('popstate', checkAddress)
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) {
      stop()
      location.reload()
    }
  })
  // pushState and replaceState do not emit popstate.
  for (const method of ['pushState', 'replaceState'] as const) {
    const change = history[method].bind(history)
    history[method] = (...args) => {
      change(...args)
      checkAddress()
    }
  }
  api.use({
    onRequest({ request }) {
      checkAddress()
      const url = new URL(request.url)
      if (stopped || url.origin !== location.origin) throw new Error('Booking frame unavailable')
      if (url.pathname !== '/api/v1/instance')
        request.headers.set('X-Hourmere-Booking-Context', context)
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
    onResponse({ response }) {
      if (response.headers.has('X-Hourmere-Frame-Invalid')) stop()
    },
  })
  tree.render(
    <MemoryRouter initialEntries={[address]}>
      <MemoryLanguage language={explicitLanguage(page.searchParams.get('language'))}>
        <BookingFrameContext value={context}>
          <Suspense fallback={null}>
            <Routes>
              <Route path="/:handle/:slug" element={<BookingPage />} />
              <Route path="/team/:teamSlug/:slug" element={<BookingPage team />} />
            </Routes>
          </Suspense>
        </BookingFrameContext>
      </MemoryLanguage>
    </MemoryRouter>,
  )
}

const root = document.getElementById('root')
const context = new URLSearchParams(location.search).get('context')
if (window.parent !== window && root?.dataset.booking?.startsWith('%2F') && context) {
  mount(root, decodeURIComponent(root.dataset.booking), context)
}
