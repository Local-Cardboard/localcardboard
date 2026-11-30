# Stock and the search area

Search shows each shop with a copy that fits the search and its lowest shop price when it has one. By default it leaves out cards no shop has. A search area keeps only shops within the given distance and lists them nearest first.

## Sub-features

- `stock-shops` lists the shops that have a card, each with its lowest shop price.
- `stock-only` leaves out cards no shop has and counts them; `include:unstocked` shows them as `not in stock`.
- `stock-area` keeps shops inside the area, shows miles, and sorts nearest first.
- `stock-shop-word` narrows to a shop with `shop:`, by slug or part of its name.
- `stock-price` narrows by shop price and sorts by the lowest fitting shop price.
- `stock-made-up` fills a development database with made-up stock, and refuses any other database.

## How to get to it (user POV)

- Run `npm run search -- '<search>'` and read the shops on each card's line.
- Run `npm run search -- --place <latitude>,<longitude> --miles <n> '<search>'` for a search area.
- Run `npm run dev-stock` to replace the made-up stock.

## Driving it with lcb-verify

Preconditions:

- `$V doctor` exits 0 with stock lines above 0 and 16 shops.

- **Shops on a card.** Run `$V search 'name:/^Lightning Bolt$/'`. Expect a Lightning Bolt line listing shops in slug order. A shop without a shop price has only its slug.
- **Stored stock agrees.** Run `$V sql bolt-stock "SELECT s.slug, min(l.shop_price) FROM stock_line l JOIN shop s ON s.id = l.shop_id JOIN card_printing p ON p.scryfall_id = l.scryfall_id WHERE p.name = 'Lightning Bolt' AND NOT p.content_warning AND p.missing_since IS NULL AND l.in_stock AND s.listed GROUP BY s.slug ORDER BY s.slug"`. Compare the slugs and shop prices with the Lightning Bolt line. A null minimum means the line only lists the shop's slug.
- **In stock only.** Run `$V search bolt`, then `$V search 'bolt include:unstocked'`. Read M from the first run's `more no shop has` line, or use zero if the line is absent. The second run's total is the first's plus M. Across its pages, M lines end with `not in stock`.
- **Search area.** Run `$V search --place 36.154,-95.9928 --miles 10 bolt`. Each shop entry ends with `<n.n> mi` at most 10.0. Within a card line, distances stay the same or rise. Repeat with `--miles 1`. Any drop in the total equals the rise in the `more no shop has` count.
- **Area needs both.** Run `$V search --place 36.154,-95.9928 bolt` and `$V search --miles 10 bolt`. Both exit 1, with `search: --place needs --miles` and `search: --miles needs --place`, respectively.
- **Place off the earth.** Run `$V search --place 999,999 --miles 10 bolt`, then `$V search --place , --miles 10 bolt`. Each exits 1. The error starts with `search: --place takes a latitude from -90 to 90 and a longitude from -180 to 180`. Expect no card lines or PostGIS notice.
- **Distance out of range.** Run `$V search --place 36.154,-95.9928 --miles 0 bolt`. Repeat with `--miles 1e308`, a distance too large to convert to metres. Each exits 1 with `search: --miles takes a distance above 0, not <value>` and no card lines.
- **Shop outside the area.** Run `$V search --place 36.154,-95.9928 --miles 1 'shop:"board wipe" bolt'`. Expect zero cards and a `Matches nothing:` warning that gives Board Wipe's distance.
- **One shop.** Pick a slug from a shop the `bolt` search lists. Run `$V search 'shop:<slug> bolt'`. Expect at least one card line, and every line lists only that shop.
- **Shop price.** Run `$V search 'bolt shopprice<1 order:shopprice'`. Every listed shop price is below $1. Compare the lowest shop price on each card line with the next card's lowest shop price. The minimum stays the same or rises.
- **Made-up stock.** Read the stock first: `$V sql flag-before 'SELECT count(*), max(updated_at) FROM stock_line'`. Run `$V run dev-stock-flag -- npm run -s dev-stock -- --help`. It exits 1 with `dev-stock: Unknown option '--help'`. Then `$V sql flag-after 'SELECT count(*), max(updated_at) FROM stock_line'` gives the same count and time as `flag-before`. A run that wrote would keep the count but move the time. A moved time fails the step. Then run `$V run dev-stock -- npm run -s dev-stock`. It prints `dev-stock: N made-up stock lines written`. Then `$V sql stock-count "SELECT count(*), count(DISTINCT shop_id), max(updated_at) FROM stock_line WHERE source = 'made-up'"` gives N, 16, and a time later than `flag-after`'s, and `$V search bolt` still lists shops.
- **Refuses another database.** Read the stock first: `$V sql stock-before 'SELECT count(*), max(updated_at) FROM stock_line'`. Take the label off the run's database: `$V sql unlabel "COMMENT ON DATABASE <database> IS NULL"`, with the database name `$V doctor` prints (`lcb_verify_…`). Run `$V run dev-stock-refused -- npm run -s dev-stock`. Exit code 1, a message that the database isn't labelled a development one, and `$V sql stock-after 'SELECT count(*), max(updated_at) FROM stock_line'` gives the same count and time as `stock-before`. A run that wrote would keep the count but move the time. Put the label back with `$V sql relabel "COMMENT ON DATABASE <database> IS 'development'"`.
- **Refuses a database over the network.** Read the stock first: `$V sql tcp-before 'SELECT count(*), max(updated_at) FROM stock_line'`. Point the command at the run's own labelled database by address instead of the local socket: `$V run dev-stock-tcp -- env DATABASE_URL=postgresql://127.0.0.1/<database> npm run -s dev-stock`, with the name `$V doctor` prints. Exit code 1 and `dev-stock: made-up stock goes only into a database on this machine's local socket`. `$V sql tcp-after 'SELECT count(*), max(updated_at) FROM stock_line'` gives the same count and time as `tcp-before`.

## Gotchas

- Each `dev-stock` run replaces made-up stock. With the same printings, shops, and market prices it gives the same shops, quantities, and shop prices.
- Real stock doesn't exist yet (M4). The made-up stock is written through the same stock module, so it proves how stock is read and shown, not how a shop's file is matched to printings.
- `--place 36.154,-95.9928` is downtown Tulsa. With `--miles 3` it can hold no shop that stocks a given card: `0 cards` with a `more no shop has` line is correct there.
- An unlisted shop never counts. If a recipe unlists one, list it again or launch again.
- `shop:` with a name matching no shop gives `Matches nothing:`, not an error.
