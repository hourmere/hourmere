export const admin = {
  '{0} location options are configured. Manage them through REST, MCP or CLI. Saving other fields keeps these options.':
    '{0} lieux sont configurés. Gérez-les via REST, MCP ou CLI. La modification des autres champs conserve ces options.',
  // Team member single sign-on
  'Send verification email': 'Envoyer un e-mail de vérification',
  'Email verification link': 'Lien de vérification par e-mail',
  'Verify email link': 'Confirmer le lien reçu par e-mail',
  'Email verification complete.': 'Adresse e-mail vérifiée.',
  'Check your Hourmere email. Copy the verification link and paste it here.':
    'Consultez votre boîte de réception Hourmere. Copiez le lien de vérification et collez-le ici.',
  'Identity verification is unavailable.': 'La vérification d’identité est indisponible.',
  'Could not verify that link. Check the link or request a new email.':
    'Impossible de vérifier ce lien. Vérifiez le lien ou demandez un nouvel e-mail.',
  'Could not start identity verification. Try again.':
    'Impossible de lancer la vérification d’identité. Réessayez.',
  'Working…': 'Traitement en cours…',

  // Booking handoff
  'Booking handoff': 'Transfert de la réservation',
  'Handoff status': 'État du transfert',
  'Preview handoff': 'Vérifier le transfert',
  'Refresh handoff': 'Actualiser le transfert',
  'Confirm handoff': 'Confirmer le transfert',
  'Checking handoff…': 'Vérification du transfert…',
  'Confirming handoff…': 'Confirmation du transfert…',
  'Replacement host': 'Nouvel hôte',
  'Proposed time': 'Créneau proposé',
  'Previewed at': 'Vérifié le',
  'Consent deadline: {time}': 'Date limite de consentement : {time}',
  'Pending approvals: {count}': 'Consentements en attente : {count}',
  'Preview the replacement host and time. A preview does not reserve the slot.':
    'Vérifiez le nouvel hôte et le créneau. Cette vérification ne réserve pas le créneau.',
  'No handoff offer is available yet.': 'Aucune proposition de transfert n’est encore disponible.',
  'All participants have approved.': 'Tous les participants ont donné leur accord.',
  'Consent has expired. The offer leaves the booking unchanged. A new offer needs new approvals.':
    'Le délai de consentement a expiré. La réservation reste inchangée. Une nouvelle proposition exige de nouveaux accords.',
  'That time is unavailable for the replacement host. Refresh the preview or use manual rebooking.':
    'Le nouvel hôte n’est pas disponible à ce créneau. Actualisez la vérification ou effectuez une nouvelle réservation manuellement.',
  'The proposed time is available.': 'Le créneau proposé est disponible.',
  'Calendar availability could not be verified. Ask the replacement host to check calendar sync, then refresh the preview.':
    'La disponibilité du calendrier n’a pas pu être vérifiée. Demandez au nouvel hôte de vérifier la synchronisation, puis actualisez la vérification.',
  'The meeting location is unavailable. Ask the replacement host to check their meeting setup, then refresh the preview.':
    'Le lieu de la réunion n’est pas disponible. Demandez au nouvel hôte de vérifier sa configuration de réunion, puis actualisez la vérification.',
  'This handoff changed. Refresh the preview before confirming.':
    'Ce transfert a changé. Actualisez la vérification avant de confirmer.',
  'This booking is no longer eligible for handoff. Refresh the booking or coordinate a replacement manually.':
    'Cette réservation ne peut plus être transférée. Actualisez-la ou organisez un remplacement manuellement.',
  'The replacement host is no longer eligible. Check the event type’s host setup, then refresh the preview.':
    'Le nouvel hôte ne remplit plus les conditions. Vérifiez la configuration des hôtes du type d’événement, puis actualisez la vérification.',
  'Booking handoff is unavailable.': 'Le transfert de la réservation est indisponible.',
  'Could not check the handoff. Refresh to try again.':
    'Impossible de vérifier le transfert. Actualisez-le pour réessayer.',
  'Could not confirm whether the handoff completed. Refresh its status before trying again.':
    'Impossible de vérifier si le transfert a abouti. Actualisez son état avant de réessayer.',
  'Confirming checks the time again, cancels the original booking and creates a separate replacement.':
    'La confirmation vérifie à nouveau le créneau, annule la réservation initiale et crée une réservation distincte.',
  'Booking handoff completed.': 'Le transfert de la réservation est terminé.',
  'The original booking was cancelled and a replacement was created. Cancellation and confirmation notices were queued.':
    'La réservation initiale a été annulée et une réservation de remplacement a été créée. Les avis d’annulation et de confirmation ont été mis en file d’attente.',
  'View replacement booking': 'Voir la réservation de remplacement',
  'The replacement meeting link is being prepared. Refresh the handoff to check its status.':
    'Le lien de la réunion de remplacement est en cours de préparation. Actualisez le transfert pour vérifier son état.',
  'The replacement meeting link is ready.': 'Le lien de la réunion de remplacement est prêt.',
  'The replacement meeting link could not be verified. The replacement booking is confirmed. Ask its host to check their meeting account, then refresh the handoff.':
    'Le lien de la réunion de remplacement n’a pas pu être vérifié. La réservation de remplacement est confirmée. Demandez à son hôte de vérifier son compte de réunion, puis actualisez le transfert.',
  'The replacement meeting status is unavailable. Refresh the handoff to check again.':
    'L’état de la réunion de remplacement n’est pas disponible. Actualisez le transfert pour réessayer.',
  'Cleanup of the original meeting is pending.':
    'La suppression de la réunion initiale est en attente.',
  'Cleanup of the original meeting could not be verified. Ask the original meeting account owner to check for a remaining meeting.':
    'La suppression de la réunion initiale n’a pas pu être vérifiée. Demandez au titulaire du compte de réunion initial de vérifier si elle existe encore.',
  'Google Meet': 'Google Meet',
  Zoom: 'Zoom',
  Location: 'Lieu',
  'Your time zone: {zone}': 'Votre fuseau horaire : {zone}',
  'Sign in with this team’s SSO to continue.':
    'Connectez-vous avec le SSO de cette équipe pour continuer.',

  // Team booking bulk cancellation
  'Select bookings to cancel': 'Sélectionner des réservations à annuler',
  'Select this page': 'Sélectionner cette page',
  'Exit selection': 'Quitter la sélection',
  'Select booking: {event}, {time}': 'Sélectionner la réservation : {event}, {time}',
  '{count} selected on this page (maximum {limit}).':
    'Réservations sélectionnées sur cette page : {count} (maximum {limit}).',
  'Review cancellation': 'Vérifier l’annulation',
  'Refresh bookings': 'Actualiser les réservations',
  'Review bulk cancellation': 'Vérifier l’annulation groupée',
  'Bulk cancellation status': 'État de l’annulation groupée',
  'View bulk cancellation': 'Voir l’annulation groupée',
  'Retry submission': 'Renvoyer la demande',
  'Cancel {count} booking': 'Annuler {count} réservation',
  'Cancel {count} bookings': 'Annuler {count} réservations',
  '{count} selected. {eligible} eligible to cancel.':
    'Réservations sélectionnées : {count}. Sur ce total, {eligible} peuvent être annulées.',
  'Cancellation is irreversible. Existing cancellation notifications will be queued as applicable. Some bookings may become ineligible before they are processed.':
    'L’annulation est irréversible. Les notifications d’annulation habituelles seront mises en file d’attente le cas échéant. Certaines réservations pourraient ne plus pouvoir être annulées au moment du traitement.',
  'Selection expired or changed. Refresh the bookings and select again.':
    'La sélection a expiré ou a changé. Actualisez les réservations et sélectionnez-les à nouveau.',
  'The confirmation expired. Select bookings again to start a new cancellation.':
    'La confirmation a expiré. Sélectionnez à nouveau des réservations pour lancer une nouvelle annulation.',
  'This batch is no longer available. Refresh the bookings before starting again.':
    'Cette opération n’est plus disponible. Actualisez les réservations avant de recommencer.',
  'Checking whether your cancellation was accepted…':
    'Vérification de l’acceptation de votre demande d’annulation…',
  'Your cancellation has not been confirmed yet. You can safely retry this submission.':
    'Votre demande d’annulation n’a pas encore été confirmée. Vous pouvez la renvoyer sans créer de doublon.',
  'Bulk cancellation queued': 'Annulation groupée en attente',
  'Bulk cancellation in progress': 'Annulation groupée en cours',
  'Bulk cancellation completed': 'Annulation groupée terminée',
  '{cancelled} cancelled, {pending} pending, {other} skipped or failed.':
    'Annulées : {cancelled}. En attente : {pending}. Ignorées ou en échec : {other}.',
  'Closing this view does not stop an accepted cancellation.':
    'Si vous fermez cette vue, le traitement de l’annulation acceptée se poursuit.',
  'To try an unsuccessful booking again, refresh the list and select it if it is still eligible.':
    'Pour retenter l’annulation d’une réservation, actualisez la liste et sélectionnez-la si elle peut encore être annulée.',
  'Eligible to cancel': 'Peut être annulée',
  'Awaiting processing': 'En attente de traitement',
  'Already cancelled': 'Déjà annulée',
  'Booking already started': 'La réservation a déjà commencé',
  'Unsupported booking (including paid or imported bookings)':
    'Réservation non prise en charge (y compris les réservations payantes ou importées)',
  'Booking unavailable': 'Réservation indisponible',
  'A required host left the team': 'Un hôte requis a quitté l’équipe',
  'Team authority was lost': 'Les droits de gestion de l’équipe ont été perdus',
  'Could not process the booking': 'Impossible de traiter la réservation',
  'No bookings on this page can be selected.':
    'Aucune réservation ne peut être sélectionnée sur cette page.',
  'The team has reached its bulk cancellation limit. Try again shortly.':
    'L’équipe a atteint sa limite d’annulations groupées. Réessayez dans un instant.',
  'Try again in {seconds} seconds.': 'Réessayez dans {seconds} secondes.',
  'Filters applied': 'Filtres appliqués',
  Team: 'Équipe',
  Upcoming: 'À venir',
  'All bookings': 'Toutes les réservations',
  Past: 'Passées',
  'Oldest first': 'Les plus anciennes d’abord',
  'Newest first': 'Les plus récentes d’abord',
  'All statuses': 'Tous les états',
  Cancelled: 'Annulée',
  'Starts at or after': 'Début à partir de',
  'Starts before': 'Début avant',
  'Ends after': 'Fin après',
  'Ends at or before': 'Fin au plus tard le',
  'Deleted event type': 'Type d’événement supprimé',
  'Booking ID': 'ID de la réservation',
  'Show more bookings': 'Afficher plus de réservations',
  'Submission could not be confirmed. This page will keep checking its status.':
    'Impossible de confirmer l’envoi. Cette page continuera de vérifier son état.',
  'No selected bookings are eligible for cancellation. Review a fresh selection.':
    'Aucune réservation sélectionnée ne peut être annulée. Vérifiez une nouvelle sélection.',
  Bookings: 'Réservations',
  Order: 'Ordre',

  // Team ownership transfer
  'Team ownership transfer': 'Transfert de la propriété de l’équipe',
  'Only owners can manage admins.': 'Seuls les propriétaires peuvent gérer les administrateurs.',
  'Offer ownership to {name}': 'Proposer la propriété à {name}',
  'Choose a team member below to offer them ownership.':
    'Sélectionnez un membre de l’équipe ci-dessous pour lui proposer la propriété.',
  'Review ownership transfer': 'Vérifier le transfert de propriété',
  'You will become an admin when the recipient accepts.':
    'Lorsque la personne destinataire acceptera, vous deviendrez administrateur.',
  '{initiator} will become an admin.': '{initiator} deviendra administrateur.',
  '{recipient} will become the team owner.': '{recipient} deviendra propriétaire de l’équipe.',
  'Personal spaces, calendars and provider connections stay with their current accounts. API keys and agent authorizations are not transferred.':
    'Les espaces personnels, les calendriers et les connexions aux fournisseurs restent liés à leurs comptes actuels. Les clés API et les autorisations des agents ne sont pas transférées.',
  'Send transfer offer': 'Envoyer la proposition de transfert',
  'Accept ownership': 'Accepter la propriété',
  'Decline transfer': 'Refuser le transfert',
  'Revoke transfer': 'Révoquer le transfert',
  'Transfer deadline': 'Date limite du transfert',
  'Refresh transfer status': 'Actualiser l’état du transfert',
  'Checking ownership transfer status…': 'Vérification de l’état du transfert…',
  'Could not check the transfer status.': 'Impossible de vérifier l’état du transfert.',
  'No pending transfer offer.': 'Aucune proposition de transfert en attente.',
  'Transfer offer pending.': 'Proposition de transfert en attente.',
  'Ownership transfer completed.': 'Le transfert de propriété est terminé.',
  'The transfer offer was revoked or declined.':
    'La proposition de transfert a été révoquée ou refusée.',
  'You declined the transfer offer.': 'Vous avez refusé la proposition de transfert.',
  'The transfer offer expired.': 'La proposition de transfert a expiré.',
  'The transfer offer is no longer valid.': 'La proposition de transfert n’est plus valide.',
  'A transfer offer is already pending.': 'Une proposition de transfert est déjà en attente.',
  'This transfer offer is no longer available.':
    'Cette proposition de transfert n’est plus disponible.',
  'Memberships managed by your identity provider cannot be transferred.':
    'Les adhésions gérées par votre fournisseur d’identité ne permettent pas ce transfert.',
  'The team needs another accepted SSO recovery owner before transferring ownership.':
    'L’équipe a besoin d’un autre propriétaire ayant accepté le rôle de récupération SSO avant de transférer la propriété.',
  'This ownership transfer action is unavailable to you.':
    'Cette action de transfert de propriété n’est pas disponible pour vous.',
  'Could not update the transfer. Refresh its status before trying again.':
    'Impossible de mettre à jour le transfert. Actualisez son état avant de réessayer.',
  'Verify your identity for this ownership transfer.':
    'Vérifiez votre identité pour ce transfert de propriété.',
  'Try again in {0} seconds.': 'Réessayez dans {0} secondes.',
  'Reload team': 'Recharger l’équipe',
  'Unnamed team member': 'Membre de l’équipe sans nom',
  'Too many requests. Please wait and try again later.':
    'Trop de requêtes. Attendez avant de réessayer.',
  'Owner roles change only through a confirmed transfer. The team must retain at least one owner.':
    'Le rôle de propriétaire ne change qu’après un transfert confirmé. L’équipe doit garder au moins un propriétaire.',

  // Custom team roles
  'Roles and permissions': 'Rôles et autorisations',
  'Loading custom roles…': 'Chargement des rôles personnalisés…',
  'Could not load custom roles.': 'Impossible de charger les rôles personnalisés.',
  'Shared team roster and event types, plus personal settings and assigned-host actions.':
    'Liste partagée des membres et types d’événements, paramètres personnels et actions liées aux événements dont vous êtes l’hôte.',
  'Member access plus team settings, invitations, eligible member removal, scheduling and team integrations.':
    'Accès membre, paramètres d’équipe, invitations, retrait de membres éligibles, planification et intégrations de l’équipe.',
  'Admin access plus fixed role changes, ownership transfer, audit retention and custom role management.':
    'Accès administrateur, modification des rôles fixes, transfert de propriété, conservation du journal d’audit et gestion des rôles personnalisés.',
  'Fixed roles are read-only here. Custom roles keep base Member access. They cannot grant member management, private booking data or team exports.':
    'Les rôles fixes sont en lecture seule ici. Les rôles personnalisés conservent l’accès membre de base. Ils ne donnent pas accès à la gestion des membres, aux données de réservation privées ni aux exports d’équipe.',
  'Custom roles are on for this team.': 'Les rôles personnalisés sont activés pour cette équipe.',
  'Custom roles are off for this team.':
    'Les rôles personnalisés sont désactivés pour cette équipe.',
  'Turn off custom roles': 'Désactiver les rôles personnalisés',
  'Turn on custom roles': 'Activer les rôles personnalisés',
  'Turning off custom roles pauses their additional access and keeps the saved roles and assignments.':
    'La désactivation suspend les accès supplémentaires et conserve les rôles et affectations enregistrés.',
  'Turning on custom roles lets owners publish roles and assign them to eligible Members.':
    'L’activation permet aux propriétaires de publier des rôles et de les attribuer aux membres éligibles.',
  'Members assigned a custom role who must renew after activation: {count}':
    'Membres avec un rôle personnalisé devant renouveler leur accès après l’activation : {count}',
  'Confirm turning off custom roles': 'Confirmer la désactivation des rôles personnalisés',
  'Confirm turning on custom roles': 'Confirmer l’activation des rôles personnalisés',
  'Custom roles turned off.': 'Rôles personnalisés désactivés.',
  'Custom roles turned on.': 'Rôles personnalisés activés.',
  'Custom roles': 'Rôles personnalisés',
  'Create custom role': 'Créer un rôle personnalisé',
  'No custom roles have been published.': 'Aucun rôle personnalisé n’a été publié.',
  'Revision {revision}': 'Version {revision}',
  'Edit custom role': 'Modifier le rôle personnalisé',
  'Edit custom role {name}': 'Modifier le rôle personnalisé {name}',
  'Archive custom role': 'Archiver le rôle personnalisé',
  'Archive custom role {name}': 'Archiver le rôle personnalisé {name}',
  'Archiving removes the role from future assignments and keeps its revision history.':
    'Un rôle archivé ne peut plus être attribué. Son historique de versions est conservé.',
  'Custom role name': 'Nom du rôle personnalisé',
  'Each preset adds only the actions shown. Base Member access continues in every area.':
    'Chaque préréglage ajoute uniquement les actions affichées. L’accès membre de base reste valable dans chaque domaine.',
  'Publishing updates every member assigned this role. Affected members must renew to use additional access.':
    'La publication met à jour le rôle pour tous les membres concernés. Ils doivent renouveler leur accès pour utiliser les autorisations supplémentaires.',
  'Custom role archived.': 'Rôle personnalisé archivé.',
  'Custom role published.': 'Rôle personnalisé publié.',
  'Confirm archive': 'Confirmer l’archivage',
  'Create and publish role': 'Créer et publier le rôle',
  'Publish new revision': 'Publier une nouvelle version',
  'Access preset for {area}': 'Préréglage d’accès pour {area}',
  'No additional access': 'Aucun accès supplémentaire',
  Custom: 'Personnalisé',
  'Team setup readiness': 'État de préparation de l’équipe',
  Branding: 'Identité visuelle',
  'View aggregate booking activity': 'Voir l’activité de réservation agrégée',
  'View team branding': 'Voir l’identité visuelle de l’équipe',
  'Edit team branding': 'Modifier l’identité visuelle de l’équipe',
  'Upload the team logo': 'Importer le logo de l’équipe',
  'Edit event notifications': 'Modifier les notifications d’événements',
  'Activate round-robin events': 'Activer les événements à tour de rôle',
  'Assign hosts': 'Affecter des hôtes',
  'Create event types': 'Créer des types d’événements',
  'Delete event types': 'Supprimer des types d’événements',
  'Duplicate event types': 'Dupliquer des types d’événements',
  'View eligible hosts and their readiness': 'Voir les hôtes éligibles et leur état de préparation',
  'Edit event types': 'Modifier les types d’événements',
  'View team setup readiness': 'Voir l’état de préparation de l’équipe',
  'Preview routing with sample data': 'Prévisualiser le routage avec des exemples',
  'View routing forms': 'Voir les formulaires de routage',
  'Preview workflows with sample data': 'Prévisualiser les workflows avec des exemples',
  'View workflow definitions': 'Voir les définitions de workflows',
  'View workflow run metadata': 'Voir les métadonnées d’exécution des workflows',
  'Change custom role': 'Changer le rôle personnalisé',
  'Change custom role for {name}': 'Changer le rôle personnalisé de {name}',
  'Custom role assignment saved.': 'Affectation du rôle personnalisé enregistrée.',
  'Loading the current assignment…': 'Chargement de l’affectation actuelle…',
  'Could not load the current assignment.': 'Impossible de charger l’affectation actuelle.',
  'Your access to this assignment could not be verified.':
    'Votre accès à cette affectation n’a pas pu être vérifié.',
  'Custom role for this member': 'Rôle personnalisé de ce membre',
  'Fixed Member only': 'Rôle fixe Membre uniquement',
  'The member keeps base Member access.': 'Ce membre conserve l’accès membre de base.',
  'Additional actions gained': 'Actions supplémentaires accordées',
  'Additional actions lost': 'Actions supplémentaires retirées',
  'Affected members must verify in their browser, replace their API keys and reconnect their MCP apps to use additional access.':
    'Les membres concernés doivent se vérifier dans leur navigateur, remplacer leurs clés API et reconnecter leurs applications MCP pour utiliser les accès supplémentaires.',
  'Save custom role assignment': 'Enregistrer l’affectation du rôle personnalisé',
  None: 'Aucune',
  'Your fixed team role applies.': 'Votre rôle fixe dans l’équipe s’applique.',
  'Your access to make this change could not be verified.':
    'Votre autorisation pour cette modification n’a pas pu être vérifiée.',
  'The change could not be saved. Try again.':
    'Impossible d’enregistrer la modification. Réessayez.',
  'Confirm your identity before changing team roles.':
    'Confirmez votre identité avant de modifier les rôles de l’équipe.',
  'Your team access was renewed.': 'Votre accès à l’équipe a été renouvelé.',
  'Your current team access could not be checked.':
    'Votre accès actuel à l’équipe n’a pas pu être vérifié.',
  'Renew team access': 'Renouveler l’accès à l’équipe',
  'Your team permissions changed. Verify your identity to use your current access in this browser.':
    'Vos autorisations d’équipe ont changé. Confirmez votre identité pour utiliser votre accès actuel dans ce navigateur.',
  'Replace affected API keys and reconnect affected MCP apps separately.':
    'Remplacez séparément les clés API concernées et reconnectez les applications MCP concernées.',
  'Confirm your identity to renew team access.':
    'Confirmez votre identité pour renouveler l’accès à l’équipe.',
  'Verify and renew team access': 'Vérifier et renouveler l’accès à l’équipe',
  'Review team access for this key': 'Vérifier l’accès à l’équipe pour cette clé',
  'Base team role: {role}': 'Rôle d’équipe de base : {role}',
  'Additional team actions available within this scope':
    'Actions d’équipe supplémentaires autorisées dans ce périmètre',
  'Confirm and create key': 'Confirmer et créer la clé',
  'Renew your browser’s team access in Settings before issuing a new credential.':
    'Renouvelez l’accès de votre navigateur à l’équipe dans les paramètres avant de créer un nouvel identifiant.',
  'Review team access for this connection': 'Vérifier l’accès à l’équipe pour cette connexion',
  'Additional team actions available to this app':
    'Actions d’équipe supplémentaires autorisées pour cette application',
  'Team actions available in this browser': 'Actions d’équipe disponibles dans ce navigateur',
  'Your custom role adds these actions in this team.':
    'Votre rôle personnalisé ajoute ces actions dans cette équipe.',
  'Your current team permissions do not include viewing branding.':
    'Vos autorisations d’équipe actuelles ne permettent pas de consulter l’identité visuelle.',
  'Some memberships have an ambiguous fixed role. Resolve their roles before turning on custom roles.':
    'Le rôle fixe de certains membres est ambigu. Corrigez-le avant d’activer les rôles personnalisés.',
  'Team access changed. Review it again before creating the key.':
    'L’accès à l’équipe a changé. Vérifiez-le de nouveau avant de créer la clé.',
  'Team access changed. Restart this connection from your AI app.':
    'L’accès à l’équipe a changé. Relancez cette connexion depuis votre application d’IA.',

  // Booking handoff mail status
  'Attendee cancellation email': 'E-mail d’annulation aux participants',
  'Attendee confirmation email': 'E-mail de confirmation aux participants',
  'Mail server acceptance unconfirmed': 'Acceptation par le serveur de messagerie non confirmée',
  'Accepted by the mail server': 'Accepté par le serveur de messagerie',
  'Email delivery incomplete': 'Envoi des e-mails incomplet',
  'Email delivery unavailable': 'Envoi des e-mails indisponible',

  // Departure booking handoff
  'Participant consent is pending. The booker and every guest must approve. A single missing reply blocks the handoff. The original booking stays confirmed.':
    'Le consentement des participants est en attente. La personne qui a réservé et chaque invité doivent accepter. Une seule réponse manquante bloque le transfert. La réservation initiale reste confirmée.',
  'This handoff offer is closed. A new offer needs fresh approvals from everyone. You can also coordinate a replacement manually.':
    'Cette proposition de transfert est close. Une nouvelle proposition exige l’accord de tous. Vous pouvez aussi organiser une réservation de remplacement manuellement.',
  'Cleanup of the tracked entries in the original calendar or meeting account is complete.':
    'Les entrées suivies dans le calendrier ou le compte de visioconférence initial ont été nettoyées.',
  'Cleanup in the original calendar or meeting account is pending.':
    'Le nettoyage du calendrier ou du compte de visioconférence initial est en attente.',
  'Cleanup in the original calendar or meeting account could not be verified. Ask the account owner to check for remaining entries.':
    'Le nettoyage du calendrier ou du compte de visioconférence initial n’a pas pu être vérifié. Demandez au titulaire du compte de vérifier s’il reste des entrées.',

  // Effective team page permissions
  'No event types yet.': 'Aucun type d’événement pour le moment.',

  // Departure handoff proposal management
  'Departing host': 'Hôte sortant',
  'Create proposal': 'Créer une proposition',
  'New version': 'Nouvelle version',
  'Handoff proposal': 'Proposition de transfert',
  'Version {version}': 'Version {version}',
  'Expires at': 'Expire le',
  Decision: 'Décision',
  Delivery: 'Envoi',
  'Awaiting decision': 'En attente de réponse',
  Approved: 'Acceptée',
  Declined: 'Refusée',
  Queued: 'En attente d’envoi',
  'Delivery unconfirmed': 'Envoi non confirmé',
  'Delivery failed': 'Échec de l’envoi',
  'Not sent': 'Non envoyé',
  Closed: 'Clôturée',
  Superseded: 'Remplacée',
  Withdrawn: 'Retirée',
  Withdraw: 'Retirer',
  Resend: 'Renvoyer',
  'Resend proposal link?': 'Renvoyer le lien de la proposition ?',
  'Withdraw proposal?': 'Retirer la proposition ?',
  'Sending a new link replaces the recipient’s previous link.':
    'L’envoi d’un nouveau lien invalide le lien précédent de cette personne.',
  'Withdrawing revokes all links for this version. The original booking stays confirmed.':
    'Le retrait invalide tous les liens de cette version. La réservation d’origine reste confirmée.',
  'Leave blank to keep the original booking time.':
    'Laissez ce champ vide pour conserver l’heure de la réservation d’origine.',
  'Enter a valid start time in the displayed time zone.':
    'Saisissez une heure de début valide dans le fuseau horaire affiché.',
  'Creating proposal…': 'Création de la proposition…',
  'Withdrawing proposal…': 'Retrait de la proposition…',
  'Could not verify the proposal change. Refresh handoff before trying again.':
    'Impossible de vérifier la modification de la proposition. Actualisez le transfert avant de réessayer.',
  'The send limit for this booking has been reached.':
    'La limite d’envois de cette réservation est atteinte.',
  'A link is already queued for this recipient.':
    'Un lien est déjà en attente d’envoi pour cette personne.',
  'The proposal link could not be queued. Try again later.':
    'Impossible de mettre le lien de la proposition en attente d’envoi. Réessayez plus tard.',
  'No recipient status is available for this version.':
    'L’état des destinataires est indisponible pour cette version.',

  'Resend unavailable': 'Renvoi indisponible',

  'Proposal link queued.': 'Le lien de la proposition est en attente d’envoi.',

  // Automatic departure handoff
  'Manage automatic handoff': 'Gérer le transfert automatique',
  'Automatic handoff': 'Transfert automatique',
  'Start automatic handoff for this departed member':
    'Démarrer le transfert automatique pour ce membre parti',
  'This run processes up to ten fully approved proposals. Pause or stop before the next booking is processed.':
    'Ce traitement prend en charge jusqu’à dix propositions acceptées par tout le monde. La pause ou l’arrêt prend effet avant la prochaine réservation.',
  'Refresh run receipt': 'Actualiser le bilan du traitement',
  'Run receipt': 'Bilan du traitement',
  Pause: 'Mettre en pause',
  Resume: 'Reprendre',
  Stop: 'Arrêter',
  Running: 'En cours',
  Stopped: 'Arrêté',
  Applied: 'Transférée',
  'No longer eligible': 'N’est plus admissible',
  'Processing failed': 'Échec du traitement',
  'Proposal version {version}': 'Version {version} de la proposition',
  'View original booking': 'Voir la réservation d’origine',
  'Checking the run receipt…': 'Consultation du bilan du traitement…',
  'Updating automatic handoff…': 'Mise à jour du transfert automatique…',
  'The departed member has rejoined this team.': 'Le membre parti a rejoint de nouveau l’équipe.',
  'The session that started or resumed this run lost access.':
    'La session qui a lancé ou repris ce traitement a perdu l’accès.',
  'The run expired.': 'Le traitement a expiré.',
  'No fully approved proposals are eligible for automatic handoff.':
    'Aucune proposition acceptée par tout le monde ne remplit les conditions du transfert automatique.',
  'A handoff run is already running or paused for this team.':
    'Un traitement est déjà en cours ou en pause dans cette équipe.',
  'Wait at least one minute between starting handoff runs.':
    'Attendez au moins une minute entre deux lancements de transfert.',
  'This run is no longer available.': 'Ce traitement n’est plus disponible.',
  'The run changed. Refresh the run receipt.': 'Le traitement a changé. Actualisez le bilan.',
  'Could not confirm that automatic handoff started. Try starting again.':
    'Impossible de confirmer le démarrage du transfert automatique. Réessayez de le lancer.',
  'Could not update automatic handoff. Refresh the run receipt before trying again.':
    'Impossible de mettre à jour le transfert automatique. Actualisez le bilan avant de réessayer.',
  'Could not load the run receipt. Try refreshing it.':
    'Impossible de charger le bilan du traitement. Essayez de l’actualiser.',
  'The automatic handoff queue is temporarily unavailable.':
    'La file de transfert automatique est temporairement indisponible.',
  'Start time': 'Heure de début',
  Active: 'Active',
  Expired: 'Expirée',
  Booker: 'Personne à l’origine de la réservation',
  Guest: 'Invité',
  Skipped: 'Ignoré',
  Unavailable: 'Indisponible',
  'Resending…': 'Renvoi en cours…',
  Cancel: 'Annuler',
  Paused: 'En pause',
  Completed: 'Terminé',
  Failed: 'Échec',
  Pending: 'En attente',

  // Departure handoff confirmations and host labels
  'Original host': 'Hôte d’origine',
  'Departed host': 'Hôte ayant quitté l’équipe',
  'Start automatic handoff?': 'Démarrer le transfert automatique ?',
  'Stop automatic handoff?': 'Arrêter le transfert automatique ?',
  'Start automatic handoff': 'Démarrer le transfert automatique',
  'This run processes up to {count} fully approved bookings, with at least {seconds} seconds between bookings. You can pause or stop it.':
    'Ce transfert traite jusqu’à {count} réservations approuvées par tous, avec au moins {seconds} secondes entre deux réservations. Vous pouvez le suspendre ou l’arrêter.',
  'Remaining bookings will not be processed. Their original bookings stay unchanged.':
    'Les réservations restantes ne seront pas traitées. Les réservations d’origine correspondantes resteront inchangées.',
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
  'No-shows': 'Absences',
  'Error:': 'Erreur :',

  // Time preferences
  'Time format': 'Format de l’heure',
  'First day of the week': 'Premier jour de la semaine',
  'Automatic (by language)': 'Automatique (selon la langue)',
  '12-hour clock': 'Format 12 heures',
  '24-hour clock': 'Format 24 heures',
  Monday: 'Lundi',
  Sunday: 'Dimanche',
  Saturday: 'Samedi',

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
}
