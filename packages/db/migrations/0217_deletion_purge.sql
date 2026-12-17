SET LOCAL lock_timeout = '5s';

-- The lease, cursor and the data they protect advance in the same transaction.
ALTER TABLE deletion_requests
  ADD COLUMN purge_phase text,
  ADD COLUMN purge_cursor text,
  ADD COLUMN purge_lease uuid,
  ADD COLUMN lease_until timestamptz,
  ADD COLUMN progressed_at timestamptz,
  ADD COLUMN retry_at timestamptz,
  ADD COLUMN unresolved_copies integer NOT NULL DEFAULT 0,
  ADD COLUMN failed_notices integer NOT NULL DEFAULT 0,
  ADD CONSTRAINT deletion_checkpoint CHECK (
    (purge_lease IS NULL) = (lease_until IS NULL)
    AND (lease_until IS NULL OR isfinite(lease_until))
    AND (purge_cursor IS NULL OR purge_phase IS NOT NULL)
    AND (state='purging' OR (purge_phase IS NULL AND purge_lease IS NULL))
    AND (state <> 'purged' OR (subject_id='' AND requested_by='' AND retry_at IS NULL))
    AND unresolved_copies >= 0 AND failed_notices >= 0
  );
CREATE INDEX deletion_scan ON deletion_requests(cancel_before,generation)
  WHERE state IN ('pending','purging');

