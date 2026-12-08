SET LOCAL lock_timeout = '5s';

-- Mailbox conflict checks hold the organization lock. Bound the lookup to the
-- scoped address and unfinished claims, leaving expiry to the database clock.
CREATE INDEX scim_claims_unfinished_mailbox_idx ON scim_user_claims
  (organization_id, connection_id, lower(btrim(work_email)))
  WHERE completed_at IS NULL AND invalidated_at IS NULL;
