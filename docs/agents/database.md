# Database and imports

## Imports

- Read [decisions](../adr/) 33, 34, 35, 36 and 39, and Scryfall's HTTP 429 rule in [data sources](data-sources.md), before changing an import. Cite any decision the code departs from.
- Each import's rules (what it skips, what counts as an odd record, its safety brake, when it fails) are in its usage comment in `src/imports/` and its test. Read both before changing an import, and keep the usage comment true.
- Made-up stock lives only in tests and in the development database's seeder, so a player never sees a fake "in stock". Never label the live database as a development one.

## Schema and SQL

- `src/db/schema.ts` is the schema. A migration matches it.
- A table with an owning module (`src/db/stock.ts` for stock lines, `src/db/prices.ts` for prices, `src/db/import-run.ts` for import runs) is read and written only through that module. Lint names the owner when you reach past it.
- Search conditions never evaluate to SQL `NULL`, except `NEEDS_A_COPY` on unstocked printings ([building a search word](search-words.md)).
