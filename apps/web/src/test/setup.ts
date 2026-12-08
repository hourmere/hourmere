import { cleanup } from '@testing-library/react'
import { afterEach, vi } from 'vitest'
import { primeTestCatalogues } from '../i18n/catalogues.fixture.ts'
import { resetLanguagePreference } from '../i18n/store.ts'
import { takeUnexpectedRequests } from './unexpected-requests.ts'

primeTestCatalogues()

afterEach(() => {
  cleanup()
  try {
    localStorage.removeItem('hourmere-language')
    localStorage.removeItem('hourmere-visitor-time-zone')
    localStorage.removeItem('hourmere-visitor-time-preferences')
    // biome-ignore lint/suspicious/noDocumentCookie: clear only the language preference created by this test
    document.cookie = 'hourmere-language=; Path=/; Max-Age=0'
  } catch {
    /* Storage denial tests restore their own mocks. */
  }
  resetLanguagePreference()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  const unexpected = takeUnexpectedRequests()
  if (unexpected.length) {
    throw new Error(`requests the test did not script: ${unexpected.join(', ')}`)
  }
})
