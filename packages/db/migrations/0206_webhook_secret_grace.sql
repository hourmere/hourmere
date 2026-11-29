-- Retain at most one encrypted predecessor per endpoint until its grace period ends.
CREATE TABLE webhook_secret_graces (
  webhook_id uuid PRIMARY KEY REFERENCES webhooks (id) ON DELETE CASCADE,
  previous_secret_ciphertext bytea NOT NULL,
  expires_at timestamptz NOT NULL
);

CREATE INDEX webhook_secret_graces_expiry_idx ON webhook_secret_graces (expires_at, webhook_id);
