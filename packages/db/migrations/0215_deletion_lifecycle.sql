-- The random generation fences asynchronous work across cancellation and re-request.
-- Subject mappings deliberately do not own the user or organization roots.
CREATE TABLE deletion_requests (
  generation uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  receipt uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  scope text NOT NULL CHECK (scope IN ('account', 'organization')),
  subject_id text NOT NULL,
  requested_by text NOT NULL,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','cancelled','purging','purged')),
  requested_at timestamptz NOT NULL,
  cancel_before timestamptz NOT NULL,
  purge_before timestamptz NOT NULL,
  CONSTRAINT deletion_request_clock CHECK (isfinite(requested_at)
    AND cancel_before = requested_at + interval '672 hours'
    AND purge_before = requested_at + interval '720 hours')
);
CREATE UNIQUE INDEX deletion_open_subject ON deletion_requests(scope, subject_id)
  WHERE state IN ('pending','purging');

-- An account request also bars its personal organization. An independent team
-- request must never be lifted by recovery of the owner's account.
CREATE TABLE deletion_barriers (
  scope text CHECK (scope IN ('account', 'organization')),
  subject_id text,
  generation uuid NOT NULL REFERENCES deletion_requests(generation),
  PRIMARY KEY (scope, subject_id)
);
CREATE TABLE deletion_work (
  generation uuid REFERENCES deletion_requests(generation),
  kind text,
  target_id text,
  payload jsonb NOT NULL DEFAULT '{}',
  completed_at timestamptz,
  PRIMARY KEY (generation, kind, target_id)
);
CREATE INDEX deletion_work_target ON deletion_work(kind, target_id);

-- A signed, purpose-specific capability is reconstructed only by the mail worker.
-- Session ids must outlive session revocation for exact response replay.
CREATE TABLE deletion_proofs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL,
  action text NOT NULL,
  session_id uuid,
  browser_digest text,
  revision text NOT NULL,
  mailbox_digest text NOT NULL,
  generation uuid REFERENCES deletion_requests(generation),
  issued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  consumed_at timestamptz,
  CONSTRAINT deletion_proof_binding CHECK (
    (action = 'request' AND session_id IS NOT NULL AND browser_digest IS NOT NULL
      AND (generation IS NULL) = (consumed_at IS NULL))
    OR (action = 'cancel' AND session_id IS NULL AND browser_digest IS NULL AND generation IS NOT NULL)
  )
);
CREATE INDEX deletion_proof_rate ON deletion_proofs(user_id, action, issued_at);

-- Better Auth writes on separate connections, sometimes after the application's
-- authorization check. Serialize issuance with the deletion actor's UPDATE lock,
-- then read the durable barrier with a fresh READ COMMITTED statement snapshot.
CREATE FUNCTION reject_suspended_account_access() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  actor uuid;
  proof jsonb;
BEGIN
  IF TG_TABLE_NAME = 'verification' THEN
    -- This column can contain non-JSON values for unrelated provider operations.
    IF NOT pg_input_is_valid(NEW.value, 'jsonb') THEN RETURN NEW; END IF;
    proof := NEW.value::jsonb;
    IF proof->>'type' = 'magic-link' THEN
      SELECT id INTO actor FROM auth."user"
        WHERE email = lower(proof->>'email') FOR KEY SHARE;
    ELSIF proof->>'type' = 'authorization_code' THEN
      actor := (proof->>'userId')::uuid;
    ELSE
      RETURN NEW;
    END IF;
  ELSIF TG_TABLE_NAME = 'user' THEN
    -- Reserve the normalized mailbox through recovery, including signup via
    -- another identity provider. Do not accept profile edits while suspended.
    IF EXISTS (
      SELECT FROM deletion_barriers b JOIN auth."user" u ON u.id::text = b.subject_id
      WHERE b.scope = 'account' AND (u.id = NEW.id OR lower(u.email) = lower(NEW.email))
    ) THEN
      RAISE EXCEPTION 'Account unavailable'
        USING ERRCODE = '23514', CONSTRAINT = 'account_access_suspended';
    END IF;
    RETURN NEW;
  ELSIF TG_TABLE_NAME = 'apikey' THEN
    IF NOT pg_input_is_valid(NEW."referenceId", 'uuid') THEN RETURN NEW; END IF;
    actor := NEW."referenceId"::uuid;
  ELSIF TG_TABLE_NAME IN ('mcp_oauth_grants', 'mcp_oauth_intents') THEN
    actor := NEW.user_id;
  ELSE
    actor := NEW."userId";
  END IF;
  IF actor IS NULL THEN RETURN NEW; END IF;
  IF TG_OP = 'INSERT' AND proof->>'type' IS DISTINCT FROM 'magic-link' THEN
    PERFORM FROM auth."user" WHERE id = actor FOR KEY SHARE;
  END IF;
  IF EXISTS (SELECT FROM deletion_barriers WHERE scope = 'account' AND subject_id = actor::text) THEN
    IF proof->>'type' = 'magic-link' THEN
      -- Keep the public success response and normal queueing path identical.
      -- Neither a delayed delivery nor recovery can make this credential usable.
      NEW."expiresAt" := 'epoch';
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Account unavailable'
      USING ERRCODE = '23514', CONSTRAINT = 'account_access_suspended';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER account_access_guard BEFORE INSERT OR UPDATE ON auth."user"
  FOR EACH ROW EXECUTE FUNCTION reject_suspended_account_access();
CREATE TRIGGER account_access_guard BEFORE INSERT ON auth.session
  FOR EACH ROW EXECUTE FUNCTION reject_suspended_account_access();
CREATE TRIGGER account_access_guard BEFORE INSERT ON auth.member
  FOR EACH ROW EXECUTE FUNCTION reject_suspended_account_access();
CREATE TRIGGER account_access_guard BEFORE INSERT ON auth.apikey
  FOR EACH ROW EXECUTE FUNCTION reject_suspended_account_access();
CREATE TRIGGER account_access_guard BEFORE INSERT ON auth.account
  FOR EACH ROW EXECUTE FUNCTION reject_suspended_account_access();
CREATE TRIGGER account_token_guard BEFORE UPDATE OF "accessToken", "refreshToken", "idToken" ON auth.account
  FOR EACH ROW WHEN (NEW."accessToken" IS NOT NULL OR NEW."refreshToken" IS NOT NULL OR NEW."idToken" IS NOT NULL)
  EXECUTE FUNCTION reject_suspended_account_access();
CREATE TRIGGER account_access_guard BEFORE INSERT ON auth.verification
  FOR EACH ROW EXECUTE FUNCTION reject_suspended_account_access();
CREATE TRIGGER account_access_guard BEFORE INSERT ON auth."oauthConsent"
  FOR EACH ROW EXECUTE FUNCTION reject_suspended_account_access();
CREATE TRIGGER account_access_guard BEFORE INSERT ON auth."oauthAccessToken"
  FOR EACH ROW EXECUTE FUNCTION reject_suspended_account_access();
CREATE TRIGGER account_access_guard BEFORE INSERT ON auth."oauthRefreshToken"
  FOR EACH ROW EXECUTE FUNCTION reject_suspended_account_access();
CREATE TRIGGER account_access_guard BEFORE INSERT ON mcp_oauth_grants
  FOR EACH ROW EXECUTE FUNCTION reject_suspended_account_access();
CREATE TRIGGER account_access_guard BEFORE INSERT ON mcp_oauth_intents
  FOR EACH ROW EXECUTE FUNCTION reject_suspended_account_access();
