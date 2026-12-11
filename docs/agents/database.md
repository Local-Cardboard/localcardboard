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

| What changed | On a [verification copy](../../.agents/skills/verify-localcardboard/SKILL.md) with a daemon |
| --- | --- |
| Only shops or stock | `$V daemon snapshot --stock-only` |
| Cards, sets, types, tags or market prices, including any mix with stock | `$V daemon snapshot` |

Outside the verification tool, use the running daemon's file and socket paths with `npm run searchd:snapshot -- --out "$SNAPSHOT" --socket "$SOCKET"`. Append `--stock-only` only for the first row with a compatible snapshot. With Postgres alone there is no daemon to reload.

Require a successful command, `reloaded.ok` and a `reloaded.generation` equal to the reported `generation`. If the reload fails, the import still committed. Correct the failure, repeat the refresh and [check the result in search](journeys.md#publish-stock). Refresh after restoring data too.
