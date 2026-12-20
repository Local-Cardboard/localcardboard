CREATE TABLE "card_type" (
	"catalog" text,
	"type" text,
	"lowered" text GENERATED ALWAYS AS (lower(type)) STORED NOT NULL,
	CONSTRAINT "card_type_pkey" PRIMARY KEY("catalog","type")
);
--> statement-breakpoint
CREATE INDEX "card_type_lowered_idx" ON "card_type" ("lowered");