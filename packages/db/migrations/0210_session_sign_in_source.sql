SET LOCAL lock_timeout = '5s';

-- Surviving sessions may already have lost their SSO proof. Absence of one
-- cannot establish an independent sign-in, so old rows read as unknown.
ALTER TABLE auth.session
  ADD COLUMN sign_in_source text NOT NULL DEFAULT 'unknown',
  ADD CONSTRAINT session_sign_in_source_check
    CHECK (sign_in_source IN ('unknown', 'mailbox', 'google', 'microsoft', 'oidc', 'saml'));

CREATE FUNCTION auth.guard_session_sign_in_source() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  RAISE EXCEPTION 'the session sign-in source is immutable'
    USING ERRCODE = '23514', CONSTRAINT = 'session_sign_in_source_immutable';
END;
$$;

CREATE TRIGGER session_sign_in_source_immutable BEFORE UPDATE ON auth.session
  FOR EACH ROW WHEN (NEW.sign_in_source IS DISTINCT FROM OLD.sign_in_source)
  EXECUTE FUNCTION auth.guard_session_sign_in_source();
