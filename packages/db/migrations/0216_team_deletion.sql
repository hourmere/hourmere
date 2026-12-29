-- Recovery requires the same membership that held ownership at request time.
-- Historical bindings must never follow a re-admitted member or disappear by cascade.
CREATE TABLE team_deletion_owners (
  generation uuid REFERENCES deletion_requests(generation),
  user_id uuid,
  member_id uuid NOT NULL,
  PRIMARY KEY (generation, user_id)
);

-- Preserve the shared work intent as the single account -> team dependency.
-- A subsequent request for the same team must not satisfy the old dependency.
ALTER TABLE deletion_work
  ADD COLUMN linked_team_generation uuid GENERATED ALWAYS AS (
    CASE WHEN kind = 'linked_team' THEN (payload->>'generation')::uuid END
  ) STORED REFERENCES deletion_requests(generation),
  ADD CONSTRAINT deletion_work_team_binding CHECK (
    kind <> 'linked_team' OR
    (linked_team_generation IS NOT NULL AND linked_team_generation <> generation)
  );
CREATE INDEX deletion_work_team_dependency ON deletion_work(linked_team_generation)
  WHERE linked_team_generation IS NOT NULL;

-- Authentication can write on a separate connection after its original check.
-- Serialize issuance with the organization lock, then read a new statement snapshot.
CREATE FUNCTION reject_frozen_team_access() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  team uuid;
  target text;
  phase text;
BEGIN
  IF TG_TABLE_NAME = 'organization' THEN
    team := OLD.id;
  ELSIF TG_TABLE_NAME IN ('member','invitation') THEN
    team := CASE WHEN TG_OP = 'DELETE' THEN OLD."organizationId" ELSE NEW."organizationId" END;
    IF TG_OP = 'UPDATE' AND OLD."organizationId" <> team AND EXISTS (
      SELECT FROM deletion_barriers WHERE scope = 'organization' AND subject_id = OLD."organizationId"::text
    ) THEN
      RAISE EXCEPTION 'Team unavailable'
        USING ERRCODE = '23514', CONSTRAINT = 'team_access_suspended';
    END IF;
    -- Root purges cascade through memberships. A normal departure cannot use this path.
    IF TG_OP = 'DELETE' THEN
      IF NOT EXISTS (SELECT FROM auth.organization WHERE id = team)
        OR NOT EXISTS (SELECT FROM auth."user" WHERE id = OLD."userId")
      THEN RETURN OLD; END IF;
    END IF;
  ELSIF TG_TABLE_NAME IN ('session','apikey') THEN
    IF TG_TABLE_NAME = 'session' THEN
      target := NEW."activeOrganizationId";
    ELSE
      target := auth.scim_api_key_organization_id(NEW.metadata);
    END IF;
    IF target IS NULL OR NOT pg_input_is_valid(target, 'uuid') THEN RETURN NEW; END IF;
    team := target::uuid;
  ELSIF TG_TABLE_NAME = 'scim_team_mappings' THEN
    -- scim_team_mappings_guard already locked both endpoints in ID order.
    SELECT id INTO team FROM auth.organization
      WHERE id IN (NEW.parent_organization_id, NEW.child_organization_id)
      AND EXISTS (SELECT FROM deletion_barriers WHERE scope = 'organization' AND subject_id = id::text)
      LIMIT 1;
    IF NOT FOUND THEN RETURN NEW; END IF;
  ELSE
    team := NEW.organization_id;
  END IF;

  -- Deletion locks every existing membership and invitation before installing
  -- the barrier. Do not take the parent after an existing child row lock.
  IF TG_TABLE_NAME IN ('member','invitation') THEN
    IF TG_OP = 'INSERT' OR (TG_OP = 'UPDATE' AND OLD."organizationId" <> team) THEN
      PERFORM FROM auth.organization WHERE id = team FOR KEY SHARE;
    END IF;
  ELSIF TG_TABLE_NAME <> 'organization' THEN
    PERFORM FROM auth.organization WHERE id = team FOR KEY SHARE;
  END IF;
  SELECT r.state INTO phase FROM deletion_barriers b
    JOIN deletion_requests r USING (generation)
    WHERE b.scope = 'organization' AND b.subject_id = team::text;
  IF FOUND THEN
    IF TG_TABLE_NAME = 'organization' AND TG_OP = 'DELETE' AND phase = 'purging' THEN
      -- Keep the live unique claim until the root deletion commits. Older rename
      -- reservations retain their original expiration through ON DELETE SET NULL.
      PERFORM pg_advisory_xact_lock(hashtextextended(
        'hourmere.team-slug:' || lower(OLD.slug COLLATE pg_catalog.pg_unicode_fast), 0));
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'Team unavailable'
      USING ERRCODE = '23514', CONSTRAINT = 'team_access_suspended';
  END IF;
  -- A session may continue using other spaces. Selecting a recovered team
  -- requires a sign-in after cancellation, even on a concurrent native switch.
  IF TG_TABLE_NAME = 'session' THEN
    IF EXISTS (
      SELECT FROM deletion_work w JOIN deletion_requests r USING (generation)
      WHERE w.kind = 'purge' AND w.target_id = team::text AND w.completed_at >= NEW."createdAt"
        AND r.scope = 'organization' AND r.subject_id = team::text AND r.state = 'cancelled'
    ) THEN
      RAISE EXCEPTION 'Team sign-in required'
        USING ERRCODE = '23514', CONSTRAINT = 'team_sign_in_required';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER team_access_guard BEFORE UPDATE OR DELETE ON auth.organization
  FOR EACH ROW EXECUTE FUNCTION reject_frozen_team_access();
