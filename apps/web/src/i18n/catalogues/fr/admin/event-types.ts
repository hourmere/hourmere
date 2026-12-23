export const eventTypes = {
  'Unnamed team member': 'Membre de l’équipe sans nom',
  // Effective team page permissions
  'No event types yet.': 'Aucun type d’événement pour le moment.',
  // Recurring bookings
  'Recurring bookings': 'Réservations récurrentes',
  'Allow recurring bookings': 'Autoriser les réservations récurrentes',
  'Allowed patterns': 'Modes de répétition autorisés',
  Weekly: 'Chaque semaine',
  'Every two weeks': 'Toutes les deux semaines',
  'Monthly by weekday': 'Chaque mois selon le jour de la semaine',
  'Maximum occurrences': 'Nombre maximal de rendez-vous',
  'Select at least one recurrence pattern.': 'Sélectionnez au moins un mode de répétition.',
  'Enter a whole number from {min} to {max}.':
    'Saisissez un nombre entier compris entre {min} et {max}.',
  'Group and paid event types do not support recurring bookings.':
    'Les événements de groupe et les événements payants ne permettent pas les réservations récurrentes.',
  'Recurring booking settings are unavailable for this event.':
    'Les paramètres des réservations récurrentes sont indisponibles pour cet événement.',
  'Check the recurring booking settings and try again.':
    'Vérifiez les paramètres des réservations récurrentes et réessayez.',
  // Account and team deletion
  '(opens in a new tab)': '(s’ouvre dans un nouvel onglet)',
  // Round-robin activation on creation
  'Make this available for booking as soon as it is created':
    'Ouvrir les réservations dès la création',
  'Uses each selected host’s default availability.':
    'La disponibilité par défaut de chaque hôte sélectionné sera utilisée.',
  'Event type saved. Could not activate round robin. {0}':
    'Type d’événement enregistré. Impossible d’activer la répartition à tour de rôle. {0}',
  'Choose one to eight current team members with verified email addresses.':
    'Choisissez un à huit membres actuels de l’équipe dont l’adresse e-mail est vérifiée.',
  'Every host must use their default availability for round robin.':
    'Pour la répartition à tour de rôle, chaque hôte doit utiliser ses disponibilités par défaut.',
  'Activating…': 'Activation…',
  // Event editor settings
  'More settings': 'Plus de paramètres',
  'Sections with custom settings: {count}': 'Sections personnalisées : {count}',
} as const
