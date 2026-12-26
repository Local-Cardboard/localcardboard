# Database and imports

Read the command's usage in [apps/api/src/imports](../../apps/api/src/imports/) and its test before editing. Keep usage and exceptions current beside the code. Never label a live database as development.

Make a database with `createdb --template=template0 --locale=C.UTF-8`. [`db:migrate`](../../apps/api/src/db/migrate.ts) refuses one whose locale is `C`, as `lower()` there changes only A to Z and names in other alphabets couldn't be found.

## Cards, tags and market prices

Check the [data terms](data-sources.md) and [Scryfall 429 rule](data-sources.md#scryfall-and-mtgjson) before changing or running imports. `--check` downloads and reads files without a database. It cannot compare against earlier runs or stored rows, exercise safety brakes, save or publish.

- [Cards](../../apps/api/src/imports/scryfall.ts) can still [refresh sets and types](../../apps/api/src/lib/scryfall/import.ts) on an `unchanged` run. Set or type changes need a full build. When the set list gives a set a new code before the card file does, the set's printings take the new code that night. When the card file is unchanged, `import_run.counts.setCodesUpdated` counts them.
- [Tags](../../apps/api/src/imports/tags.ts) commit per file. Inspect both runs in `import_run` on exit 1. One file can succeed and publish even if the other fails.
- [Rulings](../../apps/api/src/imports/rulings.ts) are stored by oracle ID, including cards with no printing here. A card with an odd line keeps its stored rulings unchanged, or has none if none were stored, until a file has all its lines in order. Search doesn't read rulings, so they need no build.
- [Set symbols](../../apps/api/src/imports/set-symbols.ts) come after cards. Each one we lack is its own request, so the first run takes about six minutes. A run stops after ten problems, and the next asks for symbols that haven't failed first. The import has no `--check` and removes nothing. Search doesn't read symbols, so they need no build.
- Every card details request reads `card_rulings` and `set_symbol`. If the API's role doesn't own the tables, grant it `SELECT` on both after migrating and before updating the API. Without the grant, card details answer 500. The role that runs the imports needs `SELECT, INSERT, UPDATE, DELETE` on `card_rulings` and `SELECT, INSERT, UPDATE` on `set_symbol`.
- [Market prices](../../apps/api/src/imports/prices.ts) keep the last known price and date when a value disappears. A date change alone can require a full build. When a printing loses a finish, keep its stored price but leave it out of every market price a player sees, filters by or sorts by until the finish returns. Shop prices don't change ([LCB-360](https://linear.app/local-cardboard/issue/LCB-360)).
- Import prices after cards. When a card import adds a printing or a finish after the newest build has loaded, the next price run reads that build again, about 35 MB. It does so until one run succeeds, then not again until another card import adds something. `import_run.counts.readAgain` marks these runs.

Only [reversible cards](../../apps/api/src/lib/scryfall/shapes.ts) may lack a top-level oracle ID. In that case the [printing](../../apps/api/src/db/schema.ts) takes the ID shared by both faces if they agree. Keep missing printings and those with content warnings so stock can still refer to them.

Identify [hidden tags](../../apps/api/src/lib/hidden-tag-file.ts) by stable ID because names can change.

Inspect `import_run.counts` for odd records, partial counts on failure and `brakeStopped`. A printing or tag with a field [too long to index](../../apps/api/src/lib/scryfall/shapes.ts) is an odd record. A malformed printing, tag or ruling without a usable ID can look like a removal. Invalid file formats can fail immediately.

A file dated over a day ahead fails, even with `--force`, as loading it would keep every later file out until that date. Market prices an older version stored from such a file still never change, and the run doesn't say so. Count them with `SELECT count(*) FROM card_price WHERE price_date > current_date + 1`. To repair them, set their `price_date` to a day before the newest build and run `import:prices -- --force`.

`--force` skips only the comparison with the newest successful file date. Use `--allow-missing` only after a person verifies every loss. It overrides the [brakes](../../apps/api/src/lib/safety-brake.ts) below. Validation and odd record limits still apply.

| Import | When the brake stops the save |
| --- | --- |
| Cards | At least 5 and over 1% of present printings or sets would become missing, measured separately |
| Tags | Over 5% of stored tags or taggings of that kind would go, even if others replace them |
| Rulings | Over 5% of cards would lose all their rulings, or the file holds over 5% fewer rulings than are stored |
| Prices | TCGplayer row count drops over 5% from the last success, or at least 10 and over 1% of current rows link to no printing, even on a first load |

## Shops and stock

Hide a shop by setting `listed` to `false`. Never delete it. Omitting the shop leaves it alone. Read the [shop import warnings](data-sources.md#shops-and-images).

Before [loading stock](../../apps/api/src/imports/stock.ts), confirm the shop, printing matches and completeness. Preserve the genuine arrival time with `cp -p`. A plain copy or a timestamp change can make old stock look fresh and displace another source. The file's modified time, truncated to milliseconds, dates the arrival and each listing for which this file wins, even at the same quantity and price. To replace a file an import may be reading, copy the new one beside it under another name with `cp -p`, then `mv` it into place. `cp -p` sets the time last, so an import that reads a finished copy just before then stores the time of the copy, and the genuine file can't replace it. If the file is written over while the import reads it, the run fails and changes nothing. Import it again.

- Each delivery replaces one shop's list from one source. The same source can repeat a list at the same arrival time only if its listings are unchanged. All files for a slug use `import-stock`, regardless of filename. `stock:<slug>` identifies the import log and date check.
- If sources report the same [listing](../../GLOSSARY.md#stock), the latest report wins. Ties go to the first source in byte order. Never add counts. A valid delivery can update fewer listings than it contains.
- The import keeps listings for missing printings and those with a content warning. It warns when it writes any of them and records the count in `import_run.counts.notShown`. Players see none of those listings while the printings are hidden.
- Omitting a listing withdraws it only if that source still owns it. Withdrawal never restores an earlier report. Compare a [late report](../../apps/api/test/stock.test.ts) with the last time a source reported that listing, even after withdrawal. An accepted `[]` withdraws all remaining listings from that source. A first empty list counts as a report.
- The [file parser](../../apps/api/src/lib/stock-file.ts) requires either a quantity or an in-stock flag. The [writer](../../apps/api/src/db/stock.ts) checks stored printing IDs, duplicate listings, finish, condition, language, counts and shop price format and range. One invalid line fails the file. A valid price can still be far above market. Stop and check unexpected drops or empty lists yourself. There is no withdrawal brake.

## Deck submission IDs

`deck_submission` remembers which [deck submissions](../api/README.md#identify-a-deck-submission) already started. Each row holds a random ID, `claimed_at` and `recovered_at`. Never add a deck, digest, reply or client address.

- **Retention.** An ID counts as used for 24 hours after its first claim. The API deletes expired rows every ten minutes while any row is left, and logs `Expired deck submissions can't be deleted` with Postgres's error code when it can't. A restarted API starts deleting again at its next check with an ID, so on an idle site rows can stay longer.
- **Copies on disk.** Each claim, recovery and delete is in the write-ahead log until Postgres recycles that segment, normally within a few checkpoints. An archive or replication slot keeps it longer. Backups and dumps hold the rows present when they were made, for as long as you keep the backup. To leave them out of a dump, use `pg_dump --exclude-table-data=deck_submission`. Rows restored after 24 hours count as expired.
- **Restores.** A restored database has forgotten IDs claimed since the backup. A late copy of one can start again.
- **Postgres logs.** Queries send IDs as parameters. Statement or slow query logging would write them to the log, so keep both off or set `log_parameter_max_length = 0`.
- **Durability.** A claim turns `synchronous_commit` on for itself. Keep `fsync` on.

**Rollout.** Migrate, then update every API process, then the website. If the API's role doesn't own the tables, grant it `SELECT, INSERT, UPDATE, DELETE` on `deck_submission` first. Before the migration or without the grant, a new API answers deck checks that carry an ID with 503 `unavailable`. IDs protect across processes only once all of them support IDs.

**Rollback.** Go back in the reverse order. An older API ignores the headers and shares identical posts for two seconds in one process, as before. It leaves the table alone and deletes nothing from it. Once no newer API is running, empty it with `TRUNCATE deck_submission`. Leave the table and its migration in place.

## Refresh search after an import

A [run](../../apps/api/src/db/import-run.ts) commits its data, log and any search revision together. If any run succeeds or reports `unchanged`, the command attempts [publication](../../apps/api/src/db/publish-search.ts) when configured.

If the connection ends during commit, the importer checks the run's ID on a new connection. If it says the file may have been saved, check `import_run` before retrying. A publication error exits 1 after commit. A stop after commit can also leave work pending. Look for a non-null `import_run.search_revision` with no `published_at`.

- **Postgres alone** — Leave `LCB_SEARCH_SOCKET` and `LCB_SEARCH_SNAPSHOT` unset. Postgres sees commits directly. Revisions can stay unpublished even on exit 0.
- **Daemon** — Use the API server's database and primary socket. Give importers both settings above, with the absolute path to the permanent snapshot. Setting only one fails publication after commit. Use the daemon owner's operating system account, a built `lcb-search` and `flock`. Only the owner can reload a reader.
- **[Standby](server.md#check-the-search-standby)** — Give the API server, importers and publisher the same primary and `LCB_SEARCH_STANDBY_SOCKET` settings. Both readers use one permanent file. Run one publisher with only sockets it owns. Keep `--socket` on the primary even when down. The standby can take over publication only when it and the checked file match the recorded generation.

Changes to shops or stock alone publish automatically when the reader and file match the confirmed generation. After a failure, fix the paths or start the reader. If the generations still match, replay the file without `--force`. Even an unchanged run can publish pending stock.

The first publication and any unverified snapshot need a full build. So do pending changes to printings, sets, types, keywords, digital print counts, tags or market prices. Imports hold it by default to protect deck checks under load. A hold exits 1 after commit and survives ordinary replay. In a quiet window run the publisher below or set `LCB_SEARCH_FULL_BUILD=allow` for one import.

On the live server a [timer](server.md#the-live-services) publishes at 4:30 am America/Chicago, including builds that imports held. Neither that server nor a nightly import schedule exists yet. [Nightly CI](../../.github/workflows/nightly.yml) only loads cards for tests.

### Publish pending imports

Stop older publishers and migrate before starting the new API server. An old publisher advancing only the revision clears the generation and leaves search stale. Check grants after migration.

- Column-level `INSERT` on `import_run` must include `search_revision` and `published_at`, even to log failures. Table-level `INSERT` covers both. Importers also need `SELECT` on `id` to identify each run.
- The publishing role needs to read both columns and update `published_at`. The [trigger](../../apps/api/drizzle/20261212050803_import_publication/migration.sql) dates each covered import once. If it fails, restore access and retry. The revision stays pending.

Publish once in a quiet window to confirm the generation. `--socket` must match `LCB_SEARCH_SOCKET`. If set, `LCB_SEARCH_SNAPSHOT` must match `--out`. Automatic publication waits for another publisher. A competing manual publisher fails.

```sh
npm run searchd:publish -- --out "$LCB_SEARCH_SNAPSHOT" --socket "$LCB_SEARCH_SOCKET"
```

On a [verification copy](../../.agents/skills/verify-localcardboard/SKILL.md) with a daemon, use the run's paths.

```sh
V=apps/api/src/tools/lcb-verify.sh
RUN=$($V doctor | sed -n 's/^run folder //p')
$V run publish -- npm run -s searchd:publish -- --out "$RUN/search.lcb-snap.bin" --socket "$RUN/search.sock"
$V sql revisions 'SELECT revision, full_revision, published_revision, generation FROM search_publication'
```

- `published` reports the revision, refresh kind and generation. The publisher verifies the reader before replacing the file, reloads the permanent path and confirms the generation before advancing `published_revision`. A stop after reload can leave them out of step. Retry in a quiet window.
- `pending: true` means another change arrived before acknowledgement. Publish again. A pending full build takes precedence over stock.
- `idle` means the revisions match and the file and selected reader match the recorded generation.
- `fails lcb-search check` gives the file and what is wrong with it, such as a checksum. If the file was sound before, suspect the disk. Stock can't publish from it, so searches use Postgres until a run that may build in full replaces it. That is the 4:30 am timer, this command or an import with `LCB_SEARCH_FULL_BUILD=allow`.
- Each of those runs reads the whole file first, then has every reader open it again, even with nothing pending. So they also end damage in card data that a daemon still holds from a file since replaced, but nothing reports that kind. Until then the daemon can answer from it. Other imports don't look for either, so an `idle` from one doesn't rule out damage.
- If the daemon has already failed to start from a damaged file, the publisher has no reader. [Build a snapshot directly](#build-a-snapshot-directly) first.
- With two readers, check both in `/api/health` after five seconds. A second reader failing to confirm within half a second can produce a warning without undoing publication. Check health before restarting a slow reader. Start a missing reader and publish again. Even an idle run can move a stale reader from a deleted build file back to the permanent file.

If `db:migrate` rebuilt the card-name index, check suggestions even after `idle`. The rebuild alone doesn't advance the revision. With the API server's `DATABASE_URL` and `LCB_SEARCH_SOCKET` exported, try the affected prefix on the daemon, then on Postgres.

```sh
LCB_SEARCH_FALLBACK=off npm run -s suggest -- lightn
LCB_SEARCH_SOCKET= npm run -s suggest -- lightn
```

If the results differ, [build a full snapshot, restart every reader and publish](#build-a-snapshot-directly) in a quiet window. A stock refresh keeps the old names. Repeat both commands on unchanged data and require the same names, order, tiers and confidence.

Leave the destination lock file in place. When building again, the publisher uses it to identify and remove interrupted build directories marked with a hard link. An empty unmarked directory can remain without blocking recovery.

[Check a real player search and the shop link](journeys.md#publish-stock). A [daemon lookup](../../apps/api/src/db/search/daemon-client.ts) needs matching revisions and a confirmed generation. Otherwise Postgres can answer or the API can return 503 with `LCB_SEARCH_FALLBACK=off`. [Prove the search path](../../.agents/skills/verify-localcardboard/SKILL.md#prove-the-search-path) with the socket configured and fallback off.

### Build a snapshot directly

Use a full build for first setup, after a restore, when changing snapshot formats and after a release that changes the [queries that fill the snapshot](../../apps/api/src/db/search/closed-sql.ts). Publishing compares revisions, not code, so after such a release it says `idle` and the daemon keeps its old answers. For a release on the live server, follow its [release steps](server.md#the-live-services) instead. They keep searches on the daemon during the build. Keep traffic off after a restore until publication and search pass.

1. Match the API server, build command and daemon binary. Run `npm run searchd:build` for first setup or upgrade from `LCBNAT06` or earlier. Run it in a plain clone, which never uses or saves a shared build. A linked Git worktree can copy a binary another worktree built. For rollback restore the old binary and build a full snapshot with it, because each binary reads only its own format. Going back to `LCBNAT05` or earlier also needs the old API server, whose stock plan has no `arrived` column.
2. Run `npm run searchd:snapshot -- --out "$LCB_SEARCH_SNAPSHOT"` without a socket. Expect `reloaded: null`. A stock refresh requires the current format.
3. Start or restart every reader on that file with the matching binary. [Publish](#publish-pending-imports) and verify search. Expect another full build. A direct build cannot confirm the revision it read.

During upgrade, check the updated API's `/api/health` after five seconds. It runs a small search on each reader and reports `failed` for an old reader whose tables or search replies it can't use. If no reader works, searches fall back to Postgres or return 503 with fallback off. After restart and before publication, expect `stale` and name suggestions to leave the daemon too.

Direct SQL edits bypass import tracking. The [dev updater](../../deploy/dev/README.md#search-daemon) notices them on its machine. On a verification copy the helper marks a revision pending and publishes once. A stock request preserves any pending full build.

| What changed | On a [verification copy](../../.agents/skills/verify-localcardboard/SKILL.md) with a daemon |
| --- | --- |
| Only shops or stock | `$V daemon snapshot --stock-only` |
| Cards, sets, types, tags or market prices, including any mix with stock | `$V daemon snapshot` |
