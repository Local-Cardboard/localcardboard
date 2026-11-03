-- drizzle-kit leaves NOT NULL off the generated columns it added in the previous
-- migration, though its snapshot records the rule. This puts it back
-- (test/schema.test.ts checks every column against the schema).
ALTER TABLE card_printing ALTER COLUMN face_colors SET NOT NULL;--> statement-breakpoint
ALTER TABLE card_printing ALTER COLUMN color_identity SET NOT NULL;--> statement-breakpoint
ALTER TABLE card_printing ALTER COLUMN produced_mana SET NOT NULL;
