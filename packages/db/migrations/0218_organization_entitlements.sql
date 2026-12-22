SET LOCAL lock_timeout = '5s';

-- Validate the storage envelope, including fixed v1 maxima. Instance readiness,
-- canonical URL parsing and the operator's current ceiling belong to the resolver.
CREATE FUNCTION valid_entitlement_overrides(tier text, restrictions jsonb)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE SET search_path = pg_catalog AS $$
DECLARE
  k text;
  v jsonb;
  cap integer;
BEGIN
  IF tier IS NULL THEN RETURN restrictions = '{}'::jsonb; END IF;
  IF jsonb_typeof(restrictions) <> 'object' THEN RETURN false; END IF;
  FOR k, v IN SELECT * FROM jsonb_each(restrictions) LOOP
    IF k IN (
      'embed.widget', 'meetings.zoom', 'meetings.googleMeet', 'meetings.microsoftTeams',
      'webhooks', 'slack', 'routing.forms', 'workflows', 'booking.recurring',
      'booking.slotSnippets', 'mail.hostNotes', 'booking.group', 'booking.waitlist',
      'booking.polls', 'booking.oneTimeLinks', 'team.roundRobin', 'team.collective',
      'team.analytics', 'team.publicHome', 'team.transfer', 'team.bulkCancel',
      'team.handoffs', 'identity.scim', 'identity.oidc', 'identity.saml', 'api.mcpOAuth',
      'booking.paid', 'mail.sms', 'team.customRoles', 'branding', 'branding.hideAttribution',
      'domain.custom', 'mail.templates'
    ) THEN
      IF v <> 'false'::jsonb THEN RETURN false; END IF;
    ELSIF k = 'embed.origins' THEN
      IF jsonb_typeof(v) <> 'array' THEN RETURN false; END IF;
      IF jsonb_array_length(v) > 32 OR EXISTS (
        SELECT FROM jsonb_array_elements(v) AS origins(origin)
        WHERE jsonb_typeof(origin) <> 'string' OR length(origin #>> '{}') > 2048
           OR (origin #>> '{}') !~ '^https://[^[:space:]/?#@*\\%]+$|^http://(localhost|127\.0\.0\.1|\[::1\])(:[0-9]+)?$'
      ) OR jsonb_array_length(v) <> (SELECT count(DISTINCT value) FROM jsonb_array_elements(v))
      THEN RETURN false; END IF;
    ELSE
      cap := CASE
        WHEN k = 'embed.maxOrigins' THEN 32
        WHEN k = 'team.members' THEN CASE WHEN tier = 'team' THEN 100 ELSE 1 END
        WHEN k = 'api.requestsPerMinute' THEN CASE WHEN tier = 'free' THEN 60 ELSE 600 END
        WHEN k IN ('team.pendingInvites', 'workflows.retained', 'routing.unarchived',
                   'routing.liveReceiptsPerForm', 'waitlist.livePerEvent') THEN 100
        WHEN k = 'workflows.enabledPerEvent' THEN 5
        WHEN k IN ('workflows.mailPerHour', 'booking.inviteeReschedules') THEN 2147483647
        WHEN k IN ('routing.total', 'routing.versionsPerForm', 'links.active') THEN 1000
        WHEN k = 'links.activePerMember' THEN 200
        WHEN k IN ('webhooks.destinations', 'identity.scimTokens') THEN 10
        WHEN k = 'slack.destinations' THEN 1
      END;
      IF cap IS NULL OR jsonb_typeof(v) <> 'number' THEN RETURN false; END IF;
      IF v::numeric NOT BETWEEN 0 AND cap OR trunc(v::numeric) <> v::numeric THEN RETURN false; END IF;
    END IF;
  END LOOP;
  RETURN true;
END
$$;

-- Absence is unassigned at revision zero. A clear keeps the revision chain.
CREATE TABLE organization_entitlements (
  organization_id uuid PRIMARY KEY REFERENCES auth.organization(id) ON DELETE CASCADE,
  plan text CHECK (plan IN ('free', 'pro', 'team')),
  overrides jsonb NOT NULL DEFAULT '{}'
    CONSTRAINT organization_entitlements_overrides_check CHECK (valid_entitlement_overrides(plan, overrides)),
  revision integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE FUNCTION guard_entitlement_revision() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF NEW.organization_id <> OLD.organization_id OR NEW.revision <> OLD.revision + 1 THEN
      RAISE EXCEPTION 'Invalid organization or revision' USING ERRCODE = '23514';
    END IF;
    NEW.updated_at := clock_timestamp();
  ELSIF NEW.revision <> 1 THEN
    RAISE EXCEPTION 'Invalid initial revision' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER organization_entitlements_revision
BEFORE INSERT OR UPDATE ON organization_entitlements
FOR EACH ROW EXECUTE FUNCTION guard_entitlement_revision();

CREATE FUNCTION valid_entitlement_snapshot(policy jsonb, expected_revision integer)
RETURNS boolean LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog AS $$
  SELECT policy = jsonb_build_object('plan', policy->>'plan', 'overrides', policy->'overrides',
                                     'revision', expected_revision)
    AND (policy->'plan' = 'null'::jsonb OR policy->>'plan' IN ('free', 'pro', 'team'))
    AND (expected_revision > 0 OR policy->'plan' = 'null'::jsonb)
    AND public.valid_entitlement_overrides(policy->>'plan', policy->'overrides')
$$;

CREATE TABLE organization_entitlement_history (
  organization_id uuid REFERENCES auth.organization(id) ON DELETE CASCADE,
  revision integer CHECK (revision > 0),
  before_policy jsonb NOT NULL
    CONSTRAINT organization_entitlement_history_before_check CHECK (valid_entitlement_snapshot(before_policy, revision - 1)),
  after_policy jsonb NOT NULL
    CONSTRAINT organization_entitlement_history_after_check CHECK (valid_entitlement_snapshot(after_policy, revision)),
  actor text NOT NULL CHECK (length(actor) <= 128 AND actor ~ '[^[:space:]]'),
  reason text NOT NULL CHECK (length(reason) <= 512 AND reason ~ '[^[:space:]]'),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY (organization_id, revision)
);

-- A plan change never resets usage. Windows expire at the next UTC minute.
CREATE TABLE organization_api_minute_counters (
  organization_id uuid REFERENCES auth.organization(id) ON DELETE CASCADE,
  minute_start timestamptz DEFAULT date_trunc('minute', statement_timestamp(), 'UTC')
    CHECK (isfinite(minute_start) AND minute_start = date_trunc('minute', minute_start, 'UTC')),
  request_count integer NOT NULL DEFAULT 1 CHECK (request_count > 0),
  expires_at timestamptz GENERATED ALWAYS AS
    (((minute_start AT TIME ZONE 'UTC') + interval '1 minute') AT TIME ZONE 'UTC') STORED,
  PRIMARY KEY (organization_id, minute_start)
);
CREATE INDEX organization_api_minute_counters_expiry ON organization_api_minute_counters (expires_at);
