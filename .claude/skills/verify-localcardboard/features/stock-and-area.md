# Stock and the search area

The product is the local stock: a search shows, for each card, the shops that have it and each shop's lowest price, and by default leaves out cards no shop has. A search area (a place and a distance in miles) keeps only shops inside it and adds each shop's distance, nearest first.

## Sub-features

- `stock-shops` lists the shops that have a card, each with its lowest shop price.
- `stock-only` leaves out cards no shop has and counts them; `include:unstocked` shows them as `not in stock`.
- `stock-area` keeps shops inside the area, shows miles, and sorts nearest first.
- `stock-shop-word` narrows to a shop with `shop:`, by slug or part of its name.
- `stock-made-up` fills a development database with made-up stock, and refuses any other database.

## How to get to it (user POV)

- Run `npm run search -- '<search>'` and read the shops on each card's line.
- Run `npm run search -- --place <latitude>,<longitude> --miles <n> '<search>'` for a search area.
- Run `npm run dev-stock` to replace the made-up stock.

## Driving it with lcb-verify

Preconditions:

- `$V doctor` exits 0 with stock lines above 0 and 16 shops.

- **Shops on a card.** Run `$V search '!"Lightning Bolt"'`. The `Lightning Bolt` line ends with one or more `<slug> $<price>` entries, separated by commas, in slug order.
- **Stored stock agrees.** Read what is stored for the same card. Run `$V sql bolt-stock "SELECT s.slug, min(l.shop_price) FROM stock_line l JOIN shop s ON s.id = l.shop_id JOIN card_printing p ON p.scryfall_id = l.scryfall_id WHERE p.name = 'Lightning Bolt' AND l.in_stock AND s.listed GROUP BY s.slug ORDER BY s.slug"`. Every slug on the card's line is in these rows. The search line may show fewer shops or a higher lowest price for one: it leaves out printings that aren't shown (content warnings, missing printings).
- **In stock only.** Run `$V search bolt`, then `$V search 'bolt include:unstocked'`. The first prints `M more no shop has; add include:unstocked to see them`; the second's total is the first's plus M, and M of its lines end with `not in stock`.
- **Search area.** Run `$V search --place 36.154,-95.9928 --miles 10 bolt`. Each shop entry ends with `<n.n> mi`, every distance is at most 10.0, and within a line distances rise. Then run it with `--miles 1`: the total falls and the `more no shop has` count rises by the same amount.
- **Area needs both.** Run `$V search --place 36.154,-95.9928 bolt`. Exit code 1 and `search: --place needs --miles`.
- **One shop.** Read a slug with `$V sql shops 'SELECT slug, name FROM shop ORDER BY slug'`, then run `$V search 'shop:<slug> bolt'`. Every card line lists that shop and no other.
- **Made-up stock.** Run `$V run dev-stock -- npm run -s dev-stock`. It prints `dev-stock: N made-up stock lines written`. Then `$V sql stock-count "SELECT count(*), count(DISTINCT shop_id) FROM stock_line WHERE source = 'made-up'"` gives N and 16, and `$V search bolt` still lists shops.
- **Refuses another database.** Take the label off the run's database: `$V sql unlabel "COMMENT ON DATABASE <database> IS NULL"`, with the database name `$V doctor` prints (`lcb_verify_…`). Run `$V run dev-stock-refused -- npm run -s dev-stock`. Exit code 1, a message that the database isn't labelled a development one, and `$V sql stock-after 'SELECT count(*) FROM stock_line'` is unchanged. Put the label back with `$V sql relabel "COMMENT ON DATABASE <database> IS 'development'"`.

## Gotchas

- Made-up stock is random and replaced whole by each `dev-stock` run: shops and prices on a card change. Read them back in the same run; never compare with an earlier run's output.
- Real stock doesn't exist yet (M4). The made-up stock is written through the same stock module, so it proves how stock is read and shown, not how a shop's file is matched to printings.
- `--place 36.154,-95.9928` is downtown Tulsa. With `--miles 3` it can hold no shop that stocks a given card: `0 cards` with a `more no shop has` line is correct there.
- An unlisted shop never counts. If a recipe unlists one, list it again or launch again.
- `shop:` with a name matching no shop gives `Matches nothing:`, not an error.
