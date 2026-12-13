ALTER INDEX "card_printing_exact_names_idx" SET (fastupdate = off);--> statement-breakpoint
SELECT gin_clean_pending_list('card_printing_exact_names_idx'::regclass);
