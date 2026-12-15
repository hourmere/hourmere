export const analytics = {
  // Booking activity charts and daily table
  'Bookings created': 'Neue Buchungen',
  Reschedules: 'Terminverschiebungen',
  Cancellations: 'Stornierungen',
  'Daily booking activity': 'Tägliche Buchungsaktivität',
  'No booking activity was recorded in this range.':
    'In diesem Zeitraum wurde keine Buchungsaktivität erfasst.',
  'Loading booking activity…': 'Buchungsaktivität wird geladen…',
  'Could not load booking activity.': 'Die Buchungsaktivität konnte nicht geladen werden.',
  // Booking activity report
  'Booking activity': 'Buchungsaktivität',
  'Booking actions by the day they were recorded, rather than the meeting date. These counts describe currently retained bookings; deleting data can change history.':
    'Buchungsvorgänge werden nach dem Tag ihrer Erfassung gezählt. Die Zahlen beziehen sich auf die derzeit gespeicherten Buchungen. Wenn Daten gelöscht werden, kann sich die Statistik für vergangene Tage ändern.',
  'Loading reporting preferences…': 'Berichtseinstellungen werden geladen…',
  'Could not load reporting preferences.':
    'Die Berichtseinstellungen konnten nicht geladen werden.',
  'Enter a valid start date.': 'Geben Sie ein gültiges Startdatum ein.',
  'Enter a valid end date.': 'Geben Sie ein gültiges Enddatum ein.',
  'Choose at most 90 calendar days, with the end on or after the start.':
    'Wählen Sie höchstens 90 Kalendertage. Das Enddatum muss am oder nach dem Startdatum liegen.',
  'Choose an IANA time zone.': 'Wählen Sie eine IANA-Zeitzone.',
  'Start date': 'Startdatum',
  'End date': 'Enddatum',
  'Reporting time zone': 'Zeitzone für den Bericht',
  'Both dates are included, up to 90 local days.':
    'Start- und Enddatum sind eingeschlossen. Der Zeitraum umfasst höchstens 90 Tage in der gewählten Zeitzone.',
  'Update report': 'Bericht aktualisieren',
  'Booking activity is available to personal account owners and team owners or admins. Your current team role does not permit this report.':
    'Der Bericht steht Personen mit eigenem Konto sowie Team-Inhabern und Team-Administratoren zur Verfügung. Ihre aktuelle Teamrolle erlaubt keinen Zugriff auf diesen Bericht.',
  'Reporting time zone: {0}. Days can have 23 or 25 hours when the clocks change.':
    'Zeitzone für den Bericht: {0}. Bei der Zeitumstellung kann ein Tag 23 oder 25 Stunden haben.',
  'Creations count the initial booking once. Reschedules count each move. Cancellations exclude the old booking withdrawn during a move. These are activity counts, without visitor or conversion tracking.':
    'Jede ursprüngliche Buchung zählt einmal als neue Buchung. Jede Verschiebung zählt einzeln. Stornierungen im Zuge einer Verschiebung zählen nicht als Stornierungen. Der Bericht zählt Buchungsvorgänge und erfasst keine Besuche oder Konversionen.',
  'No-shows count each attendee currently marked as a no-show, by the meeting date, on bookings that are still confirmed.':
    'Nicht erschienene Personen werden nach dem Termin der Besprechung gezählt. Es zählen alle entsprechend markierten Teilnehmenden, deren Buchung weiterhin bestätigt ist.',
  Date: 'Datum',
} as const
