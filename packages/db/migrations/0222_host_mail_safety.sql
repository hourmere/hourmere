SET LOCAL lock_timeout = '5s';

-- Private Cloud state. Only the instance sentinel is installed. No organization,
-- existing definition, revision or booking is grandfathered into the pilot.
CREATE TABLE host_mail_scopes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid UNIQUE NULLS NOT DISTINCT REFERENCES auth.organization(id) ON DELETE CASCADE,
  generation integer NOT NULL DEFAULT 1 CHECK (generation > 0),
  pilot_approved boolean NOT NULL DEFAULT false CHECK (organization_id IS NOT NULL OR NOT pilot_approved),
  suspended boolean NOT NULL DEFAULT false,
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp() CHECK (isfinite(changed_at)),
  UNIQUE (organization_id, id)
);
INSERT INTO host_mail_scopes DEFAULT VALUES;

CREATE FUNCTION guard_host_mail_scope() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- An operator cannot recreate a suspended scope at its initial generation.
    IF OLD.organization_id IS NULL OR EXISTS (SELECT FROM auth.organization WHERE id=OLD.organization_id)
    THEN RAISE EXCEPTION 'Safety scope is retained' USING ERRCODE='23514'; END IF;
    RETURN OLD;
  END IF;
  IF NEW.id <> OLD.id OR NEW.organization_id IS DISTINCT FROM OLD.organization_id
      OR NEW.generation <> OLD.generation + 1 THEN
    RAISE EXCEPTION 'Invalid safety transition' USING ERRCODE='23514';
  END IF;
  NEW.changed_at := clock_timestamp();
  RETURN NEW;
END
$$;
CREATE TRIGGER host_mail_scope_transition BEFORE UPDATE OR DELETE ON host_mail_scopes
  FOR EACH ROW EXECUTE FUNCTION guard_host_mail_scope();

-- An approval is one activation of one authored revision. Revoking it or
-- activating again cannot upgrade any snapshots already enrolled.
CREATE TABLE host_mail_provenance (
  organization_id uuid,
  workflow_id uuid,
  revision integer,
  author_user_id uuid NOT NULL REFERENCES auth."user"(id) ON DELETE CASCADE,
  activator_user_id uuid REFERENCES auth."user"(id) ON DELETE CASCADE,
  activation_id uuid UNIQUE,
  instance_generation integer,
  organization_generation integer,
  activated_at timestamptz,
  PRIMARY KEY (organization_id, workflow_id, revision),
  FOREIGN KEY (organization_id, workflow_id, revision)
    REFERENCES workflow_revisions(organization_id, workflow_id, revision) ON DELETE CASCADE,
  CONSTRAINT host_mail_activation CHECK (
    num_nonnulls(activator_user_id, activation_id, instance_generation, organization_generation, activated_at) IN (0,5)
    AND instance_generation > 0 AND organization_generation > 0 AND isfinite(activated_at))
);
CREATE INDEX host_mail_authors ON host_mail_provenance(author_user_id);
CREATE INDEX host_mail_activators ON host_mail_provenance(activator_user_id) WHERE activator_user_id IS NOT NULL;

CREATE FUNCTION guard_host_mail_author() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF ROW(OLD.organization_id, OLD.workflow_id, OLD.revision, OLD.author_user_id)
     IS DISTINCT FROM ROW(NEW.organization_id, NEW.workflow_id, NEW.revision, NEW.author_user_id)
     OR (OLD.activation_id IS NOT NULL AND OLD.activation_id = NEW.activation_id AND NEW IS DISTINCT FROM OLD)
  THEN RAISE EXCEPTION 'Invalid authorship or activation change' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER host_mail_author BEFORE UPDATE ON host_mail_provenance
  FOR EACH ROW EXECUTE FUNCTION guard_host_mail_author();

