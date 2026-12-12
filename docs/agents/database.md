# Database and imports

Read the command's usage notes in [src/imports](../../src/imports/) and its test before changing an import. Keep the notes current. Cite any decision the code departs from. Never label the live database as a development one.

Each source holds a [lock](../adr/0085-import-runs-wait-for-the-same-source.md) through its save. The [run log](../../src/db/import-run.ts) records skipped and failed runs too.

## Cards, tags and market prices

- Before changing the [card import](../../src/imports/scryfall.ts), read the [catalogue decisions](../adr/README.md#update-the-catalogue-and-tags) and [import rules](../adr/README.md#run-an-import), especially 33, 34, 35, 36 and 39. Check the [Scryfall 429 rule](data-sources.md#scryfall-and-mtgjson).
- An unchanged card file can still [update sets and types](../../src/lib/scryfall/import.ts). Check those results before deciding whether search needs a new snapshot.
- For [tags](../../src/imports/tags.ts) and [market prices](../../src/imports/prices.ts), check the source's safety brake and [data terms](data-sources.md).

## Shops and stock

- [Shop imports](../../src/imports/shops.ts) update shops by slug. Omitting a shop leaves it alone. Set `listed` to `false` to hide it. Read the [warnings](data-sources.md#shops-and-images).
- [Stock imports](../../src/imports/stock.ts) replace one source's list for one shop. Preserve the file's modified time with `cp -p`. An accepted empty list withdraws that source's lines. A refused first arrival leaves stock unknown. See the [arrival rules](../adr/README.md#read-stock-and-accept-a-delivery).

## Refresh search after an import

Postgres sees the commit immediately. A running daemon serves its previous snapshot until you reload it ([decision 159](../adr/0159-rust-search-daemon.md)). A healthy process can still show a hidden shop.

### Publish pending imports

Run the publisher by hand as the daemon's operating system user. Only the owner can reload it. Use the database that feeds the running daemon and pass its snapshot file and serving socket. The command needs `flock` and a built `lcb-search`. If you set `LCB_SEARCH_SOCKET`, pass that exact value.

```sh
npm run searchd:publish -- --out "$SNAPSHOT" --socket "$SOCKET"
```

On a [verification copy](../../.agents/skills/verify-localcardboard/SKILL.md) with a daemon, use the run's paths.

```sh
V=src/tools/lcb-verify.sh
RUN=$($V doctor | awk '/^run folder / {print $3}')
$V run publish -- npm run -s searchd:publish -- --out "$RUN/search.lcb-snap.bin" --socket "$RUN/search.sock"
$V sql revisions 'SELECT revision, full_revision, published_revision FROM search_publication'
```

- `published` gives the [revision](../adr/0165-record-pending-search-changes-with-the-import.md), refresh kind, and generation the daemon confirmed. The publisher checks that the daemon serves the new generation before replacing the old file. It then reloads the permanent path. Only a matching generation advances `published_revision`.
- If `pending` is true, a newer revision existed when the publisher acknowledged this one. Run the publisher again. A pending full build takes precedence. A stock refresh requires a valid file with the generation the daemon serves.
- `idle` means no recorded changes remain. It makes no claim about earlier imports or the running daemon.
- On failure, check the paths and daemon, then retry the same command. A second publisher exits with an error while the first runs. The import already committed. A reload can succeed before the publisher stops. You can retry without importing again.

The publisher builds in a private directory named after the snapshot with `.publish` appended. It marks the directory with a hard link to the destination lock. If the publisher stops during a build, a retry can remove that interrupted build after taking the same lock. Leave the lock file in place. If the directory belongs to something else, the command stops. Check the output path before retrying.

[Check the result in search](journeys.md#publish-stock). Until publication succeeds, the daemon can still show an old offer.

### Build a snapshot directly

For the first build, run `npm run searchd:snapshot -- --out "$SNAPSHOT"` without a socket. Expect `reloaded: null`. Then start the daemon with that file. A direct build also works after a restore or for changes outside the importer. It does not acknowledge a revision.

| What changed | On a [verification copy](../../.agents/skills/verify-localcardboard/SKILL.md) with a daemon |
| --- | --- |
| Only shops or stock | `$V daemon snapshot --stock-only` |
| Cards, sets, types, tags or market prices, including any mix with stock | `$V daemon snapshot` |

Outside the verification tool, use the running daemon's file and socket paths with `npm run searchd:snapshot -- --out "$SNAPSHOT" --socket "$SOCKET"`. Append `--stock-only` only for the first row with a compatible snapshot. With Postgres alone there is no daemon to reload.

When refreshing a running daemon, require a successful command, `reloaded.ok` and a `reloaded.generation` equal to the reported `generation`. If the reload fails, the import still committed. Correct the failure, repeat the refresh and [check the result in search](journeys.md#publish-stock). Refresh after restoring data too.
