ALTER TABLE "card_price" DROP CONSTRAINT "card_price_scryfall_id_card_printing_scryfall_id_fkey";--> statement-breakpoint
ALTER TABLE "card_printing" DROP COLUMN "scryfall_id";--> statement-breakpoint
ALTER TABLE "card_printing" ADD COLUMN "scryfall_id" uuid PRIMARY KEY GENERATED ALWAYS AS ((data->>'id')::uuid) STORED;--> statement-breakpoint
ALTER TABLE "card_printing" DROP COLUMN "oracle_id";--> statement-breakpoint
ALTER TABLE "card_printing" ADD COLUMN "oracle_id" uuid GENERATED ALWAYS AS (COALESCE((data->>'oracle_id')::uuid,
        CASE WHEN jsonb_array_length(data->'card_faces') = 2
              AND data->'card_faces'->0->>'oracle_id' = data->'card_faces'->1->>'oracle_id'
             THEN (data->'card_faces'->0->>'oracle_id')::uuid END)) STORED;--> statement-breakpoint
ALTER TABLE "card_printing" DROP COLUMN "name";--> statement-breakpoint
ALTER TABLE "card_printing" ADD COLUMN "name" text GENERATED ALWAYS AS (data->>'name') STORED;--> statement-breakpoint
ALTER TABLE "card_printing" DROP COLUMN "set_code";--> statement-breakpoint
ALTER TABLE "card_printing" ADD COLUMN "set_code" text GENERATED ALWAYS AS (data->>'set') STORED;--> statement-breakpoint
ALTER TABLE "card_printing" DROP COLUMN "collector_number";--> statement-breakpoint
ALTER TABLE "card_printing" ADD COLUMN "collector_number" text GENERATED ALWAYS AS (data->>'collector_number') STORED;--> statement-breakpoint
ALTER TABLE "card_printing" DROP COLUMN "lang";--> statement-breakpoint
ALTER TABLE "card_printing" ADD COLUMN "lang" text GENERATED ALWAYS AS (data->>'lang') STORED;--> statement-breakpoint
ALTER TABLE "card_printing" DROP COLUMN "released_at";--> statement-breakpoint
ALTER TABLE "card_printing" ADD COLUMN "released_at" date GENERATED ALWAYS AS (make_date(split_part(data->>'released_at', '-', 1)::int,
  split_part(data->>'released_at', '-', 2)::int,
  split_part(data->>'released_at', '-', 3)::int)) STORED;--> statement-breakpoint
ALTER TABLE "card_printing" DROP COLUMN "finishes";--> statement-breakpoint
ALTER TABLE "card_printing" ADD COLUMN "finishes" jsonb GENERATED ALWAYS AS (data->'finishes') STORED;--> statement-breakpoint
ALTER TABLE "card_printing" DROP COLUMN "tcgplayer_id";--> statement-breakpoint
ALTER TABLE "card_printing" ADD COLUMN "tcgplayer_id" integer GENERATED ALWAYS AS ((data->>'tcgplayer_id')::integer) STORED;--> statement-breakpoint
ALTER TABLE "card_printing" DROP COLUMN "tcgplayer_etched_id";--> statement-breakpoint
ALTER TABLE "card_printing" ADD COLUMN "tcgplayer_etched_id" integer GENERATED ALWAYS AS ((data->>'tcgplayer_etched_id')::integer) STORED;--> statement-breakpoint
ALTER TABLE "card_set" DROP COLUMN "scryfall_id";--> statement-breakpoint
ALTER TABLE "card_set" ADD COLUMN "scryfall_id" uuid PRIMARY KEY GENERATED ALWAYS AS ((data->>'id')::uuid) STORED;--> statement-breakpoint
ALTER TABLE "card_set" DROP COLUMN "code";--> statement-breakpoint
ALTER TABLE "card_set" ADD COLUMN "code" text GENERATED ALWAYS AS (data->>'code') STORED;--> statement-breakpoint
ALTER TABLE "card_set" DROP COLUMN "name";--> statement-breakpoint
ALTER TABLE "card_set" ADD COLUMN "name" text GENERATED ALWAYS AS (data->>'name') STORED;--> statement-breakpoint
ALTER TABLE "card_set" DROP COLUMN "set_type";--> statement-breakpoint
ALTER TABLE "card_set" ADD COLUMN "set_type" text GENERATED ALWAYS AS (data->>'set_type') STORED;--> statement-breakpoint
ALTER TABLE "card_set" DROP COLUMN "released_at";--> statement-breakpoint
ALTER TABLE "card_set" ADD COLUMN "released_at" date GENERATED ALWAYS AS (make_date(split_part(data->>'released_at', '-', 1)::int,
  split_part(data->>'released_at', '-', 2)::int,
  split_part(data->>'released_at', '-', 3)::int)) STORED;--> statement-breakpoint