CREATE TABLE host_mail_captures (
  enrollment_id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  booking_id uuid NOT NULL,
  workflow_id uuid NOT NULL,
  revision integer NOT NULL,
  activation_id uuid NOT NULL,
  instance_generation integer NOT NULL,
  organization_generation integer NOT NULL,
  CONSTRAINT host_mail_enrollment FOREIGN KEY (organization_id, enrollment_id, booking_id)
    REFERENCES workflow_enrollments(organization_id, id, booking_id) ON DELETE CASCADE,
  CONSTRAINT host_mail_revision FOREIGN KEY (organization_id, workflow_id, revision)
    REFERENCES host_mail_provenance(organization_id, workflow_id, revision) ON DELETE CASCADE
);
CREATE INDEX host_mail_captured_revision ON host_mail_captures(organization_id, workflow_id, revision);

CREATE FUNCTION guard_host_mail_capture() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP = 'UPDATE' OR NOT EXISTS (
    SELECT FROM public.workflow_enrollments e JOIN public.host_mail_provenance p
      USING (organization_id, workflow_id, revision)
    WHERE e.id = NEW.enrollment_id AND e.workflow_id = NEW.workflow_id AND e.revision = NEW.revision
      AND p.activation_id = NEW.activation_id AND p.instance_generation = NEW.instance_generation
      AND p.organization_generation = NEW.organization_generation FOR SHARE OF p
  ) THEN RAISE EXCEPTION 'Invalid custom workflow capture' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER host_mail_capture AFTER INSERT OR UPDATE ON host_mail_captures
  FOR EACH ROW EXECUTE FUNCTION guard_host_mail_capture();

-- Blocks have no booking, token or workflow lifetime. The same mailbox may
-- independently block any number of organizations.
CREATE TABLE host_mail_blocks (
  organization_id uuid REFERENCES auth.organization(id) ON DELETE CASCADE,
  mailbox_hash bytea CHECK (octet_length(mailbox_hash) = 32),
  blocked_at timestamptz NOT NULL DEFAULT clock_timestamp() CHECK (isfinite(blocked_at)),
  PRIMARY KEY (organization_id, mailbox_hash)
);

CREATE TABLE host_mail_chain_counts (
  root_booking_id uuid PRIMARY KEY,
  organization_id uuid NOT NULL,
  mailbox_hash bytea NOT NULL CHECK (octet_length(mailbox_hash) = 32),
  deliveries smallint NOT NULL DEFAULT 1 CHECK (deliveries BETWEEN 1 AND 2),
  FOREIGN KEY (root_booking_id, organization_id) REFERENCES bookings(id, organization_id) ON DELETE CASCADE
);
CREATE INDEX host_mail_chains_by_org ON host_mail_chain_counts(organization_id, root_booking_id);

CREATE FUNCTION guard_host_mail_chain() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF ROW(NEW.organization_id, NEW.root_booking_id, NEW.mailbox_hash)
     IS DISTINCT FROM ROW(OLD.organization_id, OLD.root_booking_id, OLD.mailbox_hash)
     OR NEW.deliveries < OLD.deliveries
  THEN RAISE EXCEPTION 'Invalid chain change' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER host_mail_chain BEFORE UPDATE ON host_mail_chain_counts
  FOR EACH ROW EXECUTE FUNCTION guard_host_mail_chain();

