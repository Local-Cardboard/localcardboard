ALTER TABLE "card_printing" ADD COLUMN "face_mana_value" numeric[] GENERATED ALWAYS AS (CASE WHEN data ? 'cmc' THEN ARRAY[(data->>'cmc')::numeric]
          ELSE ARRAY[(data->'card_faces'->0->>'cmc')::numeric, (data->'card_faces'->1->>'cmc')::numeric] END) STORED;--> statement-breakpoint
ALTER TABLE "card_printing" ADD COLUMN "face_power" numeric[] GENERATED ALWAYS AS (ARRAY[CASE WHEN data->>'power' = '∞' THEN 'Infinity'::numeric
    WHEN regexp_replace(translate(data->>'power', '*X?²', ''), '[+-]$', '') = '' THEN 0
    WHEN regexp_replace(translate(data->>'power', '*X?²', ''), '[+-]$', '') ~ '^[+-]?([0-9]+([.][0-9]*)?|[.][0-9]+)$' THEN (regexp_replace(translate(data->>'power', '*X?²', ''), '[+-]$', ''))::numeric END, CASE WHEN data->'card_faces'->0->>'power' = '∞' THEN 'Infinity'::numeric
    WHEN regexp_replace(translate(data->'card_faces'->0->>'power', '*X?²', ''), '[+-]$', '') = '' THEN 0
    WHEN regexp_replace(translate(data->'card_faces'->0->>'power', '*X?²', ''), '[+-]$', '') ~ '^[+-]?([0-9]+([.][0-9]*)?|[.][0-9]+)$' THEN (regexp_replace(translate(data->'card_faces'->0->>'power', '*X?²', ''), '[+-]$', ''))::numeric END,
    CASE WHEN data->'card_faces'->1->>'power' = '∞' THEN 'Infinity'::numeric
    WHEN regexp_replace(translate(data->'card_faces'->1->>'power', '*X?²', ''), '[+-]$', '') = '' THEN 0
    WHEN regexp_replace(translate(data->'card_faces'->1->>'power', '*X?²', ''), '[+-]$', '') ~ '^[+-]?([0-9]+([.][0-9]*)?|[.][0-9]+)$' THEN (regexp_replace(translate(data->'card_faces'->1->>'power', '*X?²', ''), '[+-]$', ''))::numeric END]) STORED;--> statement-breakpoint
ALTER TABLE "card_printing" ADD COLUMN "face_toughness" numeric[] GENERATED ALWAYS AS (ARRAY[CASE WHEN data->>'toughness' = '∞' THEN 'Infinity'::numeric
    WHEN regexp_replace(translate(data->>'toughness', '*X?²', ''), '[+-]$', '') = '' THEN 0
    WHEN regexp_replace(translate(data->>'toughness', '*X?²', ''), '[+-]$', '') ~ '^[+-]?([0-9]+([.][0-9]*)?|[.][0-9]+)$' THEN (regexp_replace(translate(data->>'toughness', '*X?²', ''), '[+-]$', ''))::numeric END, CASE WHEN data->'card_faces'->0->>'toughness' = '∞' THEN 'Infinity'::numeric
    WHEN regexp_replace(translate(data->'card_faces'->0->>'toughness', '*X?²', ''), '[+-]$', '') = '' THEN 0
    WHEN regexp_replace(translate(data->'card_faces'->0->>'toughness', '*X?²', ''), '[+-]$', '') ~ '^[+-]?([0-9]+([.][0-9]*)?|[.][0-9]+)$' THEN (regexp_replace(translate(data->'card_faces'->0->>'toughness', '*X?²', ''), '[+-]$', ''))::numeric END,
    CASE WHEN data->'card_faces'->1->>'toughness' = '∞' THEN 'Infinity'::numeric
    WHEN regexp_replace(translate(data->'card_faces'->1->>'toughness', '*X?²', ''), '[+-]$', '') = '' THEN 0
    WHEN regexp_replace(translate(data->'card_faces'->1->>'toughness', '*X?²', ''), '[+-]$', '') ~ '^[+-]?([0-9]+([.][0-9]*)?|[.][0-9]+)$' THEN (regexp_replace(translate(data->'card_faces'->1->>'toughness', '*X?²', ''), '[+-]$', ''))::numeric END]) STORED;--> statement-breakpoint
