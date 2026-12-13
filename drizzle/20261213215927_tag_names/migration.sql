CREATE FUNCTION tag_search_names(names text[]) RETURNS text[]
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
RETURN ARRAY(
  SELECT regexp_replace(lower(normalize(name COLLATE pg_c_utf8, NFD)), '[^[:alnum:]]', '', 'g')
  FROM unnest(names) AS name
);--> statement-breakpoint
CREATE INDEX "tag_names_idx" ON "tag" USING gin (tag_search_names(ARRAY["slug", "label"] || "aliases") COLLATE pg_c_utf8);