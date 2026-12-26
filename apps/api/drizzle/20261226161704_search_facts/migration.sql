-- Side tables of precomputed search facts and the statement triggers that mark them stale.
-- Take the Scryfall import lock first, as the migration before this one does, so a running
-- import cannot deadlock with the locks the foreign key and the triggers need on
-- card_printing, digital_printing and card_set. db:migrate fills the tables afterwards.
SELECT pg_advisory_xact_lock(hashtextextended('import_run:scryfall', 0));--> statement-breakpoint
CREATE TABLE "card_search_facts" (
	"card_key" uuid PRIMARY KEY,
	"prints" integer NOT NULL,
	"paper_prints" integer NOT NULL,
	"sets" integer NOT NULL,
	"paper_sets" integer NOT NULL,
	"illustrations" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "printing_search_facts" (
	"scryfall_id" uuid PRIMARY KEY,
	"new_art" boolean NOT NULL,
	"new_artist" boolean NOT NULL,
	"new_rarity" boolean NOT NULL,
	"new_flavor" boolean NOT NULL,
	"new_frame" boolean NOT NULL,
	"cheapest_usd" boolean NOT NULL
);
--> statement-breakpoint
CREATE TABLE "search_facts_state" (
	"kind" text PRIMARY KEY,
	"fresh" boolean DEFAULT false NOT NULL,
	CONSTRAINT "search_facts_state_kind" CHECK ("kind" IN ('cards', 'prices'))
);
--> statement-breakpoint
CREATE INDEX "card_search_facts_prints_idx" ON "card_search_facts" ("prints","card_key");--> statement-breakpoint
CREATE INDEX "card_search_facts_paper_prints_idx" ON "card_search_facts" ("paper_prints","card_key");--> statement-breakpoint
CREATE INDEX "card_search_facts_sets_idx" ON "card_search_facts" ("sets","card_key");--> statement-breakpoint
CREATE INDEX "card_search_facts_paper_sets_idx" ON "card_search_facts" ("paper_sets","card_key");--> statement-breakpoint
CREATE INDEX "card_search_facts_illustrations_idx" ON "card_search_facts" ("illustrations","card_key");--> statement-breakpoint
CREATE INDEX "printing_search_facts_new_art_idx" ON "printing_search_facts" ("scryfall_id") WHERE "new_art";--> statement-breakpoint
CREATE INDEX "printing_search_facts_not_new_artist_idx" ON "printing_search_facts" ("scryfall_id") WHERE NOT "new_artist";--> statement-breakpoint
CREATE INDEX "printing_search_facts_new_rarity_idx" ON "printing_search_facts" ("scryfall_id") WHERE "new_rarity";--> statement-breakpoint
CREATE INDEX "printing_search_facts_new_flavor_idx" ON "printing_search_facts" ("scryfall_id") WHERE "new_flavor";--> statement-breakpoint
CREATE INDEX "printing_search_facts_new_frame_idx" ON "printing_search_facts" ("scryfall_id") WHERE "new_frame";--> statement-breakpoint
CREATE INDEX "printing_search_facts_cheapest_usd_idx" ON "printing_search_facts" ("scryfall_id") WHERE "cheapest_usd";--> statement-breakpoint
ALTER TABLE "printing_search_facts" ADD CONSTRAINT "printing_search_facts_7fKPASOrs14T_fkey" FOREIGN KEY ("scryfall_id") REFERENCES "card_printing"("scryfall_id") ON DELETE CASCADE;
--> statement-breakpoint
INSERT INTO "search_facts_state" ("kind", "fresh")
VALUES ('cards', false), ('prices', false)
ON CONFLICT ("kind") DO NOTHING;
--> statement-breakpoint
CREATE FUNCTION invalidate_card_search_facts() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  UPDATE public.search_facts_state SET fresh = false
    WHERE kind IN ('cards', 'prices') AND fresh;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE FUNCTION invalidate_price_search_facts() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  UPDATE public.search_facts_state SET fresh = false
    WHERE kind = 'prices' AND fresh;
  RETURN NULL;
END;
$$;
--> statement-breakpoint
CREATE TRIGGER invalidate_search_facts_on_card_printing
AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON card_printing
FOR EACH STATEMENT
EXECUTE FUNCTION invalidate_card_search_facts();
--> statement-breakpoint
CREATE TRIGGER invalidate_search_facts_on_digital_printing
AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON digital_printing
FOR EACH STATEMENT
EXECUTE FUNCTION invalidate_card_search_facts();
--> statement-breakpoint
CREATE TRIGGER invalidate_search_facts_on_card_set
AFTER INSERT OR UPDATE OR DELETE OR TRUNCATE ON card_set
FOR EACH STATEMENT
EXECUTE FUNCTION invalidate_card_search_facts();
--> statement-breakpoint
CREATE TRIGGER invalidate_search_facts_on_card_price
AFTER INSERT OR DELETE OR TRUNCATE ON card_price
FOR EACH STATEMENT
EXECUTE FUNCTION invalidate_price_search_facts();
--> statement-breakpoint
CREATE TRIGGER invalidate_search_facts_on_card_price_update
AFTER UPDATE OF scryfall_id, provider, finish, price ON card_price
FOR EACH STATEMENT
EXECUTE FUNCTION invalidate_price_search_facts();
