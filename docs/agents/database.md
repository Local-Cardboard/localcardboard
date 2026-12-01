# Database and imports

## Imports

- Route the command line, connection and exit through `runImportCommand` (`src/imports/command.ts`). Put staging tables and `COPY` in `src/db/staging.ts`. Lint checks both boundaries.
- Follow [decisions](../adr/) 33, 34, 35, 36 and 39, and Scryfall's HTTP 429 rule in [data sources](data-sources.md), before changing an import. Cite any decision the code departs from. `test/version-bump.test.ts` checks decision 36's version bump.
- Each import's rules (what it skips, what counts as an odd record, its safety brake, when it fails, what `--allow-missing` lets through) are in its usage comment in `src/imports/` and its `test/import-<source>.test.ts`. Read both before changing an import. Every MTGJSON download is checked against the `.sha256` file MTGJSON publishes beside it (`src/lib/mtgjson/files.ts`).
- Keep each import's usage comment accurate about what it loads, when it runs and when each flag is used (checked in review), and name its script and every flag (`test/import-command.test.ts`).
- Made-up stock lives only in tests and in the development database's seeder (`src/db/search/dev-stock.ts`), so a player never sees a fake "in stock". The seeder refuses a database not labelled as a development one; never label the live one. `test/search-stock.test.ts` checks that only the stock module writes stock lines, and that nothing else in the app writes made-up ones.
- Use the [commands guide](commands.md) to generate and apply migrations or run an import.

## Schema and SQL

- Match migrated columns (types, defaults, `NOT NULL`, `STORAGE MAIN`, generated expressions), enums, indexes, constraints and `numeric` `CHECK` constraints refusing `'NaN'` to `src/db/schema.ts` (`test/schema.test.ts`).
- Search conditions never evaluate to SQL `NULL`, except `NEEDS_A_COPY` on unstocked printings (`test/search-negation.test.ts`; see [building a search word](search-words.md)).
- In a `sql` template, move nested calls into named constants (one call to a named helper may stay). Build any list as a named constant before joining it inside a template literal. Lint checks both.

Use the owning module for these tables and `src/db/search/` filters. Lint checks the boundary.

| Table or `src/db/search/` filter | Owner |
| --- | --- |
| `import_run` | `src/db/import-run.ts` |
| `card_price` | `src/db/prices.ts` |
| `stock_line`, `stock_arrival`, `dropped_stock_line` | `src/db/stock.ts` |
| `moxfield_pace` | `src/lib/moxfield/pace.ts` |
| `isShown` (filter) | `src/db/shown-printings.ts` |
| `countedShops` (filter) | `src/db/shops.ts` |
