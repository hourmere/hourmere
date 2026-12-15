-- Leave every existing claim unclassified. A missing invitation is also the result of
-- deletion, and an invitation-free claim alone cannot prove retained-member intent.
SET LOCAL lock_timeout = '5s';

ALTER TABLE scim_user_claims
  ADD COLUMN purpose text,
  ADD CONSTRAINT scim_claims_purpose_check CHECK (
    purpose IN ('invitation', 'sso_enrollment', 'retained_member_readmission') AND
    (invitation_id IS NULL OR purpose = 'invitation')
  );

CREATE FUNCTION scim_preserve_claim_purpose() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_catalog AS $$
BEGIN
  IF NEW.purpose IS DISTINCT FROM OLD.purpose THEN
    RAISE EXCEPTION 'SCIM claim purpose is immutable'
      USING ERRCODE = '23514', CONSTRAINT = 'scim_claims_preserve_purpose';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER scim_claims_preserve_purpose BEFORE UPDATE ON scim_user_claims
  FOR EACH ROW EXECUTE FUNCTION scim_preserve_claim_purpose();

ALTER TABLE scim_users
  ADD COLUMN admission_revision integer NOT NULL DEFAULT 1,
  ADD CONSTRAINT scim_users_admission_revision_check CHECK (admission_revision > 0);

CREATE FUNCTION scim_advance_user_admission_revision() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_catalog AS $$
BEGIN
  NEW.admission_revision := OLD.admission_revision;
  IF NEW.active IS DISTINCT FROM OLD.active OR
     lower(btrim(NEW.work_email)) IS DISTINCT FROM lower(btrim(OLD.work_email)) OR
     NEW.retired_at IS DISTINCT FROM OLD.retired_at THEN
    NEW.admission_revision := OLD.admission_revision + 1;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER scim_users_advance_admission_revision BEFORE UPDATE ON scim_users
  FOR EACH ROW EXECUTE FUNCTION scim_advance_user_admission_revision();
