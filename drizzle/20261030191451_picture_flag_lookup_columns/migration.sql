ALTER TABLE "card_printing" ADD COLUMN "full_art" boolean GENERATED ALWAYS AS (COALESCE((data->>'full_art')::boolean, false)) STORED;--> statement-breakpoint
ALTER TABLE "card_printing" ADD COLUMN "highres_image" boolean GENERATED ALWAYS AS (COALESCE((data->>'highres_image')::boolean, false)) STORED;--> statement-breakpoint
ALTER TABLE "card_printing" ADD COLUMN "textless" boolean GENERATED ALWAYS AS (COALESCE((data->>'textless')::boolean, false)) STORED;--> statement-breakpoint
ALTER TABLE "card_printing" ADD COLUMN "oversized" boolean GENERATED ALWAYS AS (COALESCE((data->>'oversized')::boolean, false)) STORED;--> statement-breakpoint
ALTER TABLE "card_printing" ADD COLUMN "variation" boolean GENERATED ALWAYS AS (COALESCE((data->>'variation')::boolean, false)) STORED;