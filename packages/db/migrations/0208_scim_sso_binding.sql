SET LOCAL lock_timeout = '5s';

-- Existing connections start unbound. The constant default adds no table rewrite.
ALTER TABLE scim_connections
  ADD COLUMN sso_provider_id uuid,
  ADD COLUMN sso_binding_revision integer NOT NULL DEFAULT 1,
  ADD CONSTRAINT scim_connections_sso_binding_revision_check CHECK (sso_binding_revision > 0),
  ADD CONSTRAINT scim_connections_sso_provider_scope
    FOREIGN KEY (organization_id, sso_provider_id)
    REFERENCES sso_providers (organization_id, id) ON DELETE SET NULL (sso_provider_id);

CREATE FUNCTION scim_advance_sso_binding_revision() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_catalog AS $$
BEGIN
  NEW.sso_binding_revision := OLD.sso_binding_revision;
  IF NEW.sso_provider_id IS DISTINCT FROM OLD.sso_provider_id THEN
    NEW.sso_binding_revision := OLD.sso_binding_revision + 1;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER scim_connections_advance_sso_binding_revision BEFORE UPDATE ON scim_connections
  FOR EACH ROW EXECUTE FUNCTION scim_advance_sso_binding_revision();

-- Application writers serialize on the organization before changing either row.
CREATE FUNCTION scim_clear_retired_sso_provider_binding() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_catalog AS $$
BEGIN
  UPDATE scim_connections SET sso_provider_id = NULL
  WHERE organization_id = NEW.organization_id AND sso_provider_id = NEW.id;
  RETURN NEW;
END;
$$;

CREATE TRIGGER sso_providers_clear_scim_binding AFTER UPDATE OF retired_at ON sso_providers
  FOR EACH ROW WHEN (OLD.retired_at IS NULL AND NEW.retired_at IS NOT NULL)
  EXECUTE FUNCTION scim_clear_retired_sso_provider_binding();

-- The existing purpose check accepts historical NULLs. Require classification at issuance.
CREATE FUNCTION scim_require_claim_purpose() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_catalog AS $$
BEGIN
  RAISE EXCEPTION 'new SCIM claims require a purpose'
    USING ERRCODE = '23514', CONSTRAINT = 'scim_claims_require_purpose';
END;
$$;

CREATE TRIGGER scim_claims_require_purpose BEFORE INSERT ON scim_user_claims
  FOR EACH ROW WHEN (NEW.purpose IS NULL) EXECUTE FUNCTION scim_require_claim_purpose();

-- Invitation deletion may clear the association, while a later invitation has no claim.
CREATE FUNCTION scim_preserve_claim_invitation() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_catalog AS $$
BEGIN
  RAISE EXCEPTION 'SCIM claim invitation can only be cleared'
    USING ERRCODE = '23514', CONSTRAINT = 'scim_claims_preserve_invitation';
END;
$$;

CREATE TRIGGER scim_claims_preserve_invitation BEFORE UPDATE OF invitation_id ON scim_user_claims
  FOR EACH ROW WHEN (NEW.invitation_id IS NOT NULL AND NEW.invitation_id IS DISTINCT FROM OLD.invitation_id)
  EXECUTE FUNCTION scim_preserve_claim_invitation();