ALTER TABLE "card_set" DROP COLUMN "block_code";--> statement-breakpoint
ALTER TABLE "card_set" ADD COLUMN "block_code" text GENERATED ALWAYS AS (data->>'block_code') STORED;--> statement-breakpoint
ALTER TABLE "card_set" DROP COLUMN "block";--> statement-breakpoint
ALTER TABLE "card_set" ADD COLUMN "block" text GENERATED ALWAYS AS (data->>'block') STORED;--> statement-breakpoint
ALTER TABLE "card_set" DROP COLUMN "parent_set_code";--> statement-breakpoint
ALTER TABLE "card_set" ADD COLUMN "parent_set_code" text GENERATED ALWAYS AS (data->>'parent_set_code') STORED;--> statement-breakpoint
ALTER TABLE "card_set" DROP COLUMN "tcgplayer_id";--> statement-breakpoint
ALTER TABLE "card_set" ADD COLUMN "tcgplayer_id" integer GENERATED ALWAYS AS ((data->>'tcgplayer_id')::integer) STORED;--> statement-breakpoint
ALTER TABLE "card_set" DROP COLUMN "icon_svg_uri";--> statement-breakpoint
ALTER TABLE "card_set" ADD COLUMN "icon_svg_uri" text GENERATED ALWAYS AS (data->>'icon_svg_uri') STORED;--> statement-breakpoint
ALTER TABLE "card_symbol" DROP COLUMN "symbol";--> statement-breakpoint
ALTER TABLE "card_symbol" ADD COLUMN "symbol" text PRIMARY KEY GENERATED ALWAYS AS (data->>'symbol') STORED;--> statement-breakpoint
ALTER TABLE "card_symbol" DROP COLUMN "english";--> statement-breakpoint
ALTER TABLE "card_symbol" ADD COLUMN "english" text GENERATED ALWAYS AS (data->>'english') STORED;--> statement-breakpoint
ALTER TABLE "card_symbol" DROP COLUMN "svg_uri";--> statement-breakpoint
ALTER TABLE "card_symbol" ADD COLUMN "svg_uri" text GENERATED ALWAYS AS (data->>'svg_uri') STORED;--> statement-breakpoint
ALTER TABLE "card_symbol" DROP COLUMN "represents_mana";--> statement-breakpoint
ALTER TABLE "card_symbol" ADD COLUMN "represents_mana" boolean GENERATED ALWAYS AS ((data->>'represents_mana')::boolean) STORED;--> statement-breakpoint
ALTER TABLE "card_set" ADD CONSTRAINT "card_set_code_key" UNIQUE("code");--> statement-breakpoint
CREATE INDEX "card_printing_oracle_id_idx" ON "card_printing" ("oracle_id");--> statement-breakpoint
CREATE INDEX "card_printing_set_number_idx" ON "card_printing" ("set_code","collector_number");--> statement-breakpoint
CREATE INDEX "card_printing_tcgplayer_id_idx" ON "card_printing" ("tcgplayer_id");--> statement-breakpoint
CREATE INDEX "card_printing_tcgplayer_etched_id_idx" ON "card_printing" ("tcgplayer_etched_id");--> statement-breakpoint
ALTER TABLE "card_price" ADD CONSTRAINT "card_price_scryfall_id_card_printing_scryfall_id_fkey" FOREIGN KEY ("scryfall_id") REFERENCES "card_printing"("scryfall_id");