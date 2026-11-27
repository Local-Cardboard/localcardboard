-- card_name's indexes (src/db/card-names.ts), which drizzle-kit can't declare on a view.
-- The unique key lets the Scryfall import refresh it CONCURRENTLY, so suggestions keep
-- reading it meanwhile: each face once a card, a reversible card's repeated name
-- included (LOC-80). Trigrams let a typed text match the start or the inside of a
-- folded name, and the nearest spaced names be found for a typo. A btree for the start
-- alone would go unread: the inside's trigram scan finds the starts too.
CREATE UNIQUE INDEX "card_name_card_key_face_idx" ON "card_name" ("card_key", "face");
--> statement-breakpoint
CREATE INDEX "card_name_folded_trgm_idx" ON "card_name" USING gin ("folded" gin_trgm_ops);
--> statement-breakpoint
CREATE INDEX "card_name_spaced_trgm_idx" ON "card_name" USING gist ("spaced" gist_trgm_ops);
