SET LOCAL lock_timeout = '5s';

CREATE TABLE calendar_reply_spool (
  delivery_key bytea PRIMARY KEY CHECK (octet_length(delivery_key) = 32),
  received_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  outcome smallint NOT NULL CHECK (outcome IN (202, 400)),
  -- Accepted mail starts with a payload. Processing may erase it while retaining the receipt.
  encrypted_payload bytea,
  CONSTRAINT calendar_reply_spool_ttl_check CHECK (
    isfinite(received_at) AND expires_at = received_at + interval '24 hours'
  ),
  CONSTRAINT calendar_reply_spool_rejected_payload_check CHECK (
    outcome = 202 OR encrypted_payload IS NULL
  )
);

CREATE INDEX calendar_reply_spool_expiry_idx ON calendar_reply_spool (expires_at);
