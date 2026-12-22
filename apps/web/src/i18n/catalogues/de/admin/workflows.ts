export const workflows = {
  Skipped: 'Übersprungen',
  Completed: 'Abgeschlossen',
  // Cloud workflow templates
  'We could not verify whether custom email text is available.':
    'Wir konnten nicht prüfen, ob eigene E-Mail-Texte verfügbar sind.',
  'Custom email text is unavailable in this space.':
    'Eigene E-Mail-Texte sind in diesem Bereich nicht verfügbar.',
  'Select only the booker to use custom text, or remove all translations.':
    'Wählen Sie für eigene Texte nur die buchende Person aus oder entfernen Sie alle Übersetzungen.',
  // Cloud workflow mail delivery
  'Only the booker can receive custom text after safety checks. Leave out links and subject variables. The body supports only {start} and {end}.':
    'Nur die buchende Person kann nach der Sicherheitsprüfung eigene Texte erhalten. Verzichten Sie auf Links und Variablen im Betreff. Im Text sind nur {start} und {end} als Variablen zulässig.',
} as const
