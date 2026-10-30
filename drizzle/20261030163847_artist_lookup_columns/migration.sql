ALTER TABLE "card_printing" ADD COLUMN "folded_artist" text GENERATED ALWAYS AS (regexp_replace(lower(regexp_replace(normalize(regexp_replace(COALESCE(data->>'artist', ''), '[Ææ]', 'ae', 'g'), NFD),
    '[\u0300-\u036f]', '', 'g')), '[^a-z0-9]', '', 'g')) STORED;--> statement-breakpoint
ALTER TABLE "card_printing" ADD COLUMN "artist_count" smallint GENERATED ALWAYS AS (COALESCE(jsonb_array_length(data->'artist_ids'), 0)) STORED;--> statement-breakpoint
CREATE INDEX "card_printing_folded_artist_idx" ON "card_printing" USING gin ("folded_artist" gin_trgm_ops);