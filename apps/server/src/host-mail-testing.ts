/** Synthetic configuration only. No server or SMTP connection is opened. */
export const hostMailTestSettings = {
  PUBLIC_URL: 'https://hourmere.example',
  SMTP_URL: 'smtps://core:synthetic@relay.example:465',
  MAIL_FROM: 'core@hourmere.example',
  MAIL_WEBHOOK_SECRET: 'synthetic-verification-key',
  CLOUD_HOST_MAIL_SMTP_URL: 'smtps://pilot:separate@relay.example:465',
  CLOUD_HOST_MAIL_FROM: 'host@messages.hourmere.example',
  CLOUD_HOST_MAIL_AGENT_ID: 'test-agent',
  CLOUD_HOST_MAIL_WEBHOOK_SECRET: 'synthetic-custom-verification-key',
  CLOUD_HOST_MAIL_PROBE_RECIPIENT: 'probe@sink.example',
  CLOUD_HOST_MAIL_POLICY_VERSION: '1',
}
