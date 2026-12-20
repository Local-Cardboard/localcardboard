-- Postgres keeps a row under 2 kB by compressing its longest values, then moving them
-- out of the row. A printing's row is the stored card (about 5 kB) and 1.6 kB of lookup
-- columns, so it compressed the legalities of every printing, and for one printing in
-- twelve moved the rules text out of the row: a search that reads either for every
-- printing paid to undo that 110,000 times (a legality test took 170 ms, 104 ms after;
-- o:flying's test 300 ms, 247 ms after). With MAIN, the stored card is compressed and
-- moved out first, and a lookup column is compressed only when the row is still over
-- 2 kB without it, and never moved out while the row fits a page
-- (test/schema.test.ts holds every lookup column to it).
ALTER TABLE "card_printing"
  ALTER COLUMN meld_role SET STORAGE MAIN,
  ALTER COLUMN illustration_ids SET STORAGE MAIN,
  ALTER COLUMN face_mana_cost SET STORAGE MAIN,
  ALTER COLUMN permanent_mana_cost SET STORAGE MAIN,
  ALTER COLUMN face_tilde_oracle_text SET STORAGE MAIN,
  ALTER COLUMN face_tilde_full_oracle_text SET STORAGE MAIN,
  ALTER COLUMN frame SET STORAGE MAIN,
  ALTER COLUMN frame_effects SET STORAGE MAIN,
  ALTER COLUMN type_line SET STORAGE MAIN,
  ALTER COLUMN security_stamp SET STORAGE MAIN,
  ALTER COLUMN folded_name SET STORAGE MAIN,
  ALTER COLUMN exact_names SET STORAGE MAIN,
  ALTER COLUMN face_colors SET STORAGE MAIN,
  ALTER COLUMN rarity SET STORAGE MAIN,
  ALTER COLUMN collector_digits SET STORAGE MAIN,
  ALTER COLUMN legalities SET STORAGE MAIN,
  ALTER COLUMN face_oracle_text SET STORAGE MAIN,
  ALTER COLUMN face_full_oracle_text SET STORAGE MAIN,
  ALTER COLUMN folded_keywords SET STORAGE MAIN,
  ALTER COLUMN face_flavor_text SET STORAGE MAIN,
  ALTER COLUMN games SET STORAGE MAIN,
  ALTER COLUMN watermarks SET STORAGE MAIN,
  ALTER COLUMN border_color SET STORAGE MAIN,
  ALTER COLUMN collector_plain SET STORAGE MAIN,
  ALTER COLUMN face_mana_value SET STORAGE MAIN,
  ALTER COLUMN face_power SET STORAGE MAIN,
  ALTER COLUMN face_toughness SET STORAGE MAIN,
  ALTER COLUMN face_loyalty SET STORAGE MAIN,
  ALTER COLUMN name SET STORAGE MAIN,
  ALTER COLUMN set_code SET STORAGE MAIN,
  ALTER COLUMN collector_number SET STORAGE MAIN,
  ALTER COLUMN lang SET STORAGE MAIN,
  ALTER COLUMN finishes SET STORAGE MAIN,
  ALTER COLUMN present_fields SET STORAGE MAIN,
  ALTER COLUMN folded_artist SET STORAGE MAIN,
  ALTER COLUMN face_layouts SET STORAGE MAIN,
  ALTER COLUMN layout SET STORAGE MAIN,
  ALTER COLUMN promo_types SET STORAGE MAIN;
--> statement-breakpoint
-- A value keeps the form it was stored in until its row is written again.
UPDATE "card_printing" SET "data" = "data";
