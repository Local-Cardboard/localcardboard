CREATE TABLE "card_keyword" (
	"keyword" text PRIMARY KEY,
	"folded" text GENERATED ALWAYS AS (regexp_replace(lower(regexp_replace(normalize(regexp_replace(keyword, '[Ææ]', 'ae', 'g'), NFD),
    '[\u0300-\u036f]', '', 'g')), '[^a-z0-9]', '', 'g')) STORED NOT NULL
);
--> statement-breakpoint
CREATE INDEX "card_keyword_folded_idx" ON "card_keyword" ("folded");