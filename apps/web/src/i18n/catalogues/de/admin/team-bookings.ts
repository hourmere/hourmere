export const teamBookings = {
  // Team booking bulk cancellation
  'Select bookings to cancel': 'Buchungen zum Stornieren auswählen',
  'Select this page': 'Diese Seite auswählen',
  'Exit selection': 'Auswahlmodus beenden',
  'Select booking: {event}, {time}': 'Buchung auswählen: {event}, {time}',
  '{count} selected on this page (maximum {limit}).':
    'Auf dieser Seite ausgewählt: {count} (maximal {limit}).',
  'Review cancellation': 'Stornierung prüfen',
  'Refresh bookings': 'Buchungen aktualisieren',
  'Review bulk cancellation': 'Sammelstornierung prüfen',
  'Bulk cancellation status': 'Status der Sammelstornierung',
  'View bulk cancellation': 'Sammelstornierung anzeigen',
  'Retry submission': 'Erneut senden',
  'Cancel {count} booking': '{count} Buchung stornieren',
  'Cancel {count} bookings': '{count} Buchungen stornieren',
  '{count} selected. {eligible} eligible to cancel.':
    '{count} ausgewählt. Davon können {eligible} storniert werden.',
  'Cancellation is irreversible. Existing cancellation notifications will be queued as applicable. Some bookings may become ineligible before they are processed.':
    'Eine Stornierung lässt sich nicht rückgängig machen. Die üblichen Stornierungsbenachrichtigungen werden gegebenenfalls zum Versand eingeplant. Bei der Bearbeitung können manche Buchungen die Bedingungen für eine Stornierung möglicherweise nicht mehr erfüllen.',
  'Selection expired or changed. Refresh the bookings and select again.':
    'Die Auswahl ist abgelaufen oder hat sich geändert. Aktualisieren Sie die Buchungen und wählen Sie erneut aus.',
  'The confirmation expired. Select bookings again to start a new cancellation.':
    'Die Bestätigung ist abgelaufen. Wählen Sie erneut Buchungen aus, um eine neue Stornierung zu starten.',
  'This batch is no longer available. Refresh the bookings before starting again.':
    'Dieser Vorgang ist nicht mehr verfügbar. Aktualisieren Sie die Buchungen, bevor Sie erneut beginnen.',
  'Checking whether your cancellation was accepted…':
    'Es wird geprüft, ob Ihre Stornierung angenommen wurde…',
  'Your cancellation has not been confirmed yet. You can safely retry this submission.':
    'Ihre Stornierung wurde noch nicht bestätigt. Sie können diese Anfrage gefahrlos erneut senden.',
  'Bulk cancellation queued': 'Sammelstornierung in der Warteschlange',
  'Bulk cancellation in progress': 'Sammelstornierung läuft',
  'Bulk cancellation completed': 'Sammelstornierung abgeschlossen',
  '{cancelled} cancelled, {pending} pending, {other} skipped or failed.':
    'Storniert: {cancelled}, ausstehend: {pending}, übersprungen oder fehlgeschlagen: {other}.',
  'Closing this view does not stop an accepted cancellation.':
    'Wenn Sie diese Ansicht schließen, läuft eine angenommene Stornierung weiter.',
  'To try an unsuccessful booking again, refresh the list and select it if it is still eligible.':
    'Für einen neuen Versuch aktualisieren Sie die Liste und wählen Sie die Buchung erneut aus, sofern sie noch stornierbar ist.',
  'Eligible to cancel': 'Kann storniert werden',
  'Awaiting processing': 'Wartet auf Bearbeitung',
  'Already cancelled': 'Bereits storniert',
  'Booking already started': 'Buchung hat bereits begonnen',
  'Unsupported booking (including paid or imported bookings)':
    'Buchung nicht unterstützt (einschließlich bezahlter oder importierter Buchungen)',
  'Booking unavailable': 'Buchung nicht verfügbar',
  'A required host left the team':
    'Eine erforderliche Person für die Gastgeberrolle hat das Team verlassen',
  'Team authority was lost': 'Teamberechtigung verloren',
  'Could not process the booking': 'Die Buchung konnte nicht bearbeitet werden',
  'No bookings on this page can be selected.':
    'Auf dieser Seite gibt es keine auswählbaren Buchungen.',
  'The team has reached its bulk cancellation limit. Try again shortly.':
    'Das Team hat sein Limit für Sammelstornierungen erreicht. Versuchen Sie es in Kürze erneut.',
  'Try again in {seconds} seconds.': 'Versuchen Sie es in {seconds} Sekunden erneut.',
  'Filters applied': 'Angewandte Filter',
  Team: 'Team',
  'All bookings': 'Alle Buchungen',
  'Oldest first': 'Älteste zuerst',
  'Newest first': 'Neueste zuerst',
  'All statuses': 'Alle Status',
  'Starts at or after': 'Beginnt ab',
  'Starts before': 'Beginnt vor',
  'Ends after': 'Endet nach',
  'Ends at or before': 'Endet spätestens am',
  'Deleted event type': 'Gelöschter Ereignistyp',
  'Booking ID': 'Buchungs-ID',
  'Submission could not be confirmed. This page will keep checking its status.':
    'Die Übermittlung konnte nicht bestätigt werden. Diese Seite prüft den Status weiter.',
  'No selected bookings are eligible for cancellation. Review a fresh selection.':
    'Keine der ausgewählten Buchungen kann storniert werden. Prüfe eine neue Auswahl.',
  Order: 'Sortierung',
  Guest: 'Gast',
} as const
