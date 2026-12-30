SET LOCAL lock_timeout = '5s';

-- A random generation also fences work across release and a later claim.
-- This is private booking proof, independent of mailbox and SSO authority.
CREATE TABLE booking_domains (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid REFERENCES auth.organization(id) ON DELETE SET NULL,
  name text COLLATE "C" NOT NULL,
  generation uuid NOT NULL,
  revision integer NOT NULL DEFAULT 1,
  state text NOT NULL DEFAULT 'pending',
  challenge_digest text,
  challenge_expires_at timestamptz,
  generation_expires_at timestamptz,
  proof_expires_at timestamptz,
  staged_generation uuid,
  staged_digest text,
  staged_expires_at timestamptz,
  last_check_outcome text,
  last_checked_at timestamptz,
  next_check_at timestamptz NOT NULL,
  tls_checked_at timestamptz,
  tls_not_after timestamptz,
  suspended_at timestamptz,
  retired_at timestamptz,
  quarantine_until timestamptz,

  -- The caller additionally checks the public suffix list and operator zones.
  CONSTRAINT booking_domains_name CHECK (
    length('_hourmere-booking.' || name) <= 253
    AND name ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.){2,}[a-z]([a-z0-9-]{0,61}[a-z0-9])?$'
    AND name !~ '(^|\.)xn--'
  ),
  CONSTRAINT booking_domains_state CHECK (
    state IN ('pending','verified','active','suspended','retiring')
    AND (organization_id IS NOT NULL OR state = 'retiring')
    AND (state = 'pending') = (challenge_expires_at IS NOT NULL)
    AND (state = 'suspended') = (suspended_at IS NOT NULL)
    AND (state = 'retiring') = (retired_at IS NOT NULL)
    AND (retired_at IS NULL) = (quarantine_until IS NULL)
    AND (retired_at IS NULL OR quarantine_until = retired_at + interval '168 hours')
  ),
  CONSTRAINT booking_domains_proof CHECK (
    (challenge_digest IS NULL OR challenge_digest ~ '^[0-9a-f]{64}$')
    AND (generation_expires_at IS NULL) = (proof_expires_at IS NULL)
    AND (challenge_digest IS NOT NULL) = (state = 'pending' OR proof_expires_at IS NOT NULL)
    AND (state NOT IN ('verified','active') OR proof_expires_at IS NOT NULL)
    AND (proof_expires_at IS NULL OR (
      state IN ('verified','active','retiring') AND organization_id IS NOT NULL
      AND proof_expires_at <= generation_expires_at AND last_checked_at IS NOT NULL
      AND proof_expires_at <= last_checked_at + interval '24 hours'
    ))
  ),
  CONSTRAINT booking_domains_staged CHECK (
    (staged_generation IS NULL) = (staged_digest IS NULL)
    AND (staged_generation IS NULL) = (staged_expires_at IS NULL)
    AND (staged_generation IS NULL OR (
      state IN ('verified','active','suspended') AND staged_generation <> generation
      AND staged_digest ~ '^[0-9a-f]{64}$' AND staged_digest IS DISTINCT FROM challenge_digest
    ))
  ),
  CONSTRAINT booking_domains_observations CHECK (
    (last_checked_at IS NULL) = (last_check_outcome IS NULL)
    AND (last_checked_at IS NULL OR (organization_id IS NOT NULL AND
      last_check_outcome IN ('positive','failed','unknown')))
    AND (state <> 'pending' OR last_check_outcome IS DISTINCT FROM 'positive')
    AND (state NOT IN ('verified','active') OR last_check_outcome <> 'failed')
    AND (tls_checked_at IS NULL) = (tls_not_after IS NULL)
    AND (state <> 'active' OR tls_checked_at IS NOT NULL)
    AND (tls_checked_at IS NULL OR (state IN ('active','retiring')
      AND proof_expires_at IS NOT NULL AND tls_not_after > tls_checked_at))
  ),
  CONSTRAINT booking_domains_finite CHECK (
    isfinite(next_check_at) AND isfinite(coalesce(challenge_expires_at, next_check_at))
    AND isfinite(coalesce(generation_expires_at, next_check_at))
    AND isfinite(coalesce(proof_expires_at, next_check_at))
    AND isfinite(coalesce(staged_expires_at, next_check_at))
    AND isfinite(coalesce(last_checked_at, next_check_at))
    AND isfinite(coalesce(tls_checked_at, next_check_at))
    AND isfinite(coalesce(tls_not_after, next_check_at))
    AND isfinite(coalesce(suspended_at, next_check_at))
    AND isfinite(coalesce(retired_at, next_check_at))
  )
);

