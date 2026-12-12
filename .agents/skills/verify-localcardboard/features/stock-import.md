# Stock import

A player sees a shop's stock as the shop's latest stock arrival gave it. `npm run import:stock -- <shop slug> <file>` loads one shop's stock arrival from a JSON file of stock lines. The file's modified time is when the stock arrived, and every line the file lists shows that time as last updated. A line the file leaves out is gone, so a search for that card no longer lists the shop.

## Sub-features

- `stock-load` loads a file for a stored shop, exits 0 and records one succeeded import run for `stock:<slug>` whose `file_updated_at` is the file's modified time.
- `stock-dated` puts the file's modified time on every listed line's `updated_at` and on the shop's `stock_arrival.arrived_at`.
- `stock-left-out` removes a line a newer file leaves out.
- `stock-unchanged` logs a file no newer than the last one loaded as `unchanged`, exits 0 and changes no line.
- `stock-stale` refuses an older file given with `--force`: exit 1, a failed run that names the later arrival time, and no line changed.
- `stock-future` refuses a file modified in the future: exit 1, a failed run that says so, and no line changed.

## How to get to it (user POV)

- Run `npm run import:stock -- <shop slug> <file>`, with `--force` to skip the test against the last file loaded.
- See the result in a search for a card the shop stocks.

## Driving it with lcb-verify

Preconditions:

- `$V launch`, and `$V doctor` exits 0. The daemon is not needed: Postgres answers the searches.
- The run's database holds made-up stock from the source `made-up`. The first file takes over only the lines it lists.
- Use one shop with a slug from `$V sql shops "SELECT slug FROM shop ORDER BY slug"`. The steps call it `<slug>`.

- **Pick a card.** Run `$V sql one-shop "SELECT p.name FROM stock_line l JOIN card_printing p USING (scryfall_id) GROUP BY p.name HAVING count(DISTINCT l.shop_id) = 1 AND min(l.shop_id) = (SELECT id FROM shop WHERE slug = '<slug>') LIMIT 1"`. The steps call it `<card>`.
- **Dump the list.** Run `eval "$($V env)"`, then `psql "$DATABASE_URL" -At -c "SELECT json_agg(json_build_object('scryfallId', l.scryfall_id, 'finish', l.finish, 'condition', l.condition, 'lang', l.lang, 'shopPrice', l.shop_price::text, 'quantity', l.quantity)) FROM stock_line l JOIN card_printing p USING (scryfall_id) WHERE l.shop_id = (SELECT id FROM shop WHERE slug = '<slug>')" > <run folder>/all.json`. Run it again with `AND p.name <> '<card>'` added, into `<run folder>/without.json`. Then `touch -d '-1 minute' <run folder>/all.json`, so `without.json` is the newer file.
- **Load the whole list.** Run `$V run stock-all -- npm run -s import:stock -- <slug> <run folder>/all.json`. Expect exit 0 and `N of N stock lines written`.
- **Load it without the card.** Run `$V run stock-without -- npm run -s import:stock -- <slug> <run folder>/without.json`. Expect exit 0.
- **Read the runs.** Run `$V sql runs "SELECT status, file_updated_at, counts, error FROM import_run WHERE source = 'stock:<slug>' ORDER BY id"`. Expect two succeeded runs whose `file_updated_at` match `stat -c %y` of the two files, to the millisecond.
- **Read the lines.** `<card>` has no line at the shop. Every kept line's `updated_at` and the shop's `stock_arrival.arrived_at` for source `import-stock` equal `without.json`'s modified time.
- **Search.** Run `$V search '!"<card>"'`. Expect the shop not listed.
- **Unchanged.** Load `without.json` again. Expect exit 0, `is no newer than the last file loaded`, and a run logged `unchanged`.
- **Stale.** Load `all.json` again with `--force`. Expect exit 1 and a failed run that names the later arrival time.
- **Future.** Run `touch -d '+1 hour' <run folder>/without.json` and load it. Expect exit 1 and a failed run that says the time is in the future.
- After each of the last three, `$V sql` shows the shop's lines and `updated_at` as they were.

## Gotchas

- A file no newer than the last one loaded is never read. Touch it to load it as a new arrival. `--force` cannot load an older one.
- `cp` without `-p` gives the copy a new modified time, which becomes the lines' last updated.
- The command applies what it is handed. It has no stock brake and no price check yet, so never load a real shop's file with it.
- A run writes stock. Run `$V cleanup` and launch again for a run with only made-up stock.
- A Postgres-only run prints no publication line. With a daemon, check the publication result after a load. If publication fails, stock stays committed. Postgres answers searches unless fallback is off.
- If the previous generation still matches and only stock or shops changed, retry the same file. For a held full build, [publish in a quiet window](../../../../docs/agents/database.md#publish-pending-imports).
