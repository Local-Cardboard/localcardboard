# Imports

The shop file loads by hand. Scryfall cards and tags and MTGJSON prices load nightly. Each source has its own transaction and run log row in `import_run`. The Oracle Tags and Art Tags files count as separate sources.

## Sub-features

- `import-shops` loads `data/shops.json`: added, updated and unchanged shops, and weekly events.
- `import-shops-losses` warns when a shop already in the database loses its hours, weekly events or listing, with a count and each shop's slug, and loads the file anyway.
- `import-shops-bad-file` refuses a shop file that fails its check, changes no shop, and logs a failed run.
- `import-check` reads a nightly source's real files through the run's own reader, with no database.
- `import-run-log` records source, status, counts, and peak memory for loads. A recorded failure includes the error.
- `import-unchanged` leaves a file no newer than the newest loaded unread, and logs the run as unchanged.

## How to get to it (user POV)

- Run `npm run import:shops`, or `npm run import:shops -- <file>` for another shop file.
- Run `npm run import:scryfall`, `import:prices` or `import:tags`, each with `-- --check`, `-- --force` or `-- --allow-missing`.

## Driving it with lcb-verify

Preconditions:

- `$V doctor` exits 0. The first recipe wants the baseline's 16 shops.

- **Shop file, nothing changed.** Run `$V run shops -- npm run -s import:shops`. It prints `import:shops: 0 added, 0 updated, 16 unchanged, 0 weekly events written` and a `peak memory` line. Exit code 0.
- **Run log.** Run `$V sql run-log "SELECT source, status, counts->>'unchanged' AS unchanged, finished_at FROM import_run ORDER BY id DESC LIMIT 1"`. One row: `shops`, `succeeded`, `16`, and a time within the last minute.
- **Shop file, one change.** Copy the file outside the repository and change one shop's phone: `sed '0,/"phone": "[^"]*"/s//"phone": "(918) 555-0100"/' data/shops.json > ~/lcb-verify/shops-changed.json`. Run `$V run shops-changed -- npm run -s import:shops -- ~/lcb-verify/shops-changed.json`. It prints `0 added, 1 updated, 15 unchanged` and `  updated <slug>`. Then `$V sql phone "SELECT slug, phone FROM shop WHERE phone = '(918) 555-0100'"` gives that one slug. Put the baseline back with `$V run shops-back -- npm run -s import:shops` (`1 updated`).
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

- **Unchanged file.** Only when the proof is about the freshness check: run `$V run tags -- npm run -s import:tags` twice on a copied database. The second run reports each file unchanged, and its `import_run` rows have status `unchanged`.

## Gotchas

- The nightly imports and `--check` call Scryfall or MTGJSON. Read `docs/agents/scryfall.md` first, read the usage comment at the top of `src/imports/<name>.ts`, and run each at most once per proof. `import:scryfall` downloads about 76 MB.
- Scryfall publishes new files about 10:00 and 22:00 UTC. A copied database loaded before then sees a newer file and loads it: that is a real load, not an unchanged run.
- `--check` proves the reader against today's files and nothing about what a run stores.
- `--allow-missing` lets a run past the safety brake. Never pass it to make a run succeed; a brake that stops a run is a result to report.
- A failed source rolls back its load. A failed row requires the command to write it before it exits. Argument errors and `--check` skip the run log.
- Keep scratch files such as a changed shop file outside the repository, and delete them after the run.
