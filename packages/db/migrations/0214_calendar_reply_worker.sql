SET LOCAL lock_timeout = '5s';

ALTER TABLE calendar_reply_spool
  ADD COLUMN attempt_count smallint NOT NULL DEFAULT 0,
  ADD COLUMN next_attempt_at timestamptz,
  ADD COLUMN processing_outcome text,
  ADD COLUMN failure_reason text;

UPDATE calendar_reply_spool
SET next_attempt_at = received_at
WHERE encrypted_payload IS NOT NULL;

ALTER TABLE calendar_reply_spool
  ADD CONSTRAINT calendar_reply_spool_attempt_count_check CHECK (
    attempt_count BETWEEN 0 AND 5
  ) NOT VALID,
  ADD CONSTRAINT calendar_reply_spool_pending_check CHECK (
    (next_attempt_at IS NOT NULL) = (encrypted_payload IS NOT NULL)
    AND (next_attempt_at IS NULL OR isfinite(next_attempt_at))
  ) NOT VALID,
  ADD CONSTRAINT calendar_reply_spool_processing_outcome_check CHECK (
    processing_outcome IS NULL OR (
      outcome = 202 AND encrypted_payload IS NULL AND processing_outcome IN (
        'changed', 'advanced', 'duplicate', 'conflict', 'stale', 'ineligible',
        'unauthenticated', 'invalid_mime', 'invalid_itip', 'method_mismatch',
        'uid_mismatch', 'organizer_mismatch', 'unknown_attendee', 'inactive_revision',
        'future_sequence', 'unissued', 'outside_window', 'failed'
      )
    )
  ) NOT VALID,
  ADD CONSTRAINT calendar_reply_spool_failure_reason_check CHECK (
    (processing_outcome IS NOT DISTINCT FROM 'failed') = (failure_reason IS NOT NULL)
    AND (failure_reason IS NULL OR failure_reason IN ('retry_exhausted', 'unreadable_payload'))
  ) NOT VALID;

ALTER TABLE calendar_reply_spool VALIDATE CONSTRAINT calendar_reply_spool_attempt_count_check;
ALTER TABLE calendar_reply_spool VALIDATE CONSTRAINT calendar_reply_spool_pending_check;
ALTER TABLE calendar_reply_spool VALIDATE CONSTRAINT calendar_reply_spool_processing_outcome_check;
ALTER TABLE calendar_reply_spool VALIDATE CONSTRAINT calendar_reply_spool_failure_reason_check;

CREATE INDEX calendar_reply_spool_dispatch_idx
ON calendar_reply_spool (next_attempt_at, delivery_key)
WHERE next_attempt_at IS NOT NULL;
