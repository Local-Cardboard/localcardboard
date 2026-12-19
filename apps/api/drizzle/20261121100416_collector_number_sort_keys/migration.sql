ALTER TABLE "card_printing" ADD COLUMN "collector_digits" numeric GENERATED ALWAYS AS (nullif(regexp_replace(data->>'collector_number', '[^0-9]', '', 'g'), '')::numeric) STORED;--> statement-breakpoint
ALTER TABLE "card_printing" ADD COLUMN "collector_plain" text GENERATED ALWAYS AS (regexp_replace(data->>'collector_number', '[^0-9A-Za-z-]', ' ', 'g')) STORED;--> statement-breakpoint
-- drizzle-kit leaves NOT NULL off a generated column it adds, though its snapshot records
-- the rule (test/schema.test.ts checks every column against the schema).
ALTER TABLE "card_printing" ALTER COLUMN "collector_plain" SET NOT NULL;
