-- drizzle-kit leaves NOT NULL off the generated columns it added in the previous
-- migration, though its snapshot records the rule. This puts it back
-- (test/schema.test.ts checks every column against the schema).
ALTER TABLE card_printing ALTER COLUMN layout SET NOT NULL;--> statement-breakpoint
ALTER TABLE card_printing ALTER COLUMN game_changer SET NOT NULL;--> statement-breakpoint
ALTER TABLE card_printing ALTER COLUMN reserved SET NOT NULL;--> statement-breakpoint
ALTER TABLE card_printing ALTER COLUMN booster SET NOT NULL;--> statement-breakpoint
ALTER TABLE card_printing ALTER COLUMN promo SET NOT NULL;--> statement-breakpoint
ALTER TABLE card_printing ALTER COLUMN story_spotlight SET NOT NULL;--> statement-breakpoint
ALTER TABLE card_printing ALTER COLUMN promo_types SET NOT NULL;