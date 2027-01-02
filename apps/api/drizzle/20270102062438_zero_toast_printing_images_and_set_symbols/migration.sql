-- Dedicated narrow 1:1 side table for compact Scryfall WebP image specs and each printing's
-- own set_name, plus a tiny partial index for masterpiece sets. Keeping image_spec and
-- set_name in card_printing_image avoids rewriting any existing table (0 ms ACCESS EXCLUSIVE
-- lock on card_printing or card_set; +0 B heap bloat; MVCC-safe for in-flight REPEATABLE READ
-- lcb-search snapshot builds). A hardened SECURITY DEFINER trigger keeps writes in sync
-- immediately (even before deploy/live/grants.sql grants direct access on card_printing_image)
-- and db:migrate backfills existing rows online using ACCESS SHARE + ROW SHARE on card_printing.
-- Wait for any running Scryfall import first, then bound every DDL lock with a 5s lock_timeout
-- so a contended migration rolls back promptly instead of queuing behind lcb-search build.
SELECT pg_advisory_xact_lock(hashtextextended('import_run:scryfall', 0));--> statement-breakpoint
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
CREATE FUNCTION "printing_image_spec"(data jsonb) RETURNS text
LANGUAGE plpgsql IMMUTABLE STRICT PARALLEL SAFE SET search_path = pg_catalog, public AS $$
DECLARE
  r record;
  host constant text := 'https://cards.scryfall.io/';
  tail text;
  prefix text;
  c_thumb text;
  c_ts text;
  f0 jsonb;
  f1 jsonb;
  f0_imgs jsonb;
  f1_imgs jsonb;
  f0_thumb text;
  f1_thumb text;
  f0_ts text;
  f1_ts text;
  f0_name text;
  f1_name text;
BEGIN
  -- Extract all needed fields in one jsonb_to_record pass so TOASTed `data` is
  -- detoasted at most once per row instead of once per JSON operator.
  SELECT
    x.id::text AS id,
    x.name AS name,
    NULLIF(x.image_uris, 'null'::jsonb) AS card_imgs,
    NULLIF(x.card_faces, 'null'::jsonb) AS faces
  INTO r
  FROM jsonb_to_record(data) AS x(id uuid, name text, image_uris jsonb, card_faces jsonb);

  IF r.card_imgs IS NOT NULL THEN
    IF jsonb_typeof(r.card_imgs) <> 'object'
       OR jsonb_typeof(r.card_imgs->'thumb') <> 'string'
       OR jsonb_typeof(r.card_imgs->'grid') <> 'string'
       OR jsonb_typeof(r.card_imgs->'display') <> 'string'
       OR r.id IS NULL THEN
      RETURN NULL;
    END IF;
    tail := '/' || substr(r.id, 1, 1) || '/' || substr(r.id, 2, 1) || '/' || r.id || '.webp?';
    prefix := host || 'thumb/front' || tail;
    c_thumb := r.card_imgs->>'thumb';
    IF NOT starts_with(c_thumb, prefix) THEN
      RETURN NULL;
    END IF;
    c_ts := substr(c_thumb, length(prefix) + 1);
    IF c_ts ~ '^[A-Za-z0-9._-]{1,32}$'
       AND r.card_imgs->>'grid' = host || 'grid/front' || tail || c_ts
       AND r.card_imgs->>'display' = host || 'display/front' || tail || c_ts THEN
      RETURN 'c:' || c_ts;
    END IF;
    RETURN NULL;
  END IF;

  IF r.faces IS NULL OR NOT jsonb_path_exists(r.faces, '$[*].image_uris ? (@.type() != "null")') THEN
    RETURN '';
  END IF;

  IF jsonb_typeof(r.faces) <> 'array' OR jsonb_array_length(r.faces) <> 2 OR r.id IS NULL THEN
    RETURN NULL;
  END IF;

  f0 := r.faces->0;
  f1 := r.faces->1;
  f0_imgs := f0->'image_uris';
  f1_imgs := f1->'image_uris';

  IF jsonb_typeof(f0_imgs) <> 'object'
     OR jsonb_typeof(f1_imgs) <> 'object'
     OR jsonb_typeof(f0_imgs->'thumb') <> 'string'
     OR jsonb_typeof(f0_imgs->'grid') <> 'string'
     OR jsonb_typeof(f0_imgs->'display') <> 'string'
     OR jsonb_typeof(f1_imgs->'thumb') <> 'string'
     OR jsonb_typeof(f1_imgs->'grid') <> 'string'
     OR jsonb_typeof(f1_imgs->'display') <> 'string'
     OR jsonb_typeof(f0->'name') <> 'string'
     OR jsonb_typeof(f1->'name') <> 'string' THEN
    RETURN NULL;
  END IF;

  f0_name := f0->>'name';
  f1_name := f1->>'name';
  IF f0_name = '' OR f1_name = ''
     OR r.name IS NULL
     OR split_part(r.name, ' // ', 1) <> f0_name
     OR split_part(r.name, ' // ', 2) <> f1_name
     OR r.name <> f0_name || ' // ' || f1_name THEN
    RETURN NULL;
  END IF;

  tail := '/' || substr(r.id, 1, 1) || '/' || substr(r.id, 2, 1) || '/' || r.id || '.webp?';
  prefix := host || 'thumb/front' || tail;
  f0_thumb := f0_imgs->>'thumb';
  IF NOT starts_with(f0_thumb, prefix) THEN
    RETURN NULL;
  END IF;
  f0_ts := substr(f0_thumb, length(prefix) + 1);

  prefix := host || 'thumb/back' || tail;
  f1_thumb := f1_imgs->>'thumb';
  IF NOT starts_with(f1_thumb, prefix) THEN
    RETURN NULL;
  END IF;
  f1_ts := substr(f1_thumb, length(prefix) + 1);

  IF f0_ts ~ '^[A-Za-z0-9._-]{1,32}$'
     AND f1_ts ~ '^[A-Za-z0-9._-]{1,32}$'
     AND f0_imgs->>'grid' = host || 'grid/front' || tail || f0_ts
     AND f0_imgs->>'display' = host || 'display/front' || tail || f0_ts
     AND f1_imgs->>'grid' = host || 'grid/back' || tail || f1_ts
     AND f1_imgs->>'display' = host || 'display/back' || tail || f1_ts THEN
    IF f0_ts = f1_ts THEN
      RETURN 'd:' || f0_ts;
    END IF;
    RETURN 'd:' || f0_ts || '|' || f1_ts;
  END IF;
  RETURN NULL;
