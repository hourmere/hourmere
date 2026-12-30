SET LOCAL lock_timeout = '5s';

-- Keep the same storage envelope as the operator's embed.origins restriction.
-- The application parses canonical URLs and checks the current instance ceiling.
CREATE FUNCTION valid_organization_embed_origins(origins text[])
RETURNS boolean LANGUAGE sql IMMUTABLE STRICT SET search_path = pg_catalog AS $$
  SELECT cardinality(origins) <= 32
    AND (cardinality(origins) = 0 OR array_ndims(origins) = 1)
    AND cardinality(origins) = (SELECT count(DISTINCT origin) FROM unnest(origins) AS origin)
    AND NOT EXISTS (
      SELECT FROM unnest(origins) AS origin
      WHERE length(origin) > 2048
         OR origin !~ '^https://[^[:space:]/?#@*\\%]+$|^http://(localhost|127\.0\.0\.1|\[::1\])(:[0-9]+)?$'
    )
$$;

-- No backfill. Absent and empty lists both deny embedding on an assigned Cloud plan.
CREATE TABLE organization_embed_origins (
  organization_id uuid PRIMARY KEY REFERENCES auth.organization(id) ON DELETE CASCADE,
  origins text[] NOT NULL CHECK (valid_organization_embed_origins(origins))
);
