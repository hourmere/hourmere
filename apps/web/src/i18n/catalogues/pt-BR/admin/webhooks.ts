export const webhooks = {
  Paused: 'Pausada',
  Failed: 'Falhou',
  // Webhook secret rotation
  'Grace period': 'Período de carência',
  '24 hours': '24 horas',
  'Switch immediately (0 hours)': 'Trocar imediatamente (0 horas)',
  'During a grace period, your receiver must accept multiple comma-separated signatures and verify any valid one.':
    'Durante o período de carência, seu receptor deve processar várias assinaturas separadas por vírgulas e aceitar a entrega se uma delas for válida.',
  'Switch your receiver to the new secret by {date}.':
    'Configure seu receptor com o novo segredo até {date}.',
  'Switch your receiver to the new secret now.': 'Configure seu receptor com o novo segredo agora.',
} as const
