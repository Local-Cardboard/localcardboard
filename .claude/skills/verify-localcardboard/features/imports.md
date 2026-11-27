# Imports

The shop file loads by hand. Scryfall cards and tags and MTGJSON prices load nightly. Each source has its own transaction and run log row in `import_run`. The Oracle Tags and Art Tags files count as separate sources.

## Sub-features

- `import-shops` loads `data/shops.json`: added, updated and unchanged shops, and weekly events.
- `import-shops-losses` warns when a shop already in the database loses its hours, weekly events or listing, with a count and each shop's slug, and loads the file anyway.
- `import-shops-bad-file` refuses a shop file that fails its check, changes no shop, and logs a failed run.
- `import-check` reads a nightly source's real files through the run's own reader, with no database.
- `import-load` loads a nightly source's file newer than the newest loaded: Scryfall's printings, sets and symbols, or MTGJSON's prices.
- `import-run-log` records source, status, counts, and peak memory for loads. A recorded failure includes the error.
- `import-unchanged` leaves a file no newer than the newest loaded unread, and logs the run as unchanged.
- `import-force` loads a nightly source's file even when it is no newer than the newest loaded (`--force`).
- `import-brake` stops a run that would take away too much at once, changing nothing, and `--allow-missing` lets one run past it.

## How to get to it (user POV)

- Run `npm run import:shops`, or `npm run import:shops -- <file>` for another shop file.
- Run `npm run import:scryfall`, `import:prices` or `import:tags`, each with `-- --check`, `-- --force` or `-- --allow-missing`.

## Driving it with lcb-verify

Preconditions:

- `$V doctor` exits 0. The first recipe wants the baseline's 16 shops.
- The nightly loads want a copied database whose last load is older than the source's newest file, as the development database's usually is.

- **Shop file, nothing changed.** Run `$V run shops -- npm run -s import:shops`. It prints `import:shops: 0 added, 0 updated, 16 unchanged, 0 weekly events written` and a `peak memory` line. Exit code 0.
- **Run log.** Run `$V sql run-log "SELECT source, status, counts->>'unchanged' AS unchanged, finished_at FROM import_run ORDER BY id DESC LIMIT 1"`. One row: `shops`, `succeeded`, `16`, and a time within the last minute.
- **Shop file, one change.** Copy the file outside the repository and change one shop's phone: `sed '0,/"phone": "[^"]*"/s//"phone": "(918) 555-0100"/' data/shops.json > ~/lcb-verify/shops-changed.json`. Run `$V run shops-changed -- npm run -s import:shops -- ~/lcb-verify/shops-changed.json`. It prints `0 added, 1 updated, 15 unchanged` and `  updated <slug>`. Then `$V sql phone "SELECT slug, phone FROM shop WHERE phone = '(918) 555-0100'"` gives that one slug. Put the baseline back with `$V run shops-back -- npm run -s import:shops` (`1 updated`).
- **Shop file, weekly events.** Copy the file outside the repository with the first shop's first weekly event moved to 19:00: `node -e 'const s = require("./data/shops.json"); s[0].weeklyEvents[0].startsAt = "19:00"; console.log(JSON.stringify(s, null, 2))' > ~/lcb-verify/shops-event.json`. Run `$V run shops-event -- npm run -s import:shops -- ~/lcb-verify/shops-event.json`. Exit code 0, `0 added, 1 updated, 15 unchanged, <n> weekly events written` and `  updated <slug>`, with n that shop's weekly events in the file (3 for `board-wipe-owasso` today), and no warning. `$V sql events "SELECT e.day_of_week, e.starts_at, e.name FROM shop_weekly_event e JOIN shop s ON s.id = e.shop_id WHERE s.slug = '<slug>' ORDER BY e.day_of_week, e.starts_at"` gives n rows, the first event at `19:00:00`. Put the baseline back with `$V run shops-back -- npm run -s import:shops` (`1 updated` and the same n weekly events written).
- **Shop file, losses.** Copy the file outside the repository without the first shop's hours, weekly events and listing, and without the second shop's weekly events: `node -e 'const s = require("./data/shops.json"); delete s[0].hours; delete s[0].weeklyEvents; s[0].listed = false; delete s[1].weeklyEvents; console.log(JSON.stringify(s, null, 2))' > ~/lcb-verify/shops-lost.json`. In today's file those shops are `board-wipe-owasso` and `brick-and-board-glenpool`. Run `$V run shops-lost -- npm run -s import:shops -- ~/lcb-verify/shops-lost.json`. Exit code 0. It prints `0 added, 2 updated, 14 unchanged` and an `updated` line for each of the two shops. On stderr it prints one warning per kind of loss, each with the count and the slugs:

  ```text
    warning: 1 shop lost hours: board-wipe-owasso
    warning: 2 shops lost weekly events: board-wipe-owasso, brick-and-board-glenpool
    warning: 1 shop lost its listing: board-wipe-owasso
  ```

  The file still loads. `$V sql lost-rows "SELECT slug, listed, hours IS NULL AS no_hours, (SELECT count(*) FROM shop_weekly_event e WHERE e.shop_id = shop.id) AS weekly_events FROM shop WHERE slug IN ('board-wipe-owasso', 'brick-and-board-glenpool') ORDER BY slug"` gives `board-wipe-owasso` unlisted with no hours and 0 weekly events, and `brick-and-board-glenpool` listed with its hours and 0 weekly events. `$V sql lost-log "SELECT status, counts->'lost' FROM import_run ORDER BY id DESC LIMIT 1"` gives `succeeded` and the same slugs. A player no longer finds the unlisted shop: `$V search 'shop:board-wipe-owasso bolt'` gives `0 cards` and `no shop matches "board-wipe-owasso"`. Put the baseline back with `$V run shops-back -- npm run -s import:shops` (`2 updated` and no warning).
