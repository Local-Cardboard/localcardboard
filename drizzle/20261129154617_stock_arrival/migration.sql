CREATE TABLE "dropped_stock_line" (
	"shop_id" integer,
	"scryfall_id" uuid,
	"finish" text,
	"condition" text,
	"lang" text,
	"source" text NOT NULL,
	"listed_at" timestamp with time zone NOT NULL,
	CONSTRAINT "dropped_stock_line_pkey" PRIMARY KEY("shop_id","scryfall_id","finish","condition","lang")
);
--> statement-breakpoint
CREATE TABLE "stock_arrival" (
	"shop_id" integer,
	"source" text,
	"arrived_at" timestamp with time zone NOT NULL,
	"lines_digest" text NOT NULL,
	CONSTRAINT "stock_arrival_pkey" PRIMARY KEY("shop_id","source")
);
--> statement-breakpoint
ALTER TABLE "dropped_stock_line" ADD CONSTRAINT "dropped_stock_line_shop_id_shop_id_fkey" FOREIGN KEY ("shop_id") REFERENCES "shop"("id");--> statement-breakpoint
ALTER TABLE "dropped_stock_line" ADD CONSTRAINT "dropped_stock_line_scryfall_id_card_printing_scryfall_id_fkey" FOREIGN KEY ("scryfall_id") REFERENCES "card_printing"("scryfall_id");--> statement-breakpoint
ALTER TABLE "stock_arrival" ADD CONSTRAINT "stock_arrival_shop_id_shop_id_fkey" FOREIGN KEY ("shop_id") REFERENCES "shop"("id");