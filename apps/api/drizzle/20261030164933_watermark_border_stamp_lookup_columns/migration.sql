ALTER TABLE "card_printing" ADD COLUMN "watermarks" text[] GENERATED ALWAYS AS (array_remove(ARRAY[lower(data->>'watermark'), lower(data->'card_faces'->0->>'watermark'),
    lower(data->'card_faces'->1->>'watermark'), lower(data->'card_faces'->2->>'watermark'),
    lower(data->'card_faces'->3->>'watermark'), lower(data->'card_faces'->4->>'watermark')], NULL)) STORED;--> statement-breakpoint
ALTER TABLE "card_printing" ADD COLUMN "border_color" text GENERATED ALWAYS AS (data->>'border_color') STORED;--> statement-breakpoint
ALTER TABLE "card_printing" ADD COLUMN "security_stamp" text GENERATED ALWAYS AS (data->>'security_stamp') STORED;--> statement-breakpoint
CREATE INDEX "card_printing_watermarks_idx" ON "card_printing" USING gin ("watermarks");