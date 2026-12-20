ALTER TABLE "card_printing" ADD COLUMN "layout" text GENERATED ALWAYS AS (data->>'layout') STORED;--> statement-breakpoint
ALTER TABLE "card_printing" ADD COLUMN "meld_role" text GENERATED ALWAYS AS (jsonb_path_query_first(data,
        '$.all_parts[*] ? (@.id == $id && (@.component == "meld_part" || @.component == "meld_result")).component',
        jsonb_object(ARRAY['id', data->>'id'])) #>> '{}') STORED;--> statement-breakpoint
ALTER TABLE "card_printing" ADD COLUMN "game_changer" boolean GENERATED ALWAYS AS (COALESCE((data->>'game_changer')::boolean, false)) STORED;--> statement-breakpoint
ALTER TABLE "card_printing" ADD COLUMN "reserved" boolean GENERATED ALWAYS AS (COALESCE((data->>'reserved')::boolean, false)) STORED;--> statement-breakpoint
ALTER TABLE "card_printing" ADD COLUMN "booster" boolean GENERATED ALWAYS AS (COALESCE((data->>'booster')::boolean, false)) STORED;--> statement-breakpoint
ALTER TABLE "card_printing" ADD COLUMN "promo" boolean GENERATED ALWAYS AS (COALESCE((data->>'promo')::boolean, false)) STORED;--> statement-breakpoint
ALTER TABLE "card_printing" ADD COLUMN "story_spotlight" boolean GENERATED ALWAYS AS (COALESCE((data->>'story_spotlight')::boolean, false)) STORED;--> statement-breakpoint
ALTER TABLE "card_printing" ADD COLUMN "promo_types" jsonb GENERATED ALWAYS AS (COALESCE(data->'promo_types', '[]'::jsonb)) STORED;