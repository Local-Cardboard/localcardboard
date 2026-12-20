-- drizzle-kit leaves NOT NULL off the generated column it added in the previous
-- migration, though its snapshot records the rule. This puts it back
-- (test/schema.test.ts checks every column against the schema).
ALTER TABLE card_printing ALTER COLUMN illustration_ids SET NOT NULL;
