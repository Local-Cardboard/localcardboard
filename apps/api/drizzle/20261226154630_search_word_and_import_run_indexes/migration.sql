-- Additive generated columns and selective partial/GIN indexes for slow SQL search
-- words and import_run queries. Acquire the Scryfall import lock first so an in-flight
-- import cannot deadlock with ALTER TABLE card_printing.
SELECT pg_advisory_xact_lock(hashtextextended('import_run:scryfall', 0));--> statement-breakpoint
CREATE FUNCTION "is_french_vanilla"(data jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
  SELECT CASE
    WHEN COALESCE(data->'keywords', '[]'::jsonb) = '[]'::jsonb THEN false
    WHEN NOT (COALESCE(data->>'type_line', (data->'card_faces'->0->>'type_line') || ' // ' || (data->'card_faces'->1->>'type_line')) ~* '\m(Creature)\M') THEN false
    WHEN COALESCE(data->>'type_line', (data->'card_faces'->0->>'type_line') || ' // ' || (data->'card_faces'->1->>'type_line')) ~* '\m(Land)\M' THEN false
    ELSE (
      WITH card AS (
        SELECT
          '|' || regexp_replace(
            regexp_replace(
              lower(regexp_replace(normalize(regexp_replace(data->>'keywords', '[Ææ]', 'ae', 'g'), NFD), '[\u0300-\u036f]', '', 'g')),
              '", "', '|', 'g'
            ),
            '[^a-z0-9|]', '', 'g'
          ) || '|' AS folded_keywords,
          CASE WHEN data ? 'card_faces'
            THEN array_remove(ARRAY[
              data->'card_faces'->0->>'oracle_text',
              data->'card_faces'->1->>'oracle_text',
              data->'card_faces'->2->>'oracle_text',
              data->'card_faces'->3->>'oracle_text',
              data->'card_faces'->4->>'oracle_text'
            ], NULL)
            ELSE ARRAY[data->>'oracle_text']
          END AS faces
      )
      SELECT COALESCE(
        folded_keywords <> '||'
        AND btrim(COALESCE(faces[1], '')) <> ''
        AND NOT EXISTS (
          SELECT FROM unnest(faces) AS face (text),
            regexp_split_to_table(face.text, E'\n') AS line (text),
            LATERAL (
              SELECT regexp_replace(
                lower(regexp_replace(normalize(regexp_replace(
                  substring(line.text from '^([^,;{(—0-9]*[^,;{(—0-9 ])(?:$| (?:\{[^}]*\})+(?:$| \(| —|,(?! ?\{))|—|,| \()'),
                  '[Ææ]', 'ae', 'g'), NFD), '[\u0300-\u036f]', '', 'g')),
                '[^a-z0-9]', '', 'g'
              ) AS kw
            ) AS parsed
          WHERE line.text <> ''
            AND NOT COALESCE(parsed.kw NOT IN ('plot') AND folded_keywords LIKE '%|' || parsed.kw || '|%', false)
        ),
        false
      )
      FROM card
    )
  END
$$;--> statement-breakpoint
ALTER TABLE "card_printing"
  ADD COLUMN "scryfall_preview" boolean GENERATED ALWAYS AS (COALESCE(data->'preview'->>'previewed_at' IS NOT NULL
          AND data->'preview'->>'source' = 'Scryfall'
          AND data->'preview'->>'source_uri' LIKE 'https://scryfall.com/card/%', false)) STORED,
  ADD COLUMN "french_vanilla" boolean GENERATED ALWAYS AS (is_french_vanilla(data)) STORED;--> statement-breakpoint
ALTER TABLE "card_printing"
  ALTER COLUMN "scryfall_preview" SET NOT NULL,
  ALTER COLUMN "french_vanilla" SET NOT NULL;--> statement-breakpoint
CREATE INDEX "card_printing_full_rules_text_idx" ON "card_printing" USING gin ((coalesce(("face_full_oracle_text")[1], '') || ' ' || coalesce(("face_full_oracle_text")[2], '') || ' ' || coalesce(("face_full_oracle_text")[3], '') || ' ' || coalesce(("face_full_oracle_text")[4], '') || ' ' || coalesce(("face_full_oracle_text")[5], '')) gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "card_printing_scryfall_preview_idx" ON "card_printing" ("scryfall_id") WHERE "scryfall_preview";--> statement-breakpoint
CREATE INDEX "card_printing_french_vanilla_idx" ON "card_printing" ("scryfall_id") WHERE "french_vanilla";--> statement-breakpoint
CREATE INDEX "card_printing_story_spotlight_idx" ON "card_printing" ("scryfall_id") WHERE "story_spotlight";--> statement-breakpoint
CREATE INDEX "card_printing_meld_role_idx" ON "card_printing" ("meld_role") WHERE "meld_role" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "card_printing_ff_idx" ON "card_printing" ("scryfall_id") WHERE jsonb_path_exists("promo_types", '$[*] ? (@ like_regex "^ff[ivx]+$")');--> statement-breakpoint
CREATE INDEX "card_printing_nonstandard_back_idx" ON "card_printing" ("scryfall_id") WHERE "card_back_id" IS NOT NULL AND "card_back_id" <> '0aeebaf5-8c7d-4636-9e82-8c27447861f7'::uuid;--> statement-breakpoint
CREATE INDEX "card_printing_future_frame_idx" ON "card_printing" ("scryfall_id") WHERE "frame" = 'future';--> statement-breakpoint
CREATE INDEX "card_printing_nonblack_border_idx" ON "card_printing" ("border_color") WHERE "border_color" <> 'black';--> statement-breakpoint
CREATE INDEX "card_printing_security_stamp_idx" ON "card_printing" ("security_stamp") WHERE "security_stamp" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "card_printing_nonnormal_layout_idx" ON "card_printing" ("layout") WHERE "layout" <> 'normal';--> statement-breakpoint
CREATE INDEX "card_printing_face_layouts_idx" ON "card_printing" USING gin ("face_layouts") WHERE "face_layouts" <> '[]'::jsonb;--> statement-breakpoint
CREATE INDEX "card_printing_restricted_legalities_idx" ON "card_printing" USING gin ("legalities" jsonb_path_ops) WHERE jsonb_path_exists("legalities", '$.* ? (@ == "banned" || @ == "restricted")');--> statement-breakpoint
CREATE INDEX "import_run_source_saved_idx" ON "import_run" ("source","file_updated_at" DESC,"search_revision" DESC NULLS LAST,"id") WHERE "status" = 'succeeded' AND "file_updated_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "import_run_source_failed_idx" ON "import_run" ("source","id" DESC) WHERE "status" = 'failed' AND "file_updated_at" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "import_run_source_started_at_idx" ON "import_run" ("source","started_at" DESC);--> statement-breakpoint
CREATE INDEX "import_run_source_published_at_idx" ON "import_run" ("source","published_at" DESC) WHERE "published_at" IS NOT NULL;--> statement-breakpoint
ANALYZE "card_printing";--> statement-breakpoint
ANALYZE "import_run";