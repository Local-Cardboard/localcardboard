CREATE INDEX "card_printing_high_rarity_idx" ON "card_printing" ("rarity") WHERE "rarity" IN ('mythic', 'special', 'bonus');--> statement-breakpoint
CREATE INDEX "card_printing_max_power_idx" ON "card_printing" ((GREATEST(("face_power")[1], ("face_power")[2], ("face_power")[3])));--> statement-breakpoint
CREATE INDEX "card_printing_max_toughness_idx" ON "card_printing" ((GREATEST(("face_toughness")[1], ("face_toughness")[2], ("face_toughness")[3])));--> statement-breakpoint
CREATE INDEX "card_printing_max_loyalty_idx" ON "card_printing" ((GREATEST(("face_loyalty")[1], ("face_loyalty")[2], ("face_loyalty")[3])));--> statement-breakpoint
CREATE INDEX "card_printing_face_mana_cost_idx" ON "card_printing" USING gin ("face_mana_cost");--> statement-breakpoint
CREATE INDEX "card_printing_non_canonical_mana_cost_idx" ON "card_printing" ("scryfall_id") WHERE ((COALESCE("face_mana_cost"->>0, '') || E'\x1f' || COALESCE("face_mana_cost"->>1, '') || E'\x1f' || COALESCE("face_mana_cost"->>2, '') || E'\x1f' || COALESCE("face_mana_cost"->>3, '') || E'\x1f' || COALESCE("face_mana_cost"->>4, '')) ~ '(\}[^\x1f]*\{[0-9]+\}|\{0[0-9]+\}|\{0\}\{|\}\{0\})');--> statement-breakpoint
CREATE INDEX "card_printing_multi_artist_idx" ON "card_printing" ("artist_count") WHERE "artist_count" >= 2;--> statement-breakpoint
CREATE INDEX "card_printing_collector_digits_idx" ON "card_printing" ("collector_digits");--> statement-breakpoint
CREATE INDEX "card_printing_released_at_idx" ON "card_printing" ("released_at");--> statement-breakpoint
CREATE INDEX "card_printing_modal_idx" ON "card_printing" ("scryfall_id") WHERE ((COALESCE(("face_full_oracle_text")[1], '') || E'\n' || COALESCE(("face_full_oracle_text")[2], '') || E'\n' || COALESCE(("face_full_oracle_text")[3], '') || E'\n' || COALESCE(("face_full_oracle_text")[4], '') || E'\n' || COALESCE(("face_full_oracle_text")[5], '')) ~ '(^|\n)(•|\+ \{|(\{P\})+ —)');--> statement-breakpoint
CREATE INDEX "card_printing_edhrec_rank_idx" ON "card_printing" ("edhrec_rank") WHERE "edhrec_rank" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "card_printing_promo_types_idx" ON "card_printing" USING gin ("promo_types");--> statement-breakpoint
CREATE INDEX "card_printing_frame_effects_idx" ON "card_printing" USING gin ("frame_effects");--> statement-breakpoint
CREATE INDEX "card_printing_non_2015_frame_idx" ON "card_printing" ("frame") WHERE "frame" <> '2015';--> statement-breakpoint
CREATE INDEX "card_printing_variation_idx" ON "card_printing" ("scryfall_id") WHERE "variation";--> statement-breakpoint
CREATE INDEX "card_printing_oversized_idx" ON "card_printing" ("scryfall_id") WHERE "oversized";--> statement-breakpoint
CREATE INDEX "card_printing_textless_idx" ON "card_printing" ("scryfall_id") WHERE "textless";--> statement-breakpoint
CREATE INDEX "card_printing_game_changer_idx" ON "card_printing" ("scryfall_id") WHERE "game_changer";--> statement-breakpoint
CREATE INDEX "card_printing_reserved_idx" ON "card_printing" ("scryfall_id") WHERE "reserved";--> statement-breakpoint
CREATE INDEX "stock_line_in_stock_shop_price_idx" ON "stock_line" ("shop_price") WHERE "in_stock" AND "shop_price" IS NOT NULL;