-- Keep account and mailbox limits after erasure. Only purpose-specific keyed
-- digests survive alongside an opaque scope, never an auth identifier. Verify
-- the live claim at admission, then allow the source booking/run to disappear.
CREATE TABLE host_mail_charges (
  claim_id uuid PRIMARY KEY,
  organization_id uuid,
  scope_id uuid NOT NULL,
  mailbox_hash bytea NOT NULL CHECK (octet_length(mailbox_hash) = 32),
  author_hash bytea NOT NULL CHECK (octet_length(author_hash) = 32),
  activator_hash bytea NOT NULL CHECK (octet_length(activator_hash) = 32),
  charged_at timestamptz NOT NULL DEFAULT clock_timestamp() CHECK (isfinite(charged_at)),
  FOREIGN KEY (organization_id, scope_id) REFERENCES host_mail_scopes(organization_id, id)
    ON DELETE SET NULL (organization_id),
  UNIQUE (scope_id, claim_id)
);
CREATE INDEX host_mail_charge_expiry ON host_mail_charges(charged_at);
CREATE INDEX host_mail_org_window ON host_mail_charges(organization_id, charged_at);
CREATE INDEX host_mail_mailbox_window ON host_mail_charges(mailbox_hash, charged_at);
CREATE INDEX host_mail_author_window ON host_mail_charges(author_hash, charged_at);
CREATE INDEX host_mail_activator_window ON host_mail_charges(activator_hash, charged_at);

CREATE FUNCTION guard_host_mail_charge() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NOT EXISTS (SELECT FROM public.workflow_recipient_claims
      WHERE id=NEW.claim_id AND organization_id=NEW.organization_id FOR KEY SHARE)
    THEN RAISE EXCEPTION 'Unknown recipient claim' USING ERRCODE='23514'; END IF;
  ELSIF ROW(OLD.claim_id, OLD.scope_id, OLD.mailbox_hash, OLD.author_hash, OLD.activator_hash)
      IS DISTINCT FROM ROW(NEW.claim_id, NEW.scope_id, NEW.mailbox_hash, NEW.author_hash, NEW.activator_hash)
      OR OLD.charged_at > NEW.charged_at
      OR (OLD.organization_id IS DISTINCT FROM NEW.organization_id AND
        (NEW.organization_id IS NOT NULL OR (EXISTS (SELECT FROM public.host_mail_scopes WHERE id=OLD.scope_id)
          AND NOT public.erasing_subject('organization', OLD.organization_id))))
  THEN RAISE EXCEPTION 'Invalid charge change' USING ERRCODE='23514'; END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER host_mail_charge BEFORE INSERT OR UPDATE ON host_mail_charges
  FOR EACH ROW EXECUTE FUNCTION guard_host_mail_charge();

-- Each control inherits the exact mailbox from its immutable charge. Tokens
-- expire 720 hours after issue. The two purposes consume independently.
CREATE TABLE host_mail_tokens (
  token_hash bytea PRIMARY KEY CHECK (octet_length(token_hash) = 32),
  scope_id uuid NOT NULL REFERENCES host_mail_scopes(id) ON DELETE CASCADE,
  claim_id uuid NOT NULL,
  purpose text NOT NULL CHECK (purpose IN ('unsubscribe', 'report')),
  issued_at timestamptz NOT NULL DEFAULT clock_timestamp() CHECK (isfinite(issued_at)),
  used_at timestamptz CHECK (used_at >= issued_at AND used_at < issued_at + interval '720 hours'),
  UNIQUE (scope_id, claim_id, purpose),
  FOREIGN KEY (scope_id, claim_id) REFERENCES host_mail_charges(scope_id, claim_id)
);
CREATE INDEX host_mail_token_expiry ON host_mail_tokens(issued_at);

CREATE TABLE host_mail_reports (
  scope_id uuid,
  claim_id uuid,
  reported_at timestamptz NOT NULL DEFAULT clock_timestamp() CHECK (isfinite(reported_at)),
  PRIMARY KEY (scope_id, claim_id),
  FOREIGN KEY (scope_id, claim_id) REFERENCES host_mail_charges(scope_id, claim_id)
);
CREATE INDEX host_mail_report_window ON host_mail_reports(scope_id, reported_at);
CREATE INDEX host_mail_report_expiry ON host_mail_reports(reported_at);

