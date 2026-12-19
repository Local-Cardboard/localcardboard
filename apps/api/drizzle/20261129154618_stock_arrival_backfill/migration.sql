-- Each shop's stock from each source written before decision 142, as that source's latest.
-- Every line of it took the stock's arrival time (decision 80). The digest is the one
-- writeShopStock works out (stockLinesDigest in src/db/stock.ts), here of the lines the
-- source still holds: one another source took over since is left out. A stock with no lines
-- left no row, so it gets none.
INSERT INTO "stock_arrival" ("shop_id", "source", "arrived_at", "lines_digest")
SELECT line."shop_id", line."source", max(line."updated_at"),
  encode(sha256(convert_to(coalesce(jsonb_agg(
    jsonb_build_array(line."scryfall_id", line."finish", line."condition", line."lang",
      line."quantity", line."in_stock", line."shop_price"::numeric(10, 2))
    ORDER BY line."scryfall_id", line."finish" COLLATE "C", line."condition" COLLATE "C",
      line."lang" COLLATE "C"
  )::text, '[]'), 'UTF8')), 'hex')
FROM "stock_line" AS line
GROUP BY line."shop_id", line."source";
