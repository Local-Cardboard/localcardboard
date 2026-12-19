-- The name folds read the letters a typed name word reads as others (ø as o, þ as th,
-- ß as ss, œ as oe and the rest of nameLettersAsRead in src/db/fold.ts), so a stored name
-- holding one is found by its spelling and Scryfall's (LOC-84). That changes the folded
-- name column, the exact names and folded flavour name indexes, and card_name's folded
-- and spaced names. SET EXPRESSION (Postgres 17 and later, decision 18) keeps the
-- column's place and STORAGE MAIN and builds its trigram index again, where drizzle-kit
-- wrote a DROP and ADD COLUMN. card_name's indexes, which drizzle-kit can't declare on a
-- view, are made again as their own migrations made them.
DROP MATERIALIZED VIEW "card_name";--> statement-breakpoint
ALTER TABLE "card_printing" ALTER COLUMN "folded_name" SET EXPRESSION AS (regexp_replace(lower(regexp_replace(normalize(regexp_replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(translate(data->>'name', 'ðđøħıĸŀłŉŧÐĐØĦĿŁŦ', 'ddohikllntddohllt'), 'þ', 'th'), 'ß', 'ss'), 'ĳ', 'ij'), 'ŋ', 'ng'), 'œ', 'oe'), 'Þ', 'th'), 'ẞ', 'ss'), 'Ĳ', 'ij'), 'Ŋ', 'ng'), 'Œ', 'oe'), '[Ææ]', 'ae', 'g'), NFD),
    '[\u0300-\u036f]', '', 'g')), '[^a-z0-9]', '', 'g'));--> statement-breakpoint
DROP INDEX "card_printing_exact_names_idx";--> statement-breakpoint
CREATE INDEX "card_printing_exact_names_idx" ON "card_printing" USING gin ((string_to_array(translate(lower(regexp_replace(normalize(regexp_replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(translate(replace("name", ' // ', E'\x1f'), 'ðđøħıĸŀłŉŧÐĐØĦĿŁŦ', 'ddohikllntddohllt'), 'þ', 'th'), 'ß', 'ss'), 'ĳ', 'ij'), 'ŋ', 'ng'), 'œ', 'oe'), 'Þ', 'th'), 'ẞ', 'ss'), 'Ĳ', 'ij'), 'Ŋ', 'ng'), 'Œ', 'oe'), '[Ææ]', 'ae', 'g'), NFD),
    '[\u0300-\u036f]', '', 'g')), ' !"$%&''()*,-./:;<>?@[\]_`{|}…«»¿¡®꞉、–—‘’“”​‑', ''), E'\x1f') || translate(lower(regexp_replace(normalize(regexp_replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(translate("name", 'ðđøħıĸŀłŉŧÐĐØĦĿŁŦ', 'ddohikllntddohllt'), 'þ', 'th'), 'ß', 'ss'), 'ĳ', 'ij'), 'ŋ', 'ng'), 'œ', 'oe'), 'Þ', 'th'), 'ẞ', 'ss'), 'Ĳ', 'ij'), 'Ŋ', 'ng'), 'Œ', 'oe'), '[Ææ]', 'ae', 'g'), NFD),
    '[\u0300-\u036f]', '', 'g')), ' !"$%&''()*,-./:;<>?@[\]_`{|}…«»¿¡®꞉、–—‘’“”​‑', '')));--> statement-breakpoint
DROP INDEX "card_printing_folded_flavor_name_idx";--> statement-breakpoint
CREATE INDEX "card_printing_folded_flavor_name_idx" ON "card_printing" USING gin ((CASE WHEN "present_fields" @> ARRAY['flavor_name']::text[] THEN regexp_replace(lower(regexp_replace(normalize(regexp_replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(translate(COALESCE("data"->>'flavor_name', NULLIF(substr(COALESCE(' // ' || ("data"->'card_faces'->0->>'flavor_name'), '') || COALESCE(' // ' || ("data"->'card_faces'->1->>'flavor_name'), '') || COALESCE(' // ' || ("data"->'card_faces'->2->>'flavor_name'), '') || COALESCE(' // ' || ("data"->'card_faces'->3->>'flavor_name'), '') || COALESCE(' // ' || ("data"->'card_faces'->4->>'flavor_name'), ''), 5), '')), 'ðđøħıĸŀłŉŧÐĐØĦĿŁŦ', 'ddohikllntddohllt'), 'þ', 'th'), 'ß', 'ss'), 'ĳ', 'ij'), 'ŋ', 'ng'), 'œ', 'oe'), 'Þ', 'th'), 'ẞ', 'ss'), 'Ĳ', 'ij'), 'Ŋ', 'ng'), 'Œ', 'oe'), '[Ææ]', 'ae', 'g'), NFD),
    '[\u0300-\u036f]', '', 'g')), '[^a-z0-9]', '', 'g') END) gin_trgm_ops) WHERE "present_fields" @> ARRAY['flavor_name']::text[];--> statement-breakpoint
