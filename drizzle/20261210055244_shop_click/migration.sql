CREATE TABLE "shop_click" (
	"shop_id" integer NOT NULL,
	"clicked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"scryfall_id" uuid,
	"page" text,
	CONSTRAINT "shop_click_page" CHECK ("page" IN ('search', 'card', 'deck', 'shop'))
);
--> statement-breakpoint
ALTER TABLE "shop_click" ADD CONSTRAINT "shop_click_shop_id_shop_id_fkey" FOREIGN KEY ("shop_id") REFERENCES "shop"("id");--> statement-breakpoint
ALTER TABLE "shop_click" ADD CONSTRAINT "shop_click_scryfall_id_card_printing_scryfall_id_fkey" FOREIGN KEY ("scryfall_id") REFERENCES "card_printing"("scryfall_id");