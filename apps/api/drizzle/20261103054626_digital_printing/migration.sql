CREATE TABLE "digital_printing" (
	"scryfall_id" uuid PRIMARY KEY,
	"oracle_id" uuid,
	"set_code" text NOT NULL,
	"variation" boolean NOT NULL
);
--> statement-breakpoint
CREATE INDEX "digital_printing_oracle_id_idx" ON "digital_printing" ("oracle_id");