CREATE UNIQUE INDEX booking_domains_live_organization ON booking_domains (organization_id)
  WHERE state <> 'retiring';
CREATE UNIQUE INDEX booking_domains_held_name ON booking_domains (name)
  WHERE state <> 'pending';
-- Also find retired names when freezing or purging their organization.
CREATE INDEX booking_domains_organization ON booking_domains (organization_id);
CREATE INDEX booking_domains_due ON booking_domains (next_check_at, id);

CREATE FUNCTION guard_booking_domain() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  at_time timestamptz := clock_timestamp();
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.state = 'pending' OR (OLD.state = 'retiring' AND OLD.quarantine_until <= at_time)
      THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'Booking name still held' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.state <> 'pending' OR NEW.revision <> 1 THEN
      RAISE EXCEPTION 'Invalid initial claim' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.organization_id IS NULL AND OLD.organization_id IS NOT NULL
      AND NOT EXISTS (SELECT FROM auth.organization WHERE id = OLD.organization_id) THEN
    -- FK action during root purge. Keep only the exact cleanup identity and hold.
    NEW := OLD;
    NEW.organization_id := NULL;
    NEW.revision := OLD.revision + 1;
    NEW.state := 'retiring';
    NEW.retired_at := coalesce(OLD.retired_at, at_time);
    NEW.quarantine_until := NEW.retired_at + interval '168 hours';
    NEW.next_check_at := NEW.quarantine_until;
    NEW.suspended_at := NULL;
    NEW.challenge_digest := NULL;
    NEW.proof_expires_at := NULL;
    NEW.generation_expires_at := NULL;
    NEW.staged_generation := NULL;
    NEW.staged_digest := NULL;
    NEW.staged_expires_at := NULL;
    NEW.last_checked_at := NULL;
    NEW.last_check_outcome := NULL;
    NEW.tls_checked_at := NULL;
    NEW.tls_not_after := NULL;
    RETURN NEW;
  ELSE
    IF (NEW.id, NEW.organization_id, NEW.name) IS DISTINCT FROM (OLD.id, OLD.organization_id, OLD.name)
       OR NEW.revision <> OLD.revision + 1 THEN
      RAISE EXCEPTION 'Invalid claim identity or revision' USING ERRCODE = '23514';
    END IF;
    IF NEW.state <> OLD.state AND NOT (
      (OLD.state = 'pending' AND NEW.state = 'verified')
      OR (OLD.state = 'verified' AND NEW.state = 'active')
      OR (OLD.state IN ('verified','active') AND NEW.state = 'suspended')
      OR (OLD.state = 'suspended' AND NEW.state = 'verified' AND NEW.generation <> OLD.generation)
      OR (OLD.state IN ('verified','active','suspended') AND NEW.state = 'retiring')
    ) THEN
      RAISE EXCEPTION 'Invalid claim transition' USING ERRCODE = '23514';
    END IF;
    IF NEW.state = 'retiring' AND (
      (OLD.retired_at IS NULL AND NEW.retired_at < statement_timestamp())
      OR (OLD.retired_at IS NOT NULL AND NEW.retired_at IS DISTINCT FROM OLD.retired_at)
      OR (NEW.proof_expires_at IS NOT NULL AND NEW.proof_expires_at IS DISTINCT FROM OLD.proof_expires_at)
    ) THEN
      RAISE EXCEPTION 'Invalid retirement' USING ERRCODE = '23514';
    END IF;
    IF NEW.staged_generation = OLD.staged_generation AND (
      NEW.staged_digest <> OLD.staged_digest OR NEW.staged_expires_at > OLD.staged_expires_at
    ) THEN
      RAISE EXCEPTION 'Invalid staged challenge' USING ERRCODE = '23514';
    END IF;
    IF NEW.state IN ('verified','active') AND (
      NEW.state <> OLD.state OR NEW.generation <> OLD.generation
      OR NEW.proof_expires_at > OLD.proof_expires_at
      OR NEW.tls_checked_at IS DISTINCT FROM OLD.tls_checked_at
    ) AND (NEW.last_check_outcome IS DISTINCT FROM 'positive'
      OR NEW.proof_expires_at <= at_time OR OLD.proof_expires_at <= at_time
      OR OLD.tls_not_after <= at_time) THEN
      RAISE EXCEPTION 'Fresh booking proof required' USING ERRCODE = '23514';
    END IF;
    IF NEW.generation <> OLD.generation THEN
      IF NEW.state = 'pending' THEN
        IF NEW.challenge_digest = OLD.challenge_digest THEN
          RAISE EXCEPTION 'Challenge reused' USING ERRCODE = '23514';
        END IF;
      ELSIF NEW.generation IS DISTINCT FROM OLD.staged_generation
         OR NEW.challenge_digest IS DISTINCT FROM OLD.staged_digest
         OR NEW.staged_generation IS NOT NULL OR NEW.state NOT IN ('verified','active')
         OR OLD.staged_expires_at <= at_time THEN
        RAISE EXCEPTION 'Invalid staged proof' USING ERRCODE = '23514';
      END IF;
    ELSIF (NEW.challenge_digest IS NOT NULL AND NEW.challenge_digest IS DISTINCT FROM OLD.challenge_digest)
       OR (NEW.challenge_expires_at IS NOT NULL AND NEW.challenge_expires_at <> OLD.challenge_expires_at)
       OR (OLD.generation_expires_at IS NOT NULL AND NEW.generation_expires_at <> OLD.generation_expires_at)
       OR (OLD.state = 'pending' AND NEW.state = 'verified' AND OLD.challenge_expires_at <= at_time) THEN
      RAISE EXCEPTION 'Invalid proof renewal' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF NEW.challenge_expires_at > at_time + interval '48 hours'
     OR NEW.staged_expires_at > at_time + interval '48 hours'
     OR NEW.generation_expires_at > at_time + interval '8760 hours'
     OR NEW.proof_expires_at > at_time + interval '24 hours' THEN
    RAISE EXCEPTION 'Invalid claim deadline' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER booking_domains_guard BEFORE INSERT OR UPDATE OR DELETE ON booking_domains
  FOR EACH ROW EXECUTE FUNCTION guard_booking_domain();

