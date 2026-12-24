-- A card is a joke card only by a printing players see, not by one Scryfall has dropped.
-- card_name reads that rule. The joke index gains the two columns that say which printings
-- those are, so a search still reads the index alone. A new flavour name index also takes the
-- faces' names when the card's own is empty. The old one stays for the API it was made for,
-- which runs until the release is switched, and again after a rollback. card_name's indexes,
-- which drizzle-kit can't declare on a view, are made again as their own migrations made them.
-- The order keeps readers and imports going. It waits for a running Scryfall import first, and
-- holds off the next, as an import locks these tables in an order that could deadlock with
-- this one. Dropping the joke index stops every read of card_printing until the commit, so
-- that comes last. It gives up after 5 seconds, undoing the migration, as a snapshot build
-- reads on several connections and could otherwise wait for this one while it waits for them.
SELECT pg_advisory_xact_lock(hashtextextended('import_run:scryfall', 0));--> statement-breakpoint
CREATE INDEX "card_printing_flavor_name_idx" ON "card_printing" USING gin ((CASE WHEN "present_fields" @> ARRAY['flavor_name']::text[] THEN regexp_replace(lower(regexp_replace(normalize(regexp_replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(translate(COALESCE(NULLIF("data"->>'flavor_name', ''), NULLIF(substr(COALESCE(' // ' || ("data"->'card_faces'->0->>'flavor_name'), '') || COALESCE(' // ' || ("data"->'card_faces'->1->>'flavor_name'), '') || COALESCE(' // ' || ("data"->'card_faces'->2->>'flavor_name'), '') || COALESCE(' // ' || ("data"->'card_faces'->3->>'flavor_name'), '') || COALESCE(' // ' || ("data"->'card_faces'->4->>'flavor_name'), ''), 5), '')), 'ðđøħıĸŀłŉŧÐĐØĦĿŁŦ', 'ddohikllntddohllt'), 'þ', 'th'), 'ß', 'ss'), 'ĳ', 'ij'), 'ŋ', 'ng'), 'œ', 'oe'), 'Þ', 'th'), 'ẞ', 'ss'), 'Ĳ', 'ij'), 'Ŋ', 'ng'), 'Œ', 'oe'), '[Ææ]', 'ae', 'g'), NFD),
    '[\u0300-\u036f]', '', 'g')), '[^a-z0-9]', '', 'g') END) gin_trgm_ops) WHERE "present_fields" @> ARRAY['flavor_name']::text[];--> statement-breakpoint
DROP MATERIALIZED VIEW "card_name";--> statement-breakpoint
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
  OR (("card_printing"."set_id" IS NOT NULL AND "card_printing"."set_id" IN (
      SELECT "card_set"."scryfall_id" FROM "card_set" WHERE "card_set"."set_type" IN ('memorabilia', 'token', 'minigame')))
    OR ("card_printing"."set_id" IS NULL AND "card_printing"."set_code" IN (
      SELECT "card_set"."code" FROM "card_set" WHERE "card_set"."set_type" IN ('memorabilia', 'token', 'minigame') AND NOT EXISTS (SELECT FROM (SELECT "card_set"."scryfall_id", "card_set"."code" FROM "card_set"
  UNION ALL SELECT "card_set"."scryfall_id", unnest("card_set"."former_codes") FROM "card_set"
    WHERE cardinality("card_set"."former_codes") > 0) AS holder
    WHERE holder.code = "card_set"."code" AND holder.scryfall_id <> "card_set"."scryfall_id"))))
  OR ("card_printing"."set_code" NOT IN ('ugl', 'unh', 'ust', 'und', 'unf', 'sunf', 'ptg') AND ((("card_printing"."set_id" IS NOT NULL AND "card_printing"."set_id" IN (
      SELECT "card_set"."scryfall_id" FROM "card_set" WHERE "card_set"."set_type" IN ('funny')))
    OR ("card_printing"."set_id" IS NULL AND "card_printing"."set_code" IN (
      SELECT "card_set"."code" FROM "card_set" WHERE "card_set"."set_type" IN ('funny') AND NOT EXISTS (SELECT FROM (SELECT "card_set"."scryfall_id", "card_set"."code" FROM "card_set"
  UNION ALL SELECT "card_set"."scryfall_id", unnest("card_set"."former_codes") FROM "card_set"
    WHERE cardinality("card_set"."former_codes") > 0) AS holder
    WHERE holder.code = "card_set"."code" AND holder.scryfall_id <> "card_set"."scryfall_id")))) OR "card_printing"."oracle_id" IN (SELECT "joke"."oracle_id"
  FROM "card_printing" AS joke WHERE NOT "joke"."content_warning" AND "joke"."missing_since" IS NULL AND "joke"."legalities"->>'vintage' = 'not_legal' AND (
  ((("joke"."set_id" IS NOT NULL AND "joke"."set_id" IN (
      SELECT "card_set"."scryfall_id" FROM "card_set" WHERE "card_set"."set_type" = 'funny'))
    OR ("joke"."set_id" IS NULL AND "joke"."set_code" IN (
      SELECT "card_set"."code" FROM "card_set" WHERE "card_set"."set_type" = 'funny' AND NOT EXISTS (SELECT FROM (SELECT "card_set"."scryfall_id", "card_set"."code" FROM "card_set"
  UNION ALL SELECT "card_set"."scryfall_id", unnest("card_set"."former_codes") FROM "card_set"
    WHERE cardinality("card_set"."former_codes") > 0) AS holder
    WHERE holder.code = "card_set"."code" AND holder.scryfall_id <> "card_set"."scryfall_id"))))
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
  ) AS faces(face));--> statement-breakpoint
CREATE UNIQUE INDEX "card_name_card_key_face_idx" ON "card_name" ("card_key", "face");--> statement-breakpoint
CREATE INDEX "card_name_folded_trgm_idx" ON "card_name" USING gin ("folded" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "card_name_spaced_trgm_idx" ON "card_name" USING gin ("spaced" gin_trgm_ops);--> statement-breakpoint
SET LOCAL lock_timeout = '5s';--> statement-breakpoint
DROP INDEX "card_printing_joke_idx";--> statement-breakpoint
SET LOCAL lock_timeout TO DEFAULT;--> statement-breakpoint
CREATE INDEX "card_printing_joke_idx" ON "card_printing" ("oracle_id","set_id","set_code","type_line","security_stamp","layout","border_color","promo_types","content_warning","missing_since") WHERE ("legalities"->>'vintage') = 'not_legal';
