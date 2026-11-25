ALTER TABLE "card_printing" DROP COLUMN "exact_names";--> statement-breakpoint
CREATE INDEX "card_printing_exact_names_idx" ON "card_printing" USING gin ((string_to_array(translate(lower(regexp_replace(normalize(regexp_replace(replace("name", ' // ', E'\x1f'), '[Ææ]', 'ae', 'g'), NFD),
    '[\u0300-\u036f]', '', 'g')), ' !"$%&''()*,-./:;<>?@[\]_`{|}…«»¿¡®꞉、–—‘’“”​‑', ''), E'\x1f') || translate(lower(regexp_replace(normalize(regexp_replace("name", '[Ææ]', 'ae', 'g'), NFD),
    '[\u0300-\u036f]', '', 'g')), ' !"$%&''()*,-./:;<>?@[\]_`{|}…«»¿¡®꞉、–—‘’“”​‑', '')));