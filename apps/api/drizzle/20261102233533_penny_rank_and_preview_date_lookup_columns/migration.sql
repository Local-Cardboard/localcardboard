ALTER TABLE "card_printing" ADD COLUMN "penny_rank" integer GENERATED ALWAYS AS ((data->>'penny_rank')::integer) STORED;--> statement-breakpoint
ALTER TABLE "card_printing" ADD COLUMN "previewed_at" date GENERATED ALWAYS AS (make_date(split_part(data->'preview'->>'previewed_at', '-', 1)::int,
  split_part(data->'preview'->>'previewed_at', '-', 2)::int,
  split_part(data->'preview'->>'previewed_at', '-', 3)::int)) STORED;