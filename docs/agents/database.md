# Database and imports

Read the command's usage notes in [src/imports](../../src/imports/) and its test before changing an import. Keep the notes current. Explain any exceptions to the import rules beside the code. Never label the live database as a development one.

## Cards, tags and market prices

- Before changing the [card import](../../src/imports/scryfall.ts), check the [Scryfall 429 rule](data-sources.md#scryfall-and-mtgjson).
- An unchanged card file can still [update sets and types](../../src/lib/scryfall/import.ts). Check those results before deciding whether search needs a new snapshot.
- For [tags](../../src/imports/tags.ts) and [market prices](../../src/imports/prices.ts), check the source's safety brake and [data terms](data-sources.md).

## Shops and stock

- To hide a shop, set `listed` to `false`. Omitting it leaves it alone. Read the [shop import warnings](data-sources.md#shops-and-images).
- Preserve the stock file's modified time with `cp -p`. A plain copy can make an old list look fresh to players. An accepted empty list withdraws that source's stock.

## Refresh search after an import

The import saves its search revision in the same transaction as the data. A stop after commit leaves work pending, so check [publication](../../src/db/publish-search.ts) even on a replay. A failed tag import can publish the other tag file because the two commit separately. A dry run never publishes.

- For Postgres alone, leave both `LCB_SEARCH_SOCKET` and `LCB_SEARCH_SNAPSHOT` unset.
- For the daemon, give the importer the site's database and socket. Set `LCB_SEARCH_SNAPSHOT` to the absolute path of the permanent snapshot. Use the daemon's operating system user, with `flock` and a built `lcb-search`. Only the owner can reload the daemon. A missing setting in the pair fails publication after commit.
- With a [standby](server.md#check-the-search-standby), give the site, importers and publisher the same two socket settings. Keep `--socket` pointed at the primary even when it is down. Run one publisher. Give it only sockets it owns. It can direct either reader to the permanent file.
- Shop and stock changes refresh automatically from a verified snapshot. A change to cards, sets, types, tags or market prices needs a full build. So do a first publication and an unverified snapshot. The importer holds full builds by default to protect deck checks under load. A held build leaves the revision pending. In a quiet window, run the publisher manually or set `LCB_SEARCH_FULL_BUILD=allow` for one import.

Nothing currently schedules a full build after nightly imports. The plan in [LCB-361](https://linear.app/local-cardboard/issue/LCB-361) keeps the daytime hold and runs `searchd:publish` in a quiet window after nightly imports. That includes imports that committed changes but exited 1 because the full build was held.

### Publish pending imports

If the importer has column-level `INSERT` grants on `import_run`, extend them to `search_revision` and `published_at` after migration. The importer names both columns even when it records a failed attempt. A table-level `INSERT` grant already covers them.

Check the database role that publishes search changes. It must be able to read `import_run.search_revision` and `import_run.published_at` and update `published_at`. The [publication trigger](../../drizzle/20261212050803_import_publication/migration.sql) uses that role to date each confirmed import. If the write fails, the revision stays pending. Restore access before retrying.

Stop older publishers and migrate before starting the new site. Publish once in a quiet window to verify the generation. If an older command later advances the published revision alone, Postgres clears the old generation. The site treats the snapshot as stale until the current publisher confirms a new one.

A publication error leaves the import committed and sets a failing exit code. Check the paths and start the daemon if needed. If the previous generation still matches and only stock or shops changed, replay the file. A full build stays held on an ordinary replay. Use the publisher in a quiet window to complete it. Its socket must match `LCB_SEARCH_SOCKET`. If set, `LCB_SEARCH_SNAPSHOT` must match `--out`.

```sh
npm run searchd:publish -- --out "$LCB_SEARCH_SNAPSHOT" --socket "$LCB_SEARCH_SOCKET"
```

On a [verification copy](../../.agents/skills/verify-localcardboard/SKILL.md) with a daemon, use the run's paths.

```sh
V=src/tools/lcb-verify.sh
RUN=$($V doctor | sed -n 's/^run folder //p')
$V run publish -- npm run -s searchd:publish -- --out "$RUN/search.lcb-snap.bin" --socket "$RUN/search.sock"
$V sql revisions 'SELECT revision, full_revision, published_revision, generation FROM search_publication'
```

- `published` gives the revision, refresh kind, and generation the daemon confirmed. The publisher checks that the daemon serves the new generation before replacing the old file. It then reloads the permanent path. Only a matching generation advances `published_revision`.
- If `pending` is true, a newer revision existed when the publisher acknowledged this one. Run the publisher again. A pending full build takes precedence. A stock refresh requires a valid file with the generation the daemon serves.
- `idle` means the revisions match and the recorded generation matches the file and the reader used for publication. If `db:migrate` rebuilds the card name index, compare suggestions from the daemon and Postgres. The rebuild alone does not advance the search revision.
- With two readers, check both entries in `/api/health` after five seconds. A failed second reload leaves the publication in place. Start a missing reader and run the same publisher again. Even an `idle` run can move a reader from a deleted build file back to the permanent one. If confirmation takes over half a second the publisher warns, so check health before restarting a slow reader.
- A second import waits for the publisher. A second manual publisher exits with an error. A reload can succeed just before the publisher stops. Retry in a quiet window if the generations disagree.

Each build gets a private directory beside the snapshot. Leave the destination lock file in place. On retry, the publisher takes that lock and removes interrupted builds marked with a hard link to it. A stop during setup or cleanup can leave an empty, unmarked directory. It does not block a retry.

[Check the result in search](journeys.md#publish-stock). A [daemon lookup](../../src/db/search/daemon-client.ts) needs matching revisions and the confirmed generation. Otherwise Postgres answers, or the site returns 503 with `LCB_SEARCH_FALLBACK=off`. Health can lag by five seconds.

### Build a snapshot directly

Search coverage requires snapshot format `LCBNAT06`. When upgrading from `LCBNAT05` or earlier, rebuild the daemon with `npm run searchd:build`. Follow the first build steps below for a full snapshot and restart each reader with the new binary. A stock refresh requires a snapshot in the current format. Until the new snapshot is published, the updated site sends searches to Postgres or returns 503 with fallback off. While the old daemon still serves the published snapshot, health can report the daemon as `ok`, because health reads the generation and not the tables. Check a search reply, not health alone. Between the restart and the publish, health reports `stale` and name suggestions also leave the daemon. The publisher then runs a second full build, because the direct build's generation is not the published one.

To roll back, restore the old site code and the old `lcb-search` binary together. Then follow the same order as the upgrade: build a full snapshot directly without a socket, restart each reader with the old binary on that file, and publish. The old binary cannot open an `LCBNAT06` file. The new binary cannot build from the old site's stock plan, which has no `arrived` column.

For the first build, run `npm run searchd:snapshot -- --out "$LCB_SEARCH_SNAPSHOT"` without a socket. Expect `reloaded: null`. Start the daemon with that file and run the publisher above. A direct build alone cannot confirm which revision it read. After a restore, rebuild and publish before serving traffic.

Direct SQL edits bypass the import record. On a verification copy, rebuild after those edits. The helper marks a revision pending and runs the publisher once. A stock request preserves any pending full build. A missing or mismatched generation also requires a full build.

| What changed | On a [verification copy](../../.agents/skills/verify-localcardboard/SKILL.md) with a daemon |
| --- | --- |
| Only shops or stock | `$V daemon snapshot --stock-only` |
| Cards, sets, types, tags or market prices, including any mix with stock | `$V daemon snapshot` |
