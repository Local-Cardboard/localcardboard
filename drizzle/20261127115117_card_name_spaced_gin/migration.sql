-- card_name's spaced names get a GIN trigram index in place of the GiST one
-- (src/db/search/suggest.ts, LOC-127). Autocomplete reads them through the start of
-- each typed word (~) and through the names at least 0.5 near as a typo (<%). On the
-- full card database GiST took 3 to 6 ms for the first and 6 to 80 ms for the nearest
-- 50 typo names, GIN under 2 ms for either. Nothing orders by distance through it now,
-- which GiST alone could.
DROP INDEX "card_name_spaced_trgm_idx";
--> statement-breakpoint
CREATE INDEX "card_name_spaced_trgm_idx" ON "card_name" USING gin ("spaced" gin_trgm_ops);
