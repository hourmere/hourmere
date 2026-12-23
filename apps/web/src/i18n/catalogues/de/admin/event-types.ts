export const eventTypes = {
  'Unnamed team member': 'Teammitglied ohne Namen',
  // Effective team page permissions
  'No event types yet.': 'Noch keine Ereignistypen.',
  // Recurring bookings
  'Recurring bookings': 'Serienbuchungen',
  'Allow recurring bookings': 'Serienbuchungen erlauben',
  'Allowed patterns': 'Erlaubte Wiederholungsrhythmen',
  Weekly: 'Wöchentlich',
  'Every two weeks': 'Alle zwei Wochen',
  'Monthly by weekday': 'Monatlich nach Wochentag',
  'Maximum occurrences': 'Höchstzahl der Termine',
  'Select at least one recurrence pattern.':
    'Wählen Sie mindestens einen Wiederholungsrhythmus aus.',
  'Enter a whole number from {min} to {max}.': 'Geben Sie eine ganze Zahl von {min} bis {max} ein.',
  'Group and paid event types do not support recurring bookings.':
    'Serienbuchungen sind für Gruppenveranstaltungen und kostenpflichtige Ereignisse nicht verfügbar.',
  'Recurring booking settings are unavailable for this event.':
    'Für dieses Ereignis sind keine Einstellungen für Serienbuchungen verfügbar.',
  'Check the recurring booking settings and try again.':
    'Prüfen Sie die Einstellungen für Serienbuchungen und versuchen Sie es erneut.',
  // Account and team deletion
  '(opens in a new tab)': '(öffnet sich in einem neuen Tab)',
  // Round-robin activation on creation
  'Make this available for booking as soon as it is created':
    'Buchungen sofort nach dem Erstellen zulassen',
  'Uses each selected host’s default availability.':
    'Es gelten die Standardverfügbarkeiten der ausgewählten Gastgeber.',
  'Event type saved. Could not activate round robin. {0}':
    'Ereignistyp gespeichert. Round-Robin konnte nicht aktiviert werden. {0}',
  'Choose one to eight current team members with verified email addresses.':
    'Wählen Sie ein bis acht aktuelle Teammitglieder mit bestätigter E-Mail-Adresse aus.',
  'Every host must use their default availability for round robin.':
    'Für Round-Robin muss jeder Gastgeber seine Standardverfügbarkeit verwenden.',
  'Activating…': 'Wird aktiviert…',
  // Event editor settings
  'More settings': 'Weitere Einstellungen',
  'Sections with custom settings: {count}': 'Abschnitte mit eigenen Einstellungen: {count}',
} as const
