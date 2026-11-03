CREATE TABLE "stock_line" (
	"shop_id" integer,
	"scryfall_id" uuid,
	"finish" text,
	"condition" text,
	"lang" text,
	"quantity" integer,
	"in_stock" boolean NOT NULL,
	"shop_price" numeric(10,2),
	"source" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_line_pkey" PRIMARY KEY("shop_id","scryfall_id","finish","condition","lang"),
	CONSTRAINT "stock_line_finish" CHECK ("finish" IN ('nonfoil', 'foil', 'etched')),
	CONSTRAINT "stock_line_condition" CHECK ("condition" IN ('near_mint', 'lightly_played', 'moderately_played', 'heavily_played', 'damaged')),
	CONSTRAINT "stock_line_lang" CHECK ("lang" IN ('en', 'es', 'fr', 'de', 'it', 'pt', 'ja', 'ko', 'ru', 'zhs', 'zht', 'he', 'la', 'grc', 'ar', 'sa', 'ph', 'qya', 'dw', 'tlh')),
	CONSTRAINT "stock_line_quantity" CHECK ("quantity" IS NULL OR ("quantity" >= 0 AND "in_stock" = ("quantity" > 0))),
	CONSTRAINT "stock_line_shop_price" CHECK ("shop_price" > 0)
);
--> statement-breakpoint
CREATE INDEX "stock_line_scryfall_id_idx" ON "stock_line" ("scryfall_id");--> statement-breakpoint
ALTER TABLE "stock_line" ADD CONSTRAINT "stock_line_shop_id_shop_id_fkey" FOREIGN KEY ("shop_id") REFERENCES "shop"("id");--> statement-breakpoint
ALTER TABLE "stock_line" ADD CONSTRAINT "stock_line_scryfall_id_card_printing_scryfall_id_fkey" FOREIGN KEY ("scryfall_id") REFERENCES "card_printing"("scryfall_id");