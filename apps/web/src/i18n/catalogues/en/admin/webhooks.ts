export const webhooks = {
  // Signed webhook administration
  'Checking webhook access…': 'Checking webhook access…',
  'No webhook endpoints yet.': 'No webhook endpoints yet.',
  'Add webhook': 'Add webhook',
  'Create webhook': 'Create webhook',
  'Edit webhook': 'Edit webhook',
  'Destination origin': 'Destination origin',
  'Destination URL': 'Destination URL',
  'Endpoint ID': 'Endpoint ID',
  'Webhook events': 'Webhook events',
  'Choose at least one event.': 'Choose at least one event.',
  'Booking reschedule requested': 'Booking reschedule requested',
  'Booking reschedule request expired': 'Booking reschedule request expired',
  'Attendee no-show changed': 'Attendee no-show changed',
  'Workflow executed': 'Workflow executed',
  'Unknown event': 'Unknown event',
  Paused: 'Paused',
  'Pause webhook': 'Pause webhook',
  'Resume webhook': 'Resume webhook',
  'A delivery in progress may finish after you pause this endpoint.':
    'A delivery in progress may finish after you pause this endpoint.',
  'Skipped deliveries stay skipped after resuming.':
    'Skipped deliveries stay skipped after resuming.',
  'Save subscriptions': 'Save subscriptions',
  'Subscription editing is unavailable for this endpoint.':
    'Subscription editing is unavailable for this endpoint.',
  'Rotate signing secret…': 'Rotate signing secret…',
  'Rotate signing secret': 'Rotate signing secret',
  'Delete webhook…': 'Delete webhook…',
  'Delete webhook': 'Delete webhook',
  'Prepare your receiver to install the new signing secret immediately. All subsequent attempts, including retries, use the new secret.':
    'Prepare your receiver to install the new signing secret immediately. All subsequent attempts, including retries, use the new secret.',
  'Deleting this endpoint permanently removes its retained deliveries. Workflows that reference this ID must be updated separately.':
    'Deleting this endpoint permanently removes its retained deliveries. Workflows that reference this ID must be updated separately.',
  'Signing secret': 'Signing secret',
  'Save this signing secret in your receiver’s secret store. You can see it only here.':
    'Save this signing secret in your receiver’s secret store. You can see it only here.',
  'Copy signing secret': 'Copy signing secret',
  'Webhook endpoint created.': 'Webhook endpoint created.',
  'Webhook endpoint updated.': 'Webhook endpoint updated.',
  'Webhook endpoint deleted.': 'Webhook endpoint deleted.',
  'Webhook signing secret rotated.': 'Webhook signing secret rotated.',
  'This webhook endpoint is no longer available.': 'This webhook endpoint is no longer available.',
  'Workflow events are unavailable on this instance.':
    'Workflow events are unavailable on this instance.',
  'Creating webhooks and rotating signing secrets are unavailable on this instance.':
    'Creating webhooks and rotating signing secrets are unavailable on this instance.',
  'This space can have up to ten webhook endpoints, including paused endpoints.':
    'This space can have up to ten webhook endpoints, including paused endpoints.',
  'Check the webhook settings and try again.': 'Check the webhook settings and try again.',
  'The webhook change could not be confirmed. Refresh the list before taking another action.':
    'The webhook change could not be confirmed. Refresh the list before taking another action.',
  'Creation could not be confirmed. Refresh the list and confirm the endpoint ID before rotating its secret.':
    'Creation could not be confirmed. Refresh the list and confirm the endpoint ID before rotating its secret.',
  'Rotation could not be confirmed. The previous secret may already have been replaced. Refresh the list before taking another action.':
    'Rotation could not be confirmed. The previous secret may already have been replaced. Refresh the list before taking another action.',
  'Refreshing webhook endpoints…': 'Refreshing webhook endpoints…',
  'Saving webhook settings…': 'Saving webhook settings…',
  'Refresh webhook endpoints': 'Refresh webhook endpoints',
  // Webhook delivery history
  'Delivery history': 'Delivery history',
  'Refresh history': 'Refresh history',
  'Loading deliveries…': 'Loading deliveries…',
  'Loading older deliveries…': 'Loading older deliveries…',
  'Load older deliveries': 'Load older deliveries',
  'No deliveries retained in the last 30 days.': 'No deliveries retained in the last 30 days.',
  '{count} deliveries shown.': '{count} deliveries shown.',
  'Could not load webhook deliveries.': 'Could not load webhook deliveries.',
  'Could not load older deliveries.': 'Could not load older deliveries.',
  'This delivery history page is no longer available. Refresh history to start again.':
    'This delivery history page is no longer available. Refresh history to start again.',
  'webhook.delivery.pending': 'Pending',
  Delivered: 'Delivered',
  Failed: 'Failed',
  'Unknown status': 'Unknown status',
  Attempts: 'Attempts',
  'HTTP status': 'HTTP status',
  'Created at': 'Created at',
  'Last attempted at': 'Last attempted at',
  'Delivered at': 'Delivered at',
  'Delivery ID': 'Delivery ID',
  'Event ID': 'Event ID',
  'Last error': 'Last error',
  'Transport error': 'Transport error',
  'HTTP error': 'HTTP error',
  'Webhook disabled': 'Webhook disabled',
  'Delivery expired': 'Delivery expired',
  'Signing secret unavailable': 'Signing secret unavailable',
  'Delivery interrupted': 'Delivery interrupted',
  'Delivery job unavailable': 'Delivery job unavailable',
  'Unknown delivery error': 'Unknown delivery error',
  // Webhook secret rotation
  'Grace period': 'Grace period',
  '24 hours': '24 hours',
  'Switch immediately (0 hours)': 'Switch immediately (0 hours)',
  'During a grace period, your receiver must accept multiple comma-separated signatures and verify any valid one.':
    'During a grace period, your receiver must accept multiple comma-separated signatures and verify any valid one.',
  'Switch your receiver to the new secret by {date}.':
    'Switch your receiver to the new secret by {date}.',
  'Switch your receiver to the new secret now.': 'Switch your receiver to the new secret now.',
} as const
