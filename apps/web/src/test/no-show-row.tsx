import type { NoShowRowProps, useNoShowRow } from '../pages/bookings/NoShowAttendees.tsx'

/** Renders the row hook's three parts, so that it can be tested without a bookings page. */
export function NoShowRow({ useRow, ...props }: NoShowRowProps & { useRow: typeof useNoShowRow }) {
  const { tag, action, details } = useRow(props)
  return (
    <>
      {tag}
      {action}
      {details}
    </>
  )
}
