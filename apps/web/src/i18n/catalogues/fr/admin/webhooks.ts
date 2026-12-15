export const webhooks = {
  Paused: 'En pause',
  Failed: 'Échec',
  // Webhook secret rotation
  'Grace period': 'Délai de grâce',
  '24 hours': '24 heures',
  'Switch immediately (0 hours)': 'Basculer immédiatement (0 heure)',
  'During a grace period, your receiver must accept multiple comma-separated signatures and verify any valid one.':
    'Pendant le délai de grâce, votre récepteur doit traiter plusieurs signatures séparées par des virgules et accepter la livraison si l’une d’elles est valide.',
  'Switch your receiver to the new secret by {date}.':
    'Configurez votre récepteur avec le nouveau secret avant le {date}.',
  'Switch your receiver to the new secret now.':
    'Configurez votre récepteur avec le nouveau secret dès maintenant.',
} as const
