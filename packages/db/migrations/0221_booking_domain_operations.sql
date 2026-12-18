SET LOCAL lock_timeout = '5s';

-- One current window per purpose-keyed subject. No cleartext tenant, IP,
-- domain or ACME account survives in the anti-abuse ledger.
CREATE TABLE booking_domain_quotas (
  scope text NOT NULL,
  subject_hash bytea NOT NULL,
  starts_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  used integer NOT NULL,
  PRIMARY KEY (scope, subject_hash),
  CONSTRAINT booking_domain_quotas_digest CHECK (octet_length(subject_hash) = 32),
  CONSTRAINT booking_domain_quotas_window CHECK (
    isfinite(starts_at) AND isfinite(expires_at) AND used > 0 AND (
      (scope = 'challenge' AND used <= 5 AND expires_at = starts_at + interval '24 hours')
      OR (scope = 'manual' AND used <= 1 AND expires_at = starts_at + interval '1 minute')
      OR (scope = 'ip' AND used <= 20 AND expires_at = starts_at + interval '1 hour')
      OR (scope = 'account' AND used <= 100 AND expires_at = starts_at + interval '3 hours')
      OR (scope = 'domain' AND used <= 20 AND expires_at = starts_at + interval '168 hours')
      OR (scope = 'name' AND used <= 2 AND expires_at = starts_at + interval '1 hour')
    )
  )
);
CREATE INDEX booking_domain_quotas_expiry ON booking_domain_quotas (expires_at);

-- Keep the sole reservation in booking_domains_held_name, even across purge.
-- No second namespace to check, race or reconcile. One receipt per retirement.
ALTER TABLE booking_domains ADD COLUMN cleanup_completed_at timestamptz,
  ADD CONSTRAINT booking_domains_cleanup CHECK (
    cleanup_completed_at IS NULL OR (
      state = 'retiring' AND isfinite(cleanup_completed_at)
      AND cleanup_completed_at >= retired_at AND cleanup_completed_at <= statement_timestamp()
    )
  );

CREATE FUNCTION require_booking_domain_cleanup() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF OLD.state = 'retiring' AND OLD.cleanup_completed_at IS NULL THEN
    RAISE EXCEPTION 'Booking name awaiting cleanup' USING ERRCODE = '23514';
  END IF;
  RETURN OLD;
END $$;
CREATE TRIGGER booking_domains_release BEFORE DELETE ON booking_domains
  FOR EACH ROW EXECUTE FUNCTION require_booking_domain_cleanup();

-- Only the current version can issue. The claim lock serializes insert with
-- cancellation, generation changes, deletion barriers and root deletion.
CREATE TABLE booking_domain_issuance (
  claim_id uuid PRIMARY KEY,
  generation uuid NOT NULL,
  revision integer NOT NULL,
  token uuid NOT NULL DEFAULT gen_random_uuid(),
  started_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  expires_at timestamptz NOT NULL,
  CONSTRAINT booking_domain_issuance_window CHECK (
    isfinite(started_at) AND expires_at > started_at
    AND expires_at <= started_at + interval '5 minutes'
  )
);

CREATE FUNCTION guard_booking_domain_issuance() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP = 'UPDATE' OR NEW.started_at > clock_timestamp() THEN
    RAISE EXCEPTION 'Invalid issuance window' USING ERRCODE = '23514';
  END IF;
  PERFORM FROM public.booking_domains
    WHERE id = NEW.claim_id AND generation = NEW.generation AND revision = NEW.revision
      AND state IN ('verified','active') AND last_check_outcome = 'positive'
      AND NEW.expires_at <= proof_expires_at
      AND (state <> 'active' OR NEW.expires_at <= tls_not_after)
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invalid issuance claim' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER booking_domain_issuance_guard AFTER INSERT OR UPDATE ON booking_domain_issuance
  FOR EACH ROW EXECUTE FUNCTION guard_booking_domain_issuance();

CREATE FUNCTION cancel_booking_domain_issuance() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  DELETE FROM public.booking_domain_issuance WHERE claim_id = OLD.id;
  RETURN NULL;
END $$;
CREATE TRIGGER booking_domains_cancel_issuance AFTER UPDATE OR DELETE ON booking_domains
  FOR EACH ROW EXECUTE FUNCTION cancel_booking_domain_issuance();
