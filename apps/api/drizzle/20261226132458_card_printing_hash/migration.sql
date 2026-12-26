CREATE TABLE "card_printing_hash" (
	"scryfall_id" uuid PRIMARY KEY,
	"set_id" uuid NOT NULL,
	"source_hash" text NOT NULL
);
--> statement-breakpoint
ALTER TABLE "card_printing_hash" ADD CONSTRAINT "card_printing_hash_scryfall_id_card_printing_scryfall_id_fkey" FOREIGN KEY ("scryfall_id") REFERENCES "card_printing"("scryfall_id") ON DELETE CASCADE;