-- No actor identifier, subject, arbitrary details, request headers or typed target.
CREATE TABLE deletion_events (
  receipt uuid NOT NULL,
  scope text NOT NULL CHECK (scope IN ('account','organization','unknown')),
  action text NOT NULL CHECK (action IN ('request','cancel','claim','failure','complete',
    'inspect','dry-run','retry','resume','initiate','replay')),
  actor text NOT NULL CHECK (actor IN ('operator','worker','holder')),
  outcome text NOT NULL CHECK (outcome IN ('ok','denied','failed','residue','stalled','overdue','settlement')),
  affected integer NOT NULL DEFAULT 0 CHECK (affected >= 0),
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX deletion_history ON deletion_events(receipt,occurred_at);

INSERT INTO deletion_events(receipt,scope,action,actor,outcome,occurred_at)
  SELECT receipt,scope,'request','holder','ok',requested_at FROM deletion_requests;
INSERT INTO deletion_events(receipt,scope,action,actor,outcome,occurred_at)
  SELECT r.receipt,r.scope,'cancel','holder','ok',w.completed_at FROM deletion_requests r
  JOIN deletion_work w USING (generation)
  WHERE r.state='cancelled' AND w.kind='purge' AND w.completed_at IS NOT NULL;

CREATE FUNCTION record_deletion_event() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.state = NEW.state THEN RETURN NEW; END IF;
  INSERT INTO public.deletion_events(receipt,scope,action,actor,outcome,occurred_at)
  VALUES (NEW.receipt, NEW.scope,
    CASE NEW.state WHEN 'pending' THEN 'request' WHEN 'cancelled' THEN 'cancel'
      WHEN 'purging' THEN 'claim' ELSE 'complete' END,
    CASE WHEN NEW.state IN ('purging','purged') THEN 'worker'
      WHEN current_setting('hourmere.deletion_actor',true) = 'operator' THEN 'operator'
      ELSE 'holder' END, 'ok',
    CASE WHEN NEW.state='pending' THEN NEW.requested_at ELSE clock_timestamp() END);
  RETURN NEW;
END $$;
CREATE TRIGGER deletion_event AFTER INSERT OR UPDATE OF state ON deletion_requests
  FOR EACH ROW EXECUTE FUNCTION record_deletion_event();
-- An erased address must not be exposed through the operator suppression list.
-- Only the feedback worker and the suppression check use this pseudonymous key.
CREATE TABLE erased_mail_suppressions (
  recipient_hash bytea PRIMARY KEY CHECK (octet_length(recipient_hash) = 32),
  reason text NOT NULL CHECK (reason IN ('mail_hard_bounce','mail_soft_bounce','mail_complaint'))
);

-- Keep the actual refund queue and its original deduplication identity. The
-- account/mode, provider operation and refund state must never authorize a new
-- booking once detached. Accounting is opt-in, with an explicit legal sunset.
ALTER TABLE payment_checkout_attempts
  ALTER COLUMN booking_id DROP NOT NULL,
  ADD COLUMN retention_basis text,
  ADD COLUMN retention_expires_at timestamptz,
  ADD COLUMN detached_payment_reference text,
  ADD CONSTRAINT checkout_retention CHECK (
    (booking_id IS NOT NULL AND detached_payment_reference IS NULL AND
      ((retention_basis IS NULL AND retention_expires_at IS NULL) OR
       (retention_basis IS NOT NULL AND retention_basis = 'accounting' AND
        retention_expires_at IS NOT NULL AND isfinite(retention_expires_at))))
    OR (booking_id IS NULL AND current_booking_id IS NULL AND
        retention_basis IS NOT NULL AND retention_basis IN ('settlement','accounting') AND
        retention_expires_at IS NOT NULL AND isfinite(retention_expires_at))
  );
CREATE INDEX checkout_retention_expiry ON payment_checkout_attempts (retention_expires_at, id)
  WHERE booking_id IS NULL;

-- An unbound paid hold may have no Checkout attempt. Never manufacture a
-- provider binding or refund authorization from that observation.
CREATE TABLE payment_settlement_exceptions (
  payment_reference text PRIMARY KEY,
  retention_basis text NOT NULL DEFAULT 'settlement' CHECK (retention_basis = 'settlement'),
  retention_expires_at timestamptz NOT NULL CHECK (isfinite(retention_expires_at))
);

-- Some journal actions require structured details. Preserve the historical
-- verb separately so erasure never weakens the ordinary insert allow-list.
ALTER TABLE audit_events ADD COLUMN erased_action text;

-- Keep the match in one place for batch selection, the guard and the final
-- scan. Match membership, invitation and key identities before their rows go.
CREATE FUNCTION audit_erasure_keys(account uuid, org uuid)
RETURNS text[] LANGUAGE sql STABLE SET search_path=public,pg_temp AS $$
  SELECT ARRAY(
    SELECT identifier FROM (
      SELECT account::text AS identifier UNION ALL SELECT org::text
      UNION ALL SELECT id::text FROM auth.member WHERE "userId" = account
      UNION ALL SELECT id::text FROM auth.apikey WHERE lower("referenceId") = account::text
      UNION ALL SELECT id::text FROM auth.account a WHERE "userId" = account
      UNION ALL SELECT id::text FROM auth.invitation WHERE "inviterId" = account
      UNION ALL SELECT "clientId" FROM auth."oauthClient" WHERE "userId" = account
      UNION ALL SELECT w.target_id FROM deletion_work w JOIN deletion_requests r USING (generation)
        WHERE w.kind='audit_identifier' AND (
          (r.scope='account' AND r.subject_id=account::text) OR
          (r.scope='organization' AND r.subject_id=org::text))
    ) identifiers WHERE identifier IS NOT NULL
  )
$$;

CREATE FUNCTION audit_erasure_key_match(e audit_events, org uuid, keys text[])
RETURNS boolean LANGUAGE sql IMMUTABLE AS $$
  SELECT e.organization_id = org OR
    ARRAY[e.actor_id,e.credential_id,e.oauth_client_id,e.oauth_grant_id,e.target_id,e.request_id] && keys
    OR (e.details <> '{}' AND EXISTS (SELECT FROM jsonb_each_text(e.details) WHERE value=ANY(keys)))
$$;

CREATE FUNCTION audit_erasure_match(e audit_events, account uuid, org uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path=public,pg_temp AS $$
  SELECT audit_erasure_key_match(e,org,audit_erasure_keys(account,org))
$$;

-- Only a purging subject can redact its own history. Ordinary writes cannot
-- forge an erased verb, restore identifiers, alter the time, or move a fact
-- between teams. A surviving team's own retention policy still applies.
CREATE FUNCTION guard_audit_erasure() RETURNS trigger
LANGUAGE plpgsql SET search_path=public,pg_temp AS $$
DECLARE
  account uuid;
  org uuid;
BEGIN
  IF NEW.erased_action IS NULL AND (TG_OP = 'INSERT' OR OLD.erased_action IS NULL) THEN RETURN NEW; END IF;
  SELECT max(b.subject_id) FILTER (WHERE b.scope='account')::uuid,
         max(b.subject_id) FILTER (WHERE b.scope='organization')::uuid INTO account, org
    FROM deletion_barriers b JOIN deletion_requests r USING (generation)
    WHERE r.generation = nullif(current_setting('hourmere.deletion_generation',true),'')::uuid
      AND r.state='purging';
  IF TG_OP='INSERT' OR audit_erasure_match(OLD, account, org) IS NOT TRUE
    OR NEW.erased_action IS DISTINCT FROM coalesce(OLD.erased_action,OLD.action)
    OR NEW.id <> OLD.id OR NEW.occurred_at <> OLD.occurred_at
    OR NEW.organization_id IS DISTINCT FROM nullif(OLD.organization_id,org)
    OR NEW.actor_type <> 'anonymous' OR NEW.actor_id IS NOT NULL OR NEW.credential_type <> 'none'
    OR num_nonnulls(NEW.credential_id, NEW.credential_scope, NEW.oauth_client_id, NEW.oauth_grant_id) <> 0
    OR NEW.request_id IS NOT NULL OR NEW.details <> '{}' OR NEW.target_type <> 'erased'
    OR NEW.target_id <> 'erased'
    OR NEW.action <> (CASE WHEN OLD.details='{}' THEN OLD.action ELSE 'deletion.erased' END)
  THEN
    RAISE EXCEPTION 'Invalid journal erasure' USING ERRCODE='23514', CONSTRAINT='audit_erasure';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER audit_erasure BEFORE INSERT OR UPDATE ON audit_events
  FOR EACH ROW EXECUTE FUNCTION guard_audit_erasure();
-- A common, impossible account ID is a missing host, not a pseudonymous
-- account. Keep the array entry (even in collective meetings), so erasure
-- cannot accidentally make the remaining hosts sufficient to reschedule.
ALTER TABLE auth."user" ADD CONSTRAINT user_reserved_deleted_host
  CHECK (id <> '00000000-0000-0000-0000-000000000000');

-- The caller holds the request lock and checked its lease. A session setting
-- alone cannot admit any modification, nor can an earlier request generation.
CREATE FUNCTION erasing_subject(kind text, target uuid) RETURNS boolean
LANGUAGE sql STABLE STRICT SET search_path = pg_catalog, pg_temp AS $$
  SELECT EXISTS (SELECT FROM public.deletion_barriers b
    JOIN public.deletion_requests r USING (generation)
    WHERE b.scope=kind AND b.subject_id=target::text AND r.state='purging'
      AND r.generation::text=current_setting('hourmere.deletion_generation',true)
      AND r.cancel_before<=statement_timestamp());
$$;

CREATE OR REPLACE FUNCTION immutable_required_booking_hosts() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.hosts_use_default_schedule IS DISTINCT FROM OLD.hosts_use_default_schedule OR
    (NEW.required_host_user_ids IS DISTINCT FROM OLD.required_host_user_ids AND
     NEW.required_host_user_ids IS DISTINCT FROM ARRAY(
       SELECT CASE WHEN erasing_subject('account',host)
         THEN '00000000-0000-0000-0000-000000000000'::uuid ELSE host END
       FROM unnest(OLD.required_host_user_ids) WITH ORDINALITY AS hosts(host,n) ORDER BY n
     )) THEN
    RAISE EXCEPTION 'required booking hosts are immutable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

-- Redact attribution without granting an exception for any other column or
-- changing who holds an authorization. Useful for immutable team history.
CREATE FUNCTION erasing_attribution(previous jsonb, proposed jsonb, fields text[])
RETURNS boolean LANGUAGE plpgsql STABLE SET search_path = pg_catalog, pg_temp AS $$
DECLARE field text; redacted jsonb := previous;
BEGIN
  FOREACH field IN ARRAY fields LOOP
    IF public.erasing_subject('account', (previous->>field)::uuid) THEN
      redacted := jsonb_set(redacted, ARRAY[field], '"00000000-0000-0000-0000-000000000000"');
    END IF;
  END LOOP;
  RETURN redacted <> previous AND proposed = redacted;
END $$;

-- Extend the named immutable-history guards without making a second copy
-- of their ordinary transition logic. No trigger is disabled, even briefly.
-- Only the listed operations on the current generation bypass the old guard.
DO $migration$
DECLARE
  guard record;
  original text;
  amended text;
BEGIN
  FOR guard IN SELECT * FROM (VALUES
    ('guard_routing_form', ARRAY['created_by_user_id']),
    ('guard_routing_form_version', ARRAY['published_by_user_id']),
    ('guard_sso_recovery_record', ARRAY['nominated_by_user_id']),
    ('guard_departure_handoff_offer', ARRAY['departing_user_id','proposer_user_id']),
    ('guard_departure_booking_handoff', ARRAY['applying_user_id'])
  ) AS guards(name,fields) LOOP
    original := pg_get_functiondef(format('public.%I()',guard.name)::regprocedure);
    amended := regexp_replace(original, E'\nBEGIN\n', E'\nBEGIN\n' || format(
      '  IF TG_OP = ''UPDATE'' AND public.erasing_attribution(to_jsonb(OLD),to_jsonb(NEW),%L::text[]) THEN RETURN NEW; END IF;',
      guard.fields) || E'\n');
    IF amended=original THEN RAISE EXCEPTION 'Unexpected erasure guard %',guard.name; END IF;
    EXECUTE amended;
  END LOOP;

  FOR guard IN SELECT * FROM (VALUES
    ('guard_group_slot', $body$
      IF TG_OP = 'DELETE' AND public.erasing_subject('organization', OLD.organization_id)
        THEN RETURN OLD; END IF;
      IF TG_OP = 'UPDATE' AND public.erasing_subject('account', OLD.host_user_id)
        AND NEW IS NOT DISTINCT FROM jsonb_populate_record(OLD, '{
          "host_user_id":"00000000-0000-0000-0000-000000000000",
          "host_schedule_id":null,"host_schedule_uses_default":true,"host_time_zone":"UTC",
          "organizer_user_id":null,"conference_organizer_user_id":null,
          "destination_calendar_id":null,"zoom_connection_id":null,
          "ical_organizer_name":"Deleted host","ical_organizer_email":"deleted@host.invalid"
        }'::jsonb) THEN RETURN NEW; END IF;
    $body$),
    ('guard_group_seat', $body$
      IF TG_OP = 'DELETE' AND public.erasing_subject('organization', OLD.organization_id)
        THEN RETURN OLD; END IF;
    $body$),
    ('scim_guard_team_mapping', $body$
      IF TG_OP = 'DELETE' AND OLD.retired_at IS NOT NULL AND
        (public.erasing_subject('organization',OLD.parent_organization_id) OR
         public.erasing_subject('organization',OLD.child_organization_id))
        THEN RETURN OLD; END IF;
    $body$),
    ('scim_guard_group', $body$
      IF TG_OP = 'DELETE' AND EXISTS (SELECT FROM public.scim_team_mappings m
        WHERE m.id=OLD.mapping_id AND m.retired_at IS NOT NULL AND
          (public.erasing_subject('organization',m.parent_organization_id) OR
           public.erasing_subject('organization',m.child_organization_id)))
        THEN RETURN OLD; END IF;
    $body$),
    ('guard_organization_ownership_transfer', $body$
      IF TG_OP = 'DELETE' AND
        (public.erasing_subject('account',OLD.initiator_user_id) OR
         public.erasing_subject('account',OLD.target_user_id))
        THEN RETURN OLD; END IF;
    $body$),
    ('guard_workflow_creation_key', $body$
      IF TG_OP = 'DELETE' AND public.erasing_subject('account',OLD.actor_user_id)
        THEN RETURN OLD; END IF;
    $body$),
    ('guard_workflow_recipient_claim', $body$
      IF TG_OP = 'DELETE' AND OLD.recipient LIKE 'host:%'
        AND public.erasing_subject('account',substring(OLD.recipient from 6)::uuid)
        THEN RETURN OLD; END IF;
    $body$)
  ) AS guards(name,body) LOOP
    original := pg_get_functiondef(format('public.%I()',guard.name)::regprocedure);
    amended := regexp_replace(original, E'\nBEGIN\n', E'\nBEGIN\n' || guard.body || E'\n');
    IF amended=original THEN RAISE EXCEPTION 'Unexpected erasure guard %',guard.name; END IF;
    EXECUTE amended;
  END LOOP;
END $migration$;
