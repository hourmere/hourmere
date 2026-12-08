export const webhooks = {
  Paused: 'En pausa',
  Failed: 'Error',
  // Webhook secret rotation
  'Grace period': 'Periodo de gracia',
  '24 hours': '24 horas',
  'Switch immediately (0 hours)': 'Cambiar de inmediato (0 horas)',
  'During a grace period, your receiver must accept multiple comma-separated signatures and verify any valid one.':
    'Durante el periodo de gracia, tu receptor debe admitir varias firmas separadas por comas y aceptar la entrega si alguna es válida.',
  'Switch your receiver to the new secret by {date}.':
    'Cambia tu receptor al nuevo secreto antes del {date}.',
  'Switch your receiver to the new secret now.': 'Cambia tu receptor al nuevo secreto ahora.',
} as const
