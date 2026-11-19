# Imports

The data arrives through import commands: the shop file by hand, and Scryfall's cards and tags and MTGJSON's prices nightly. Each run loads all of its file or nothing, prints what it did and its peak memory, and logs one row in the run log (`import_run`), failed and skipped runs included.

## Sub-features

- `import-shops` loads `data/shops.json`: added, updated and unchanged shops, and weekly events.
- `import-shops-bad-file` refuses a shop file that fails its check, changes no shop, and logs a failed run.
- `import-check` reads a nightly source's real files through the run's own reader, with no database.
- `import-run-log` records every run with its source, status, counts and peak memory.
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
- **Bad shop file.** Write a file that isn't a shop list: `echo '{"shops": "none"}' > ~/lcb-verify/shops-bad.json`. Run `$V run shops-bad -- npm run -s import:shops -- ~/lcb-verify/shops-bad.json`. Exit code 1 and `import:shops: the shop file is invalid:` with the reason on the next line. `$V sql shops-kept 'SELECT count(*) FROM shop'` is still 16, and the newest `import_run` row has status `failed` with the error.
- **First load.** On `$V launch --empty` (after `$V cleanup`), launch itself loads the shop file: `$V sql first-load "SELECT status, counts->'added' FROM import_run WHERE source = 'shops'"` gives `succeeded` and 16 slugs.
- **Check, no database.** Run `$V run tags-check -- npm run -s import:tags -- --check`. Exit code 0 and what it read of each tag file. `$V sql no-new-run "SELECT count(*) FROM import_run WHERE finished_at > now() - interval '5 minutes' AND source LIKE 'scryfall-%tags'"` gives 0: the check logged no run. It downloads about 19 MB from Scryfall: at most once per proof.
- **Unchanged file.** Only when the proof is about the freshness check: run `$V run tags -- npm run -s import:tags` twice on a copied database. The second run reports each file unchanged, and its `import_run` rows have status `unchanged`.

## Gotchas

- The nightly imports and `--check` call Scryfall or MTGJSON. Read `docs/agents/scryfall.md` first, read the usage comment at the top of `src/imports/<name>.ts`, and run each at most once per proof. `import:scryfall` downloads about 76 MB.
- Scryfall publishes new files about 10:00 and 22:00 UTC. A copied database loaded before then sees a newer file and loads it: that is a real load, not an unchanged run.
- `--check` proves the reader against today's files and nothing about what a run stores.
- `--allow-missing` lets a run past the safety brake. Never pass it to make a run succeed; a brake that stops a run is a result to report.
- An import needs one connection for its whole run. A run that dies mid-way leaves nothing behind but its failed row.
- Keep scratch files such as a changed shop file outside the repository, and delete them after the run.