END;
$$;--> statement-breakpoint
CREATE TABLE "card_printing_image" (
	"scryfall_id" uuid PRIMARY KEY,
	"image_spec" text,
	"set_name" text
);
--> statement-breakpoint
CREATE INDEX "card_set_masterpiece_idx" ON "card_set" ("scryfall_id","code") WHERE "set_type" = 'masterpiece';--> statement-breakpoint
ANALYZE "card_set";--> statement-breakpoint
CREATE FUNCTION "sync_card_printing_image"() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, public AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.scryfall_id IS DISTINCT FROM NEW.scryfall_id THEN
    DELETE FROM public.card_printing_image WHERE scryfall_id = OLD.scryfall_id;
  END IF;
  INSERT INTO public.card_printing_image (scryfall_id, image_spec, set_name)
  VALUES (NEW.scryfall_id, public.printing_image_spec(NEW.data), NEW.data->>'set_name')
  ON CONFLICT (scryfall_id) DO UPDATE
    SET image_spec = EXCLUDED.image_spec,
        set_name = EXCLUDED.set_name
    WHERE public.card_printing_image.image_spec IS DISTINCT FROM EXCLUDED.image_spec
       OR public.card_printing_image.set_name IS DISTINCT FROM EXCLUDED.set_name;
  RETURN NEW;
END;
$$;--> statement-breakpoint
REVOKE ALL ON FUNCTION "sync_card_printing_image"() FROM PUBLIC;--> statement-breakpoint
ALTER TABLE "card_printing_image" ADD CONSTRAINT "card_printing_image_scryfall_id_card_printing_scryfall_id_fkey" FOREIGN KEY ("scryfall_id") REFERENCES "card_printing"("scryfall_id") ON DELETE CASCADE;--> statement-breakpoint
CREATE TRIGGER "sync_card_printing_image_insert"
AFTER INSERT ON "card_printing"
FOR EACH ROW
EXECUTE FUNCTION "sync_card_printing_image"();--> statement-breakpoint
CREATE TRIGGER "sync_card_printing_image_update"
AFTER UPDATE OF "data" ON "card_printing"
FOR EACH ROW
WHEN (OLD.data IS DISTINCT FROM NEW.data)
EXECUTE FUNCTION "sync_card_printing_image"();