-- Correlation is keyed over the dedicated agent, attempt identifier and
-- feedback recipient. A callback can arrive before the attempt is settled.
CREATE TABLE host_mail_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  scope_id uuid NOT NULL,
  claim_id uuid NOT NULL,
  correlation_hash bytea UNIQUE CHECK (octet_length(correlation_hash) = 32),
  outcome text NOT NULL DEFAULT 'dispatching' CHECK (outcome IN
    ('dispatching', 'accepted', 'known_not_sent', 'rejected', 'delivery_unknown', 'skipped')),
  attempted_at timestamptz NOT NULL DEFAULT clock_timestamp() CHECK (isfinite(attempted_at)),
  FOREIGN KEY (scope_id, claim_id) REFERENCES host_mail_charges(scope_id, claim_id),
  UNIQUE (scope_id, id, correlation_hash)
);
CREATE INDEX host_mail_attempt_claim ON host_mail_attempts(scope_id, claim_id);
CREATE INDEX host_mail_attempt_cohort ON host_mail_attempts(scope_id, attempted_at);
CREATE INDEX host_mail_attempt_expiry ON host_mail_attempts(attempted_at);

CREATE TABLE host_mail_feedback (
  provider_event_id text PRIMARY KEY REFERENCES mail_feedback_events(provider_event_id) ON DELETE CASCADE,
  scope_id uuid,
  attempt_id uuid,
  correlation_hash bytea CHECK (octet_length(correlation_hash) = 32),
  received_at timestamptz NOT NULL DEFAULT clock_timestamp() CHECK (isfinite(received_at)),
  CONSTRAINT host_mail_feedback_match CHECK ((scope_id IS NULL AND attempt_id IS NULL)
    OR (scope_id IS NOT NULL AND attempt_id IS NOT NULL AND correlation_hash IS NOT NULL)),
  FOREIGN KEY (scope_id, attempt_id, correlation_hash)
    REFERENCES host_mail_attempts(scope_id, id, correlation_hash)
);
CREATE INDEX host_mail_feedback_pending ON host_mail_feedback(received_at) WHERE attempt_id IS NULL;
CREATE INDEX host_mail_feedback_attempt ON host_mail_feedback(scope_id, attempt_id);
CREATE INDEX host_mail_feedback_expiry ON host_mail_feedback(received_at);

-- Never join this journal into the tenant audit feed. No free-form details,
-- mailbox or account column. Opaque scope IDs outlive their auth mappings.
CREATE TABLE host_mail_journal (
  id uuid PRIMARY KEY DEFAULT uuidv7(),
  scope_id uuid NOT NULL,
  event text NOT NULL CHECK (event IN
    ('grant_loss','suspend','resume','pilot','unsubscribe','denial','fallback','attempt','outcome','report','threshold')),
  actor text NOT NULL DEFAULT 'system' CHECK (actor IN ('system','operator','recipient','worker','provider')),
  generation integer CHECK (generation > 0),
  reason text CHECK (reason ~ '^[a-z][a-z0-9_]{0,63}$'),
  evidence_id uuid,
  affected integer CHECK (affected >= 0),
  was_suspended boolean,
  suspended boolean,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp() CHECK (isfinite(occurred_at))
);
REVOKE ALL ON host_mail_journal FROM PUBLIC;
CREATE INDEX host_mail_journal_history ON host_mail_journal(scope_id, occurred_at);
CREATE INDEX host_mail_journal_expiry ON host_mail_journal(occurred_at);

CREATE FUNCTION guard_host_mail_journal() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP = 'UPDATE' OR OLD.occurred_at >= statement_timestamp() -
    (CASE WHEN OLD.event IN ('grant_loss','suspend','resume','pilot','threshold')
      THEN interval '4320 hours' ELSE interval '888 hours' END)
  THEN RAISE EXCEPTION 'Safety journal is append-only' USING ERRCODE='23514'; END IF;
  RETURN OLD;
END
$$;
CREATE TRIGGER host_mail_journal_retained BEFORE UPDATE OR DELETE ON host_mail_journal
  FOR EACH ROW EXECUTE FUNCTION guard_host_mail_journal();
