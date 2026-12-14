CREATE FUNCTION "squashed_tag_name"(name text) RETURNS text
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT regexp_replace(lower(normalize(name COLLATE pg_c_utf8, NFD)), '[^[:alnum:]]', '', 'g')
$$;--> statement-breakpoint
CREATE FUNCTION "squashed_tag_names"(slug text, label text, aliases text[]) RETURNS text[]
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT ARRAY(
    SELECT DISTINCT public.squashed_tag_name(name)
    FROM unnest(ARRAY[slug, label] || aliases) AS name
  )
$$;--> statement-breakpoint
ALTER TABLE "tag" ADD COLUMN "squashed_names" text[] GENERATED ALWAYS AS (squashed_tag_names(slug, label, aliases)) STORED;--> statement-breakpoint
ALTER TABLE "tag" ALTER COLUMN "squashed_names" SET NOT NULL;--> statement-breakpoint
CREATE INDEX "tag_squashed_names_idx" ON "tag" USING gin ("squashed_names") WITH (fastupdate=off);--> statement-breakpoint
ANALYZE "tag";