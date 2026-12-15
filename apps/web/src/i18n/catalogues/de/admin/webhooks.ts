export const webhooks = {
  Paused: 'Pausiert',
  Failed: 'Fehlgeschlagen',
  // Webhook secret rotation
  'Grace period': 'Übergangszeit',
  '24 hours': '24 Stunden',
  'Switch immediately (0 hours)': 'Sofort wechseln (0 Stunden)',
  'During a grace period, your receiver must accept multiple comma-separated signatures and verify any valid one.':
    'Während der Übergangszeit muss Ihr Empfänger mehrere durch Kommas getrennte Signaturen verarbeiten und die Zustellung akzeptieren, wenn eine davon gültig ist.',
  'Switch your receiver to the new secret by {date}.':
    'Stellen Sie Ihren Empfänger bis {date} auf den neuen Schlüssel um.',
  'Switch your receiver to the new secret now.':
    'Stellen Sie Ihren Empfänger jetzt auf den neuen Schlüssel um.',
} as const
