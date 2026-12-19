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
  SELECT card_key, name, face, regexp_replace(lower(regexp_replace(normalize(regexp_replace(face, '[Ææ]', 'ae', 'g'), NFD),
    '[\u0300-\u036f]', '', 'g')), '[^a-z0-9]', '', 'g') AS folded, btrim(regexp_replace(regexp_replace(lower(regexp_replace(normalize(regexp_replace(face, '[Ææ]', 'ae', 'g'), NFD),
    '[\u0300-\u036f]', '', 'g')), '[''‘’]', '', 'g'), '[^a-z0-9]+', ' ', 'g')) AS spaced, prior
  FROM card, LATERAL (
    SELECT unnest(string_to_array(name, ' // ')) UNION SELECT name
  ) AS faces(face));