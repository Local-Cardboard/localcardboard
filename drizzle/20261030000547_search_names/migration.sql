ALTER TABLE "card_printing" ADD COLUMN "folded_name" text GENERATED ALWAYS AS (regexp_replace(lower(normalize(data->>'name', NFD)), '[^a-z0-9]', '', 'g')) STORED;--> statement-breakpoint
ALTER TABLE "card_printing" ADD COLUMN "exact_names" text[] GENERATED ALWAYS AS (string_to_array(lower(regexp_replace(normalize(data->>'name', NFD), '[\u0300-\u036f]', '', 'g')), ' // ')
          || lower(regexp_replace(normalize(data->>'name', NFD), '[\u0300-\u036f]', '', 'g'))) STORED;--> statement-breakpoint
ALTER TABLE "card_printing" ADD COLUMN "content_warning" boolean GENERATED ALWAYS AS (COALESCE((data->>'content_warning')::boolean, false)) STORED;--> statement-breakpoint
CREATE INDEX "card_printing_folded_name_idx" ON "card_printing" USING gin ("folded_name" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "card_printing_exact_names_idx" ON "card_printing" USING gin ("exact_names");