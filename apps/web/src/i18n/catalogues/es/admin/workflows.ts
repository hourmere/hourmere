export const workflows = {
  Skipped: 'Omitida',
  Completed: 'Completada',
  // Cloud workflow templates
  'We could not verify whether custom email text is available.':
    'No se pudo comprobar si puedes personalizar el texto del correo.',
  'Custom email text is unavailable in this space.':
    'El texto personalizado del correo no está disponible en este espacio.',
  'Select only the booker to use custom text, or remove all translations.':
    'Para usar texto personalizado, selecciona solo a quien hizo la reserva o elimina todas las traducciones.',
  // Cloud workflow mail delivery
  'Only the booker can receive custom text after safety checks. Leave out links and subject variables. The body supports only {start} and {end}.':
    'Solo quien hizo la reserva puede recibir el texto personalizado tras los controles de seguridad. No incluyas enlaces ni variables en el asunto. El cuerpo solo admite las variables {start} y {end}.',
} as const
