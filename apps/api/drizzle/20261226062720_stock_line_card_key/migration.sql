ALTER TABLE "stock_line" ADD COLUMN "card_key" uuid;--> statement-breakpoint
CREATE FUNCTION stock_line_set_card_key() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  SELECT COALESCE(oracle_id, scryfall_id)
    INTO NEW.card_key
    FROM card_printing
   WHERE scryfall_id = NEW.scryfall_id;
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER stock_line_set_card_key_insert
BEFORE INSERT ON "stock_line"
FOR EACH ROW
WHEN (NEW.card_key IS NULL)
EXECUTE FUNCTION stock_line_set_card_key();--> statement-breakpoint
CREATE TRIGGER stock_line_set_card_key_update
BEFORE UPDATE OF scryfall_id, card_key ON "stock_line"
FOR EACH ROW
WHEN (NEW.card_key IS NULL OR NEW.scryfall_id IS DISTINCT FROM OLD.scryfall_id)
EXECUTE FUNCTION stock_line_set_card_key();--> statement-breakpoint
CREATE FUNCTION card_printing_sync_stock_card_key() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  UPDATE stock_line
     SET card_key = COALESCE(NEW.oracle_id, NEW.scryfall_id)
   WHERE scryfall_id = NEW.scryfall_id
     AND card_key IS DISTINCT FROM COALESCE(NEW.oracle_id, NEW.scryfall_id);
  RETURN NEW;
END;
$$;--> statement-breakpoint
CREATE TRIGGER card_printing_sync_stock_card_key
AFTER UPDATE ON "card_printing"
FOR EACH ROW
WHEN (OLD.oracle_id IS DISTINCT FROM NEW.oracle_id)
EXECUTE FUNCTION card_printing_sync_stock_card_key();--> statement-breakpoint
UPDATE "stock_line" AS sl
SET "card_key" = COALESCE(cp."oracle_id", cp."scryfall_id")
FROM "card_printing" AS cp
WHERE cp."scryfall_id" = sl."scryfall_id"
  AND sl."card_key" IS NULL;--> statement-breakpoint
CREATE INDEX "stock_line_shop_card_key_in_stock_idx" ON "stock_line" ("shop_id","card_key","shop_price") WHERE "in_stock" AND "card_key" IS NOT NULL;--> statement-breakpoint
ANALYZE "stock_line";