- **Bad shop file.** Write a file that isn't a shop list: `echo '{"shops": "none"}' > ~/lcb-verify/shops-bad.json`. Run `$V run shops-bad -- npm run -s import:shops -- ~/lcb-verify/shops-bad.json`. Exit code 1 and `import:shops: the shop file is invalid:` with the reason on the next line. `$V sql shops-kept 'SELECT count(*) FROM shop'` is still 16, and the newest `import_run` row has status `failed` with the error.
- **First load.** On `$V launch --empty` (after `$V cleanup`), launch itself loads the shop file: `$V sql first-load "SELECT status, counts->'added' FROM import_run WHERE source = 'shops'"` gives `succeeded` and 16 slugs.
- **Check, no database.** Run `$V sql runs-before 'SELECT max(id), count(*) FROM import_run'`. Run each check once and expect exit 0 and a summary of what it read. Read the same query after each check and compare both values with the baseline.

  ```sh
  $V run tags-check -- env -u DATABASE_URL npm run -s import:tags -- --check
  $V run scryfall-check -- env -u DATABASE_URL npm run -s import:scryfall -- --check
  $V run prices-check -- env -u DATABASE_URL npm run -s import:prices -- --check
  ```

- **Scryfall load.** On a copied database, read when Scryfall last loaded: `$V sql scryfall-before "SELECT (SELECT count(*) FROM card_printing) AS printings, (SELECT max(file_updated_at) FROM import_run WHERE source = 'scryfall' AND status = 'succeeded') AS newest_loaded"`. The import compares that newest loaded file's date with Scryfall's newest card file, so a date before Scryfall's last publication makes the run a load. Run `$V run scryfall -- npm run -s import:scryfall`. Exit code 0, `import:scryfall: succeeded, <card file URL>`, a `printings`, `sets` and `symbols` line each giving added, changed, marked missing and came back, then `types`, `keywords`, `digital`, the lines read and skipped, and `peak memory`. `$V sql scryfall-log "SELECT status, counts->'printings' AS printings, file_uri FROM import_run WHERE source = 'scryfall' ORDER BY id DESC LIMIT 1"` gives `succeeded`, the same printings counts, and the same file. The printings count is the one before plus `added`. A player finds an added printing: read one with `$V sql added "SELECT name, set_code, collector_number FROM card_printing WHERE created_at > now() - interval '10 minutes' AND NOT content_warning ORDER BY name LIMIT 1"`, then `$V search '!"<name>" include:unstocked unique:prints'` lists its set and number.
- **Unchanged card file.** Run `$V run scryfall-again -- npm run -s import:scryfall` after the load. It takes seconds and prints `import:scryfall: unchanged, <the same URL>` and a `printings` line giving `card file unchanged; left alone`, while sets and symbols are still merged. Its `import_run` row has status `unchanged`. For the tag files, only when the proof is about the freshness check, run `$V run tags -- npm run -s import:tags` twice on a copied database: the second run reports each file unchanged, and its `import_run` rows have status `unchanged`.
- **Safety brake.** After the Scryfall load, so the run downloads no card file, add 20 sets Scryfall doesn't have: `$V sql brake-sets "INSERT INTO card_set (data) SELECT jsonb_build_object('id', gen_random_uuid(), 'code', 'zz' || n, 'name', 'Brake test ' || n, 'set_type', 'memorabilia', 'icon_svg_uri', 'https://example.invalid/zz.svg') FROM generate_series(1, 20) AS n"`. Run `$V run scryfall-brake -- npm run -s import:scryfall`. Exit code 1 and `import:scryfall: safety brake: 20 of <n> sets (<p>%) would go, so nothing was changed. If the drop is real, rerun with --allow-missing.` `$V sql brake-log "SELECT status, counts->'brakeStopped' AS stopped, error FROM import_run WHERE source = 'scryfall' ORDER BY id DESC LIMIT 1"` gives `failed`, the sets share, and the same message. `$V sql brake-kept "SELECT count(*) FROM card_set WHERE name LIKE 'Brake test %' AND missing_since IS NULL"` is still 20. To stop here, put the baseline back with `$V sql brake-back "DELETE FROM card_set WHERE name LIKE 'Brake test %'"`.
- **Past the brake.** Run `$V run scryfall-allow -- npm run -s import:scryfall -- --allow-missing`. Exit code 0, a `sets` line giving `0 added, 0 changed, 20 marked missing, 0 came back`, and on stderr `warning: --allow-missing let 20 of <n> sets (<p>%) go`. The newest `import_run` row's `counts->'brakeOverridden'` holds the same share, and `$V sql brake-gone "SELECT count(*) FROM card_set WHERE name LIKE 'Brake test %' AND missing_since IS NOT NULL"` is 20. Put the baseline back with `$V sql brake-back "DELETE FROM card_set WHERE name LIKE 'Brake test %'"` (`DELETE 20`).
- **Price load.** On a copied database, read the prices and the newest build loaded first: `$V sql prices-before "SELECT (SELECT count(*) FROM card_price) AS prices, (SELECT max(file_updated_at) FROM import_run WHERE source = 'mtgjson' AND status = 'succeeded') AS newest_loaded"`. The import compares that date with MTGJSON's last nightly build, so an older one makes the run a load. Run `$V run prices -- npm run -s import:prices`. Exit code 0, `import:prices: succeeded, MTGJSON build <date>`, a `prices` line giving `<a> added, <c> changed, <r> re-dated, <k> kept from before`, a `skipped` line, an `odd` line, and `peak memory`. `$V sql prices-after 'SELECT count(*), max(price_date) FROM card_price'` gives the count before plus a, and the build's date. `$V sql prices-log "SELECT status, counts->>'tcgplayerRows' AS tcgplayer_rows FROM import_run WHERE source = 'mtgjson' ORDER BY id DESC LIMIT 1"` gives `succeeded`. A player finds a printing that just got its first price by its price: read one with `$V sql priced "SELECT p.name, p.set_code, p.collector_number FROM card_price c JOIN card_printing p ON p.scryfall_id = c.scryfall_id WHERE c.created_at > now() - interval '10 minutes' AND c.finish = 'nonfoil' AND NOT p.content_warning AND p.missing_since IS NULL ORDER BY p.name LIMIT 1"`. Then `$V search '!"<name>" e:<set> cn:<number> usd>0 include:unstocked'` gives `1 card`, and the same search with `usd=0` gives `0 cards`.
- **Forced load.** Run `$V run prices-again -- npm run -s import:prices` after the load: `import:prices: unchanged, MTGJSON build <date>`, with an `unchanged` row. Then `$V run prices-force -- npm run -s import:prices -- --force`: exit code 0, `import:prices: succeeded, MTGJSON build <the same date>` and a `prices` line giving `0 added, 0 changed, 0 re-dated, <k> kept from before`, with a `succeeded` row. `--force` works the same way on `import:scryfall` and `import:tags`, which download more (76 MB, and 19 MB for both tag files).

## Gotchas

- The nightly imports and `--check` call Scryfall or MTGJSON. Read `docs/agents/scryfall.md` first, read the usage comment at the top of `src/imports/<name>.ts`, and run each at most once per proof. `import:scryfall` downloads about 76 MB.
- Scryfall publishes new files about 10:00 and 22:00 UTC. A copied database loaded before then sees a newer file and loads it: that is a real load, not an unchanged run.
- `--check` proves the reader against today's files and nothing about what a run stores.
- `--allow-missing` lets a run past the safety brake. Never pass it to make a run succeed; a brake that stops a run is a result to report. The brake recipe passes it only for the 20 sets it added itself.
- A Scryfall load on a copy weeks older than Scryfall's file changes most printings and took 4 minutes on Nov 27, 2026, against seconds for an unchanged card file. A price load takes about 8 seconds.
- The loads write to the run's database. Each recipe's later step reads what the earlier one stored, so run them in the order given, or `$V cleanup` and launch again for a fresh copy.
- A failed source rolls back its load. A failed row requires the command to write it before it exits. Argument errors and `--check` skip the run log.
- Keep scratch files such as a changed shop file outside the repository, and delete them after the run.
