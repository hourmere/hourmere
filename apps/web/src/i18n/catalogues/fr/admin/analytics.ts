export const analytics = {
  // Booking activity charts and daily table
  'Bookings created': 'Réservations créées',
  Reschedules: 'Replanifications',
  Cancellations: 'Annulations',
  'Daily booking activity': 'Activité quotidienne des réservations',
  'No booking activity was recorded in this range.':
    'Aucune activité de réservation n’a été enregistrée sur cette période.',
  'Loading booking activity…': 'Chargement de l’activité des réservations…',
  'Could not load booking activity.': 'Impossible de charger l’activité des réservations.',
  // Booking activity report
  'Booking activity': 'Activité des réservations',
  'Booking actions by the day they were recorded, rather than the meeting date. These counts describe currently retained bookings; deleting data can change history.':
    'Les opérations de réservation sont comptées à la date de leur enregistrement. Les chiffres couvrent les réservations encore conservées. La suppression de données peut modifier l’historique.',
  'Loading reporting preferences…': 'Chargement des préférences du rapport…',
  'Could not load reporting preferences.': 'Impossible de charger les préférences du rapport.',
  'Enter a valid start date.': 'Saisissez une date de début valide.',
  'Enter a valid end date.': 'Saisissez une date de fin valide.',
  'Choose at most 90 calendar days, with the end on or after the start.':
    'Choisissez au plus 90 jours calendaires et une date de fin égale ou postérieure à la date de début.',
  'Choose an IANA time zone.': 'Choisissez un fuseau horaire IANA.',
  'Start date': 'Date de début',
  'End date': 'Date de fin',
  'Reporting time zone': 'Fuseau horaire du rapport',
  'Both dates are included, up to 90 local days.':
    'Les dates de début et de fin sont incluses, dans la limite de 90 jours dans le fuseau choisi.',
  'Update report': 'Actualiser le rapport',
  'Booking activity is available to personal account owners and team owners or admins. Your current team role does not permit this report.':
    'Ce rapport est accessible aux titulaires de comptes personnels ainsi qu’aux propriétaires et aux administrateurs d’équipe. Votre rôle actuel dans l’équipe ne vous donne pas accès à ce rapport.',
  'Reporting time zone: {0}. Days can have 23 or 25 hours when the clocks change.':
    'Fuseau horaire du rapport : {0}. Une journée peut compter 23 ou 25 heures lors d’un changement d’heure.',
  'Creations count the initial booking once. Reschedules count each move. Cancellations exclude the old booking withdrawn during a move. These are activity counts, without visitor or conversion tracking.':
    'Chaque réservation initiale compte une fois parmi les créations. Chaque changement de créneau compte comme une replanification. Le retrait de l’ancien créneau lors d’une replanification ne compte pas comme une annulation. Le rapport compte les opérations de réservation sans suivre les visites ni les conversions.',
  'No-shows count each attendee currently marked as a no-show, by the meeting date, on bookings that are still confirmed.':
    'Pour les réservations encore confirmées, chaque participant actuellement marqué comme absent est compté à la date de la réunion.',
  Date: 'Date',
} as const
