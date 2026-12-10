SET LOCAL lock_timeout = '5s';

-- A signed callback may contain more than one event. Its request identity and the
-- underlying event identities have separate deduplication lifetimes.
CREATE TABLE mail_feedback_requests (
  provider_request_id text PRIMARY KEY
);

CREATE TABLE mail_feedback_events (
  provider_event_id text PRIMARY KEY,
  event_type text NOT NULL CHECK (event_type IN ('hard_bounce', 'soft_bounce', 'complaint')),
  recipient text NOT NULL CHECK (recipient = lower(btrim(recipient)) AND length(recipient) BETWEEN 3 AND 254),
  occurred_at timestamptz NOT NULL CHECK (isfinite(occurred_at)),
  reason text CHECK (reason ~ '^[a-z0-9][a-z0-9_-]{0,63}$'),
  -- Removal resets the soft-bounce count without making existing events replayable.
  cleared boolean NOT NULL DEFAULT false
);

CREATE INDEX mail_feedback_events_soft_bounce_window
  ON mail_feedback_events (recipient, occurred_at)
  WHERE event_type = 'soft_bounce' AND NOT cleared;

CREATE TABLE mail_suppressions (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  recipient text NOT NULL UNIQUE CHECK (recipient = lower(btrim(recipient)) AND length(recipient) BETWEEN 3 AND 254),
  reason text NOT NULL CHECK (reason IN ('mail_hard_bounce', 'mail_soft_bounce', 'mail_complaint')),
  suppressed_at timestamptz NOT NULL CHECK (isfinite(suppressed_at))
);

ALTER TABLE booking_notifications
  DROP CONSTRAINT booking_notifications_suppression_check,
  ADD CONSTRAINT booking_notifications_suppression_check CHECK (
    (outcome = 'suppressed' AND suppression_reason IS NOT NULL AND suppression_reason IN
      ('recipient_hourly_limit', 'recipient_daily_limit', 'instance_hourly_limit',
       'mail_hard_bounce', 'mail_soft_bounce', 'mail_complaint'))
    OR (outcome <> 'suppressed' AND suppression_reason IS NULL)
  );

ALTER TABLE booking_series_notifications
  DROP CONSTRAINT booking_series_notifications_suppression_reason_check,
  ADD CONSTRAINT booking_series_notifications_suppression_reason_check CHECK (
    suppression_reason IN ('recipient_hourly_limit', 'recipient_daily_limit', 'instance_hourly_limit',
                           'mail_hard_bounce', 'mail_soft_bounce', 'mail_complaint')
  );

ALTER TABLE invitation_deliveries
  DROP CONSTRAINT invitation_deliveries_error_code,
  ADD CONSTRAINT invitation_deliveries_error_code CHECK (last_error_code IN (
    'transport_error', 'smtp_auth', 'smtp_temporary', 'smtp_permanent', 'smtp_not_configured',
    'mail_rate_limited', 'interrupted', 'attempts_exhausted', 'invitation_ineligible',
    'legacy_delivery_unknown', 'mail_suppressed'
  ));
