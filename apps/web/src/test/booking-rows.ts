import { screen, within } from '@testing-library/react'

/**
 * A bookings row is named by its invitee and what was booked ("Grace Hopper Intro call"); the
 * tests tell rows apart by the second part.
 */
export const bookingName = (event: string) =>
  new RegExp(`(^|\\s)${event.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`)

/** The row of a list that holds this control. */
export function rowOf(control: Element): HTMLElement {
  const row = control.closest('li.row')
  if (!(row instanceof HTMLElement)) throw new Error('The control is not in a list row')
  return row
}

/** What was booked, row by row. */
export const bookingEvents = () =>
  [...document.querySelectorAll('.booking-row .booking-event')].map((event) => event.textContent)

export const findBooking = (event: string) =>
  screen.findByRole('link', { name: bookingName(event) })
export const getBooking = (event: string) => screen.getByRole('link', { name: bookingName(event) })
export const queryBooking = (event: string) =>
  screen.queryByRole('link', { name: bookingName(event) })
export const inRow = (control: Element) => within(rowOf(control))
