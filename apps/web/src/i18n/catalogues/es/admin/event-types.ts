export const eventTypes = {
  'Unnamed team member': 'Miembro del equipo sin nombre',
  // Effective team page permissions
  'No event types yet.': 'Todavía no hay tipos de evento.',
  // Recurring bookings
  'Recurring bookings': 'Reservas recurrentes',
  'Allow recurring bookings': 'Permitir reservas recurrentes',
  'Allowed patterns': 'Patrones de repetición permitidos',
  Weekly: 'Cada semana',
  'Every two weeks': 'Cada dos semanas',
  'Monthly by weekday': 'Cada mes según el día de la semana',
  'Maximum occurrences': 'Número máximo de citas',
  'Select at least one recurrence pattern.': 'Seleccione al menos un patrón de repetición.',
  'Enter a whole number from {min} to {max}.': 'Introduzca un número entero entre {min} y {max}.',
  'Group and paid event types do not support recurring bookings.':
    'Los eventos grupales y de pago no admiten reservas recurrentes.',
  'Recurring booking settings are unavailable for this event.':
    'La configuración de reservas recurrentes no está disponible para este evento.',
  'Check the recurring booking settings and try again.':
    'Revise la configuración de reservas recurrentes e inténtelo de nuevo.',
  // Account and team deletion
  '(opens in a new tab)': '(se abre en una pestaña nueva)',
  // Round-robin activation on creation
  'Make this available for booking as soon as it is created':
    'Permitir reservas desde el momento de la creación',
  'Uses each selected host’s default availability.':
    'Se usará la disponibilidad predeterminada de cada anfitrión seleccionado.',
  'Event type saved. Could not activate round robin. {0}':
    'Se guardó el tipo de evento, pero no se pudo activar la asignación por turnos. {0}',
  'Choose one to eight current team members with verified email addresses.':
    'Elija de uno a ocho miembros actuales del equipo con direcciones de correo verificadas.',
  'Every host must use their default availability for round robin.':
    'La asignación por turnos requiere que cada anfitrión use su disponibilidad predeterminada.',
  'Activating…': 'Activando…',
  // Event editor settings
  'More settings': 'Más ajustes',
  'Sections with custom settings: {count}': 'Secciones personalizadas: {count}',
} as const
