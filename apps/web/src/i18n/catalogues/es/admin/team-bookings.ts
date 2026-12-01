export const teamBookings = {
  // Team booking bulk cancellation
  'Select bookings to cancel': 'Seleccionar reservas para cancelar',
  'Select this page': 'Seleccionar esta página',
  'Exit selection': 'Salir de la selección',
  'Select booking: {event}, {time}': 'Seleccionar reserva: {event}, {time}',
  '{count} selected on this page (maximum {limit}).':
    'Reservas seleccionadas en esta página: {count} (máximo {limit}).',
  'Review cancellation': 'Revisar cancelación',
  'Refresh bookings': 'Actualizar reservas',
  'Review bulk cancellation': 'Revisar cancelación masiva',
  'Bulk cancellation status': 'Estado de la cancelación masiva',
  'View bulk cancellation': 'Ver cancelación masiva',
  'Retry submission': 'Reintentar el envío',
  'Cancel {count} booking': 'Cancelar {count} reserva',
  'Cancel {count} bookings': 'Cancelar {count} reservas',
  '{count} selected. {eligible} eligible to cancel.':
    'Reservas seleccionadas: {count}. Se pueden cancelar {eligible}.',
  'Cancellation is irreversible. Existing cancellation notifications will be queued as applicable. Some bookings may become ineligible before they are processed.':
    'La cancelación es irreversible. Se programará el envío de las notificaciones habituales de cancelación cuando corresponda. Algunas reservas podrían dejar de cumplir los requisitos antes de que se procesen.',
  'Selection expired or changed. Refresh the bookings and select again.':
    'La selección caducó o cambió. Actualice las reservas y vuelva a seleccionarlas.',
  'The confirmation expired. Select bookings again to start a new cancellation.':
    'La confirmación caducó. Vuelva a seleccionar reservas para iniciar una nueva cancelación.',
  'This batch is no longer available. Refresh the bookings before starting again.':
    'Esta operación ya no está disponible. Actualice las reservas antes de volver a empezar.',
  'Checking whether your cancellation was accepted…': 'Comprobando si se aceptó su cancelación…',
  'Your cancellation has not been confirmed yet. You can safely retry this submission.':
    'Su cancelación aún no se ha confirmado. Puede volver a enviar la solicitud sin riesgo de duplicarla.',
  'Bulk cancellation queued': 'Cancelación masiva en cola',
  'Bulk cancellation in progress': 'Cancelación masiva en curso',
  'Bulk cancellation completed': 'Cancelación masiva completada',
  '{cancelled} cancelled, {pending} pending, {other} skipped or failed.':
    'Canceladas: {cancelled}. Pendientes: {pending}. Omitidas o con error: {other}.',
  'Closing this view does not stop an accepted cancellation.':
    'Si cierra esta vista, se seguirá procesando cualquier cancelación aceptada.',
  'To try an unsuccessful booking again, refresh the list and select it if it is still eligible.':
    'Para reintentar la cancelación de una reserva, actualice la lista y selecciónela si aún se puede cancelar.',
  'Eligible to cancel': 'Se puede cancelar',
  'Awaiting processing': 'Pendiente de procesamiento',
  'Already cancelled': 'Ya se había cancelado',
  'Booking already started': 'La reserva ya comenzó',
  'Unsupported booking (including paid or imported bookings)':
    'Reserva no compatible (incluidas las reservas con pagos o importadas)',
  'Booking unavailable': 'Reserva no disponible',
  'A required host left the team': 'Un anfitrión requerido dejó el equipo',
  'Team authority was lost': 'Se perdieron los permisos de administración del equipo',
  'Could not process the booking': 'No se pudo procesar la reserva',
  'No bookings on this page can be selected.': 'No se pueden seleccionar reservas en esta página.',
  'The team has reached its bulk cancellation limit. Try again shortly.':
    'El equipo alcanzó el límite de cancelaciones masivas. Inténtelo de nuevo en breve.',
  'Try again in {seconds} seconds.': 'Inténtelo de nuevo en {seconds} segundos.',
  'Filters applied': 'Filtros aplicados',
  Team: 'Equipo',
  'All bookings': 'Todas las reservas',
  'Oldest first': 'Más antiguas primero',
  'Newest first': 'Más recientes primero',
  'All statuses': 'Todos los estados',
  'Starts at or after': 'Empieza a partir de',
  'Starts before': 'Empieza antes de',
  'Ends after': 'Termina después de',
  'Ends at or before': 'Termina a más tardar el',
  'Deleted event type': 'Tipo de evento eliminado',
  'Booking ID': 'ID de la reserva',
  'Submission could not be confirmed. This page will keep checking its status.':
    'No se pudo confirmar el envío. Esta página seguirá comprobando el estado.',
  'No selected bookings are eligible for cancellation. Review a fresh selection.':
    'No se puede cancelar ninguna de las reservas seleccionadas. Revisa una nueva selección.',
  Order: 'Orden',
  Guest: 'Invitado',
} as const
