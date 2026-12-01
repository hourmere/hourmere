export const analytics = {
  // Booking activity charts and daily table
  'Bookings created': 'Reservas creadas',
  Reschedules: 'Reprogramaciones',
  Cancellations: 'Cancelaciones',
  'Daily booking activity': 'Actividad diaria de reservas',
  'No booking activity was recorded in this range.':
    'No se registró actividad de reservas en este período.',
  'Loading booking activity…': 'Cargando la actividad de reservas…',
  'Could not load booking activity.': 'No se pudo cargar la actividad de reservas.',
  // Booking activity report
  'Booking activity': 'Actividad de reservas',
  'Booking actions by the day they were recorded, rather than the meeting date. These counts describe currently retained bookings; deleting data can change history.':
    'Las operaciones de reserva se cuentan en la fecha en que se registraron. Estas cifras recogen las reservas que aún se conservan. Si se eliminan datos, el historial puede cambiar.',
  'Loading reporting preferences…': 'Cargando las preferencias del informe…',
  'Could not load reporting preferences.': 'No se pudieron cargar las preferencias del informe.',
  'Enter a valid start date.': 'Introduce una fecha de inicio válida.',
  'Enter a valid end date.': 'Introduce una fecha de fin válida.',
  'Choose at most 90 calendar days, with the end on or after the start.':
    'Elige un máximo de 90 días naturales y una fecha de fin igual o posterior a la de inicio.',
  'Choose an IANA time zone.': 'Elige una zona horaria IANA.',
  'Start date': 'Fecha de inicio',
  'End date': 'Fecha de fin',
  'Reporting time zone': 'Zona horaria del informe',
  'Both dates are included, up to 90 local days.':
    'Se incluyen ambas fechas, con un máximo de 90 días en la zona horaria elegida.',
  'Update report': 'Actualizar informe',
  'Booking activity is available to personal account owners and team owners or admins. Your current team role does not permit this report.':
    'El informe está disponible para los titulares de cuentas personales y para los propietarios o administradores de equipos. Tu rol actual en el equipo no te permite acceder al informe.',
  'Reporting time zone: {0}. Days can have 23 or 25 hours when the clocks change.':
    'Zona horaria del informe: {0}. Los días pueden tener 23 o 25 horas cuando cambia la hora.',
  'Creations count the initial booking once. Reschedules count each move. Cancellations exclude the old booking withdrawn during a move. These are activity counts, without visitor or conversion tracking.':
    'Cada reserva inicial se cuenta una vez. Cada cambio de horario cuenta como una reprogramación. La retirada de la reserva anterior cuando se reprograma no cuenta como una cancelación. El informe cuenta las operaciones de reserva sin hacer seguimiento de visitantes ni conversiones.',
  'No-shows count each attendee currently marked as a no-show, by the meeting date, on bookings that are still confirmed.':
    'En las reservas que siguen confirmadas, cada asistente marcado como ausente se cuenta en la fecha de la reunión.',
  Date: 'Fecha',
} as const
