# Database and imports

## Imports

- Route the command line, connection and exit through `runImportCommand`. Put staging tables and `COPY` in `src/db/staging.ts`. Lint checks both boundaries.
- Read [decisions](../adr/) 33, 34, 35, 36, 39 and 46 before changing an import. Cite any decision the code departs from. `test/version-bump.test.ts` checks decision 36's version bump.
- Describe what the import loads and when it runs in its usage comment. Name the script and each flag, and say when each flag applies. `test/import-command.test.ts` checks the script and flag names.
- Use the [commands guide](commands.md) to generate and apply migrations or run an import.

## Schema and SQL

- Match migrations to `src/db/schema.ts`, including column types, defaults, nullability, storage, generated expressions, enums, indexes and constraints. Numeric checks must refuse `'NaN'`. See `test/schema.test.ts`.
- Each search condition must evaluate to true or false in SQL. Only `NEEDS_A_COPY` on an unstocked printing may evaluate to `NULL`. See `test/search-negation.test.ts`.
- In a `sql` template, name a call nested in another call as a const first; one call to a named helper may stay. In any template literal, join only a named list, never one built in place. Lint checks both.

Use the owning module for these tables and search filters. Lint checks the boundary.

| Table or filter | Owner |
| --- | --- |
| `import_run` | `src/db/import-run.ts` |
| `card_price` | `src/db/prices.ts` |
| `stock_line`, `stock_arrival`, `dropped_stock_line` | `src/db/stock.ts` |
| `moxfield_pace` | `src/lib/moxfield/pace.ts` |
| `isShown` | `src/db/shown-printings.ts` |
| `countedShops` | `src/db/shops.ts` |