CREATE TRIGGER team_access_guard BEFORE INSERT OR UPDATE OR DELETE ON auth.member
  FOR EACH ROW EXECUTE FUNCTION reject_frozen_team_access();
CREATE TRIGGER team_access_guard BEFORE INSERT OR UPDATE ON auth.invitation
  FOR EACH ROW EXECUTE FUNCTION reject_frozen_team_access();
CREATE TRIGGER team_access_guard BEFORE INSERT OR UPDATE OF "activeOrganizationId" ON auth.session
  FOR EACH ROW EXECUTE FUNCTION reject_frozen_team_access();
CREATE TRIGGER team_access_guard BEFORE INSERT OR UPDATE OF metadata ON auth.apikey
  FOR EACH ROW EXECUTE FUNCTION reject_frozen_team_access();
CREATE TRIGGER team_access_guard BEFORE INSERT ON organization_ownership_transfers
  FOR EACH ROW EXECUTE FUNCTION reject_frozen_team_access();
CREATE TRIGGER team_access_guard BEFORE INSERT ON scim_provisioning_tokens
  FOR EACH ROW EXECUTE FUNCTION reject_frozen_team_access();
CREATE TRIGGER team_access_guard BEFORE INSERT ON scim_team_mappings
  FOR EACH ROW EXECUTE FUNCTION reject_frozen_team_access();
CREATE TRIGGER team_access_guard BEFORE INSERT ON mcp_oauth_grants
  FOR EACH ROW EXECUTE FUNCTION reject_frozen_team_access();
CREATE TRIGGER team_access_guard BEFORE INSERT ON mcp_oauth_intents
  FOR EACH ROW EXECUTE FUNCTION reject_frozen_team_access();
-- Recovery step-ups never issue a session. Their parent proof and operation
-- binding are checked by the SSO service at start and completion.
CREATE TRIGGER sso_attempts_team_access_guard BEFORE INSERT ON sso_attempts
  FOR EACH ROW WHEN (NOT (
    (NEW.kind = 'fresh_proof' AND NEW.operation = 'cancelTeamDeletion')
    OR (NEW.kind = 'link' AND NEW.operation IN ('oidcStepUp','samlStepUp','samlCompleteStepUp'))
  )) EXECUTE FUNCTION reject_frozen_team_access();
