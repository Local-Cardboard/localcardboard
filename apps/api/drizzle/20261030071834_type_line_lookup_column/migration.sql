ALTER TABLE "card_printing" ADD COLUMN "type_line" text GENERATED ALWAYS AS (COALESCE(data->>'type_line',
          (data->'card_faces'->0->>'type_line') || ' // ' || (data->'card_faces'->1->>'type_line'))) STORED;--> statement-breakpoint
CREATE INDEX "card_printing_type_line_idx" ON "card_printing" USING gin ("type_line" gin_trgm_ops);