CREATE INDEX "card_price_provider_finish_price_idx" ON "card_price" ("provider","finish","price","scryfall_id");--> statement-breakpoint
CREATE INDEX "card_printing_set_lower_number_idx" ON "card_printing" ("set_code",lower("collector_number"));--> statement-breakpoint
CREATE INDEX "card_printing_flavor_text_idx" ON "card_printing" USING gin ((coalesce(("face_flavor_text")[1], '') || ' ' || coalesce(("face_flavor_text")[2], '') || ' ' || coalesce(("face_flavor_text")[3], '') || ' ' || coalesce(("face_flavor_text")[4], '') || ' ' || coalesce(("face_flavor_text")[5], '')) gin_trgm_ops) WHERE cardinality("face_flavor_text") > 0;--> statement-breakpoint
CREATE INDEX "card_printing_illustration_ids_idx" ON "card_printing" USING gin ("illustration_ids");--> statement-breakpoint
CREATE INDEX "card_printing_game_changer_idx" ON "card_printing" ("scryfall_id") WHERE "game_changer";--> statement-breakpoint
CREATE INDEX "card_printing_reserved_idx" ON "card_printing" ("scryfall_id") WHERE "reserved";--> statement-breakpoint
CREATE INDEX "card_printing_phyrexian_idx" ON "card_printing" ("scryfall_id") WHERE (COALESCE("face_mana_cost"->>0, '') ~* '/P\}' OR COALESCE(("face_full_oracle_text")[1], '') ~* '/P\}' OR COALESCE(("face_full_oracle_text")[2], '') ~* '/P\}' OR COALESCE(("face_full_oracle_text")[3], '') ~* '/P\}' OR COALESCE(("face_full_oracle_text")[4], '') ~* '/P\}' OR COALESCE(("face_full_oracle_text")[5], '') ~* '/P\}');--> statement-breakpoint
CREATE INDEX "card_printing_non_en_lang_idx" ON "card_printing" ("lang") WHERE "lang" <> 'en';--> statement-breakpoint
CREATE INDEX "card_printing_etched_idx" ON "card_printing" ("scryfall_id") WHERE "finishes" ? 'etched';--> statement-breakpoint
CREATE INDEX "stock_line_made_up_shop_id_idx" ON "stock_line" ("shop_id") WHERE "source" = 'made-up';--> statement-breakpoint
CREATE INDEX "stock_line_in_stock_scryfall_shop_idx" ON "stock_line" ("scryfall_id","shop_price","shop_id","finish","lang") WHERE "in_stock";--> statement-breakpoint
CREATE INDEX "stock_line_in_stock_price_idx" ON "stock_line" ("shop_price","shop_id","scryfall_id") WHERE "in_stock" AND "shop_price" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "stock_line_in_stock_finish_idx" ON "stock_line" ("finish","scryfall_id","shop_id","shop_price") WHERE "in_stock" AND "finish" <> 'nonfoil';--> statement-breakpoint
CREATE INDEX "stock_line_in_stock_lang_idx" ON "stock_line" ("lang","scryfall_id","shop_id","shop_price") WHERE "in_stock" AND "lang" <> 'en';