CREATE MATERIALIZED VIEW "card_name" AS (
  WITH printing AS (
    SELECT COALESCE("card_printing"."oracle_id", "card_printing"."scryfall_id") AS card_key, (SELECT string_agg(face, ' // ' ORDER BY place)
  FROM (SELECT face, min(place) AS place
    FROM unnest(string_to_array("card_printing"."name", ' // ')) WITH ORDINALITY AS f(face, place)
    GROUP BY face) AS faces) AS name, "card_printing"."edhrec_rank" AS rank,
      ("card_printing"."legalities"->>'commander' = 'banned'
  AND "card_printing"."legalities"->>'vintage' IN ('legal', 'restricted')) AS banned
    FROM "card_printing"
    WHERE NOT "card_printing"."content_warning" AND "card_printing"."missing_since" IS NULL AND NOT COALESCE(NOT (("card_printing"."type_line" LIKE '%Dungeon%'
    AND "card_printing"."type_line" ~ '^[^—]*\mDungeon\M')) AND (
  ("card_printing"."layout" IN ('token', 'double_faced_token')
  OR "card_printing"."type_line" COLLATE "C" ILIKE '%token%')
  OR "card_printing"."layout" IN ('emblem', 'art_series', 'planar', 'scheme', 'vanguard')
  OR ("card_printing"."type_line" LIKE '%Card%'
    AND "card_printing"."type_line" ~ '(^|// )Card( |$)')
  OR EXISTS (SELECT FROM "card_set" WHERE "card_set"."code" = "card_printing"."set_code"
    AND "card_set"."set_type" IN ('memorabilia', 'token', 'minigame'))
  OR ("card_printing"."set_code" NOT IN ('ugl', 'unh', 'ust', 'und', 'unf', 'sunf', 'ptg') AND (EXISTS (SELECT FROM "card_set" WHERE "card_set"."code" = "card_printing"."set_code"
    AND "card_set"."set_type" IN ('funny')) OR "card_printing"."oracle_id" IN (SELECT "joke"."oracle_id"
  FROM "card_printing" AS joke LEFT JOIN "card_set" AS joke_set ON "joke_set"."code" = "joke"."set_code"
  WHERE "joke"."legalities"->>'vintage' = 'not_legal' AND (
  ("joke_set"."set_type" = 'funny'
    AND NOT ("joke"."type_line" ILIKE '%attraction%' AND "joke"."security_stamp" IS DISTINCT FROM 'acorn')
    AND "joke"."type_line" NOT ILIKE '%stickers%'
    AND ("joke"."layout" <> 'token' OR "joke"."border_color" = 'silver'))
  OR "joke"."promo_types" ? 'playtest'
  OR ("joke"."border_color" = 'silver' AND "joke"."layout" <> 'token')))
  AND NOT ("card_printing"."border_color" = 'silver' AND NOT "card_printing"."promo") OR ("card_printing"."type_line" LIKE '%Stickers%'
    AND "card_printing"."type_line" ~ '(^|// )Stickers( |$)')))),
  false)
  ), card AS (
    SELECT card_key, mode() WITHIN GROUP (ORDER BY name) AS name,
      COALESCE(min(rank), CASE WHEN bool_or(banned) THEN 0 END) AS prior
    FROM printing GROUP BY card_key
  )
  SELECT card_key, name, face, regexp_replace(lower(regexp_replace(normalize(regexp_replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(translate(face, 'ðđøħıĸŀłŉŧÐĐØĦĿŁŦ', 'ddohikllntddohllt'), 'þ', 'th'), 'ß', 'ss'), 'ĳ', 'ij'), 'ŋ', 'ng'), 'œ', 'oe'), 'Þ', 'th'), 'ẞ', 'ss'), 'Ĳ', 'ij'), 'Ŋ', 'ng'), 'Œ', 'oe'), '[Ææ]', 'ae', 'g'), NFD),
    '[\u0300-\u036f]', '', 'g')), '[^a-z0-9]', '', 'g') AS folded, btrim(regexp_replace(regexp_replace(lower(regexp_replace(normalize(regexp_replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(translate(face, 'ðđøħıĸŀłŉŧÐĐØĦĿŁŦ', 'ddohikllntddohllt'), 'þ', 'th'), 'ß', 'ss'), 'ĳ', 'ij'), 'ŋ', 'ng'), 'œ', 'oe'), 'Þ', 'th'), 'ẞ', 'ss'), 'Ĳ', 'ij'), 'Ŋ', 'ng'), 'Œ', 'oe'), '[Ææ]', 'ae', 'g'), NFD),
    '[\u0300-\u036f]', '', 'g')), '[''‘’]', '', 'g'), '[^a-z0-9]+', ' ', 'g')) AS spaced, prior
  FROM card, LATERAL (
    SELECT unnest(string_to_array(name, ' // ')) UNION SELECT name
  ) AS faces(face));
--> statement-breakpoint
CREATE UNIQUE INDEX "card_name_card_key_face_idx" ON "card_name" ("card_key", "face");
--> statement-breakpoint
CREATE INDEX "card_name_folded_trgm_idx" ON "card_name" USING gin ("folded" gin_trgm_ops);
--> statement-breakpoint
CREATE INDEX "card_name_spaced_trgm_idx" ON "card_name" USING gin ("spaced" gin_trgm_ops);
