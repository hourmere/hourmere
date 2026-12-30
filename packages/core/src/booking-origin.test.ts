import { expect, it } from 'vitest'
import { bookingOrigin } from './booking-origin.ts'

const main = 'https://hourmere.app'
const alias = 'meet.customer.org'

it('allows only full-page invitations on an active alias', () => {
  for (const purpose of ['share', 'slot', 'open'] as const) {
    expect(bookingOrigin(main, purpose, alias)).toBe(`https://${alias}`)
    expect(bookingOrigin(main, purpose)).toBe(main)
  }
  for (const purpose of ['embed', 'canonical', 'manage', 'host'] as const)
    expect(bookingOrigin(main, purpose, alias)).toBe(main)
})
