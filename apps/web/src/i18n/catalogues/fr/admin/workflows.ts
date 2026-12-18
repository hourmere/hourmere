export const workflows = {
  Skipped: 'Ignoré',
  Completed: 'Terminé',
  // Cloud workflow templates
  'We could not verify whether custom email text is available.':
    'Impossible de vérifier si les textes personnalisés sont disponibles pour les e-mails.',
  'Custom email text is unavailable in this space.':
    'Les textes personnalisés pour les e-mails sont indisponibles dans cet espace.',
  'Select only the booker to use custom text, or remove all translations.':
    'Pour personnaliser le texte, sélectionnez uniquement la personne qui a réservé ou supprimez toutes les traductions.',
  // Cloud workflow mail delivery
  'Only the booker can receive custom text after safety checks. Leave out links and subject variables. The body supports only {start} and {end}.':
    'Après les contrôles de sécurité, seule la personne qui a réservé peut recevoir le texte personnalisé. Évitez les liens et les variables dans l’objet. Le corps du message accepte uniquement les variables {start} et {end}.',
} as const