-- Pending attempts have never owned the name. Remove them before the FK action.
-- Freezing a space also invalidates in-flight work, even if deletion is cancelled.
CREATE FUNCTION stop_booking_domains() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
DECLARE
  org uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    org := OLD.id;
  ELSE
    IF NEW.scope <> 'organization' OR NOT pg_input_is_valid(NEW.subject_id, 'uuid') THEN
      RETURN NEW;
    END IF;
    org := NEW.subject_id::uuid;
  END IF;
  DELETE FROM public.booking_domains WHERE organization_id = org AND state = 'pending';
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  UPDATE public.booking_domains SET revision = revision + 1,
    state = CASE WHEN state = 'retiring' THEN state ELSE 'suspended' END,
    suspended_at = CASE WHEN state <> 'retiring' THEN coalesce(suspended_at, statement_timestamp()) END,
    challenge_digest = NULL, proof_expires_at = NULL, generation_expires_at = NULL,
    staged_generation = NULL, staged_digest = NULL, staged_expires_at = NULL,
    tls_checked_at = NULL, tls_not_after = NULL, next_check_at = statement_timestamp()
  WHERE organization_id = org;
  RETURN NEW;
END $$;
CREATE TRIGGER booking_domains_freeze AFTER INSERT ON deletion_barriers
  FOR EACH ROW EXECUTE FUNCTION stop_booking_domains();
CREATE TRIGGER booking_domains_purge BEFORE DELETE ON auth.organization
  FOR EACH ROW EXECUTE FUNCTION stop_booking_domains();
