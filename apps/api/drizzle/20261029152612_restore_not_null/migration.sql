-- drizzle-kit leaves NOT NULL off the generated columns it added in the previous
-- migration, though its snapshot records the rule. This puts it back
-- (test/schema.test.ts checks every column against the schema).
ALTER TABLE card_printing ALTER COLUMN name SET NOT NULL;--> statement-breakpoint
ALTER TABLE card_printing ALTER COLUMN set_code SET NOT NULL;--> statement-breakpoint
ALTER TABLE card_printing ALTER COLUMN collector_number SET NOT NULL;--> statement-breakpoint
ALTER TABLE card_printing ALTER COLUMN lang SET NOT NULL;--> statement-breakpoint
ALTER TABLE card_printing ALTER COLUMN released_at SET NOT NULL;--> statement-breakpoint
ALTER TABLE card_printing ALTER COLUMN finishes SET NOT NULL;--> statement-breakpoint
ALTER TABLE card_set ALTER COLUMN code SET NOT NULL;--> statement-breakpoint
ALTER TABLE card_set ALTER COLUMN name SET NOT NULL;--> statement-breakpoint
ALTER TABLE card_set ALTER COLUMN set_type SET NOT NULL;--> statement-breakpoint
ALTER TABLE card_set ALTER COLUMN icon_svg_uri SET NOT NULL;--> statement-breakpoint
ALTER TABLE card_symbol ALTER COLUMN english SET NOT NULL;--> statement-breakpoint
ALTER TABLE card_symbol ALTER COLUMN represents_mana SET NOT NULL;