ALTER TABLE "card_printing" ADD COLUMN "face_loyalty" numeric[] GENERATED ALWAYS AS (ARRAY[CASE WHEN data->>'loyalty' = '∞' THEN 'Infinity'::numeric
    WHEN regexp_replace(translate(data->>'loyalty', '*X?²', ''), '[+-]$', '') = '' THEN 0
    WHEN regexp_replace(translate(data->>'loyalty', '*X?²', ''), '[+-]$', '') ~ '^[+-]?([0-9]+([.][0-9]*)?|[.][0-9]+)$' THEN (regexp_replace(translate(data->>'loyalty', '*X?²', ''), '[+-]$', ''))::numeric END, CASE WHEN data->'card_faces'->0->>'loyalty' = '∞' THEN 'Infinity'::numeric
    WHEN regexp_replace(translate(data->'card_faces'->0->>'loyalty', '*X?²', ''), '[+-]$', '') = '' THEN 0
    WHEN regexp_replace(translate(data->'card_faces'->0->>'loyalty', '*X?²', ''), '[+-]$', '') ~ '^[+-]?([0-9]+([.][0-9]*)?|[.][0-9]+)$' THEN (regexp_replace(translate(data->'card_faces'->0->>'loyalty', '*X?²', ''), '[+-]$', ''))::numeric END,
    CASE WHEN data->'card_faces'->1->>'loyalty' = '∞' THEN 'Infinity'::numeric
    WHEN regexp_replace(translate(data->'card_faces'->1->>'loyalty', '*X?²', ''), '[+-]$', '') = '' THEN 0
    WHEN regexp_replace(translate(data->'card_faces'->1->>'loyalty', '*X?²', ''), '[+-]$', '') ~ '^[+-]?([0-9]+([.][0-9]*)?|[.][0-9]+)$' THEN (regexp_replace(translate(data->'card_faces'->1->>'loyalty', '*X?²', ''), '[+-]$', ''))::numeric END]) STORED;--> statement-breakpoint
ALTER TABLE "card_printing" ADD COLUMN "face_defense" numeric[] GENERATED ALWAYS AS (ARRAY[CASE WHEN data->>'defense' = '∞' THEN 'Infinity'::numeric
    WHEN regexp_replace(translate(data->>'defense', '*X?²', ''), '[+-]$', '') = '' THEN 0
    WHEN regexp_replace(translate(data->>'defense', '*X?²', ''), '[+-]$', '') ~ '^[+-]?([0-9]+([.][0-9]*)?|[.][0-9]+)$' THEN (regexp_replace(translate(data->>'defense', '*X?²', ''), '[+-]$', ''))::numeric END, CASE WHEN data->'card_faces'->0->>'defense' = '∞' THEN 'Infinity'::numeric
    WHEN regexp_replace(translate(data->'card_faces'->0->>'defense', '*X?²', ''), '[+-]$', '') = '' THEN 0
    WHEN regexp_replace(translate(data->'card_faces'->0->>'defense', '*X?²', ''), '[+-]$', '') ~ '^[+-]?([0-9]+([.][0-9]*)?|[.][0-9]+)$' THEN (regexp_replace(translate(data->'card_faces'->0->>'defense', '*X?²', ''), '[+-]$', ''))::numeric END,
    CASE WHEN data->'card_faces'->1->>'defense' = '∞' THEN 'Infinity'::numeric
    WHEN regexp_replace(translate(data->'card_faces'->1->>'defense', '*X?²', ''), '[+-]$', '') = '' THEN 0
    WHEN regexp_replace(translate(data->'card_faces'->1->>'defense', '*X?²', ''), '[+-]$', '') ~ '^[+-]?([0-9]+([.][0-9]*)?|[.][0-9]+)$' THEN (regexp_replace(translate(data->'card_faces'->1->>'defense', '*X?²', ''), '[+-]$', ''))::numeric END]) STORED;