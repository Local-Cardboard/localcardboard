# Testing

## Running tests

- Run the full suite with bare `npm test`. It makes a throwaway database for the checkout and drops it at the end. `TEST_DATABASE=pglite` runs on PGlite instead, which needs about 10.5 GB of RAM for a full run and takes about four times as long.
- Tests reset tables. If you set `DATABASE_URL`, name a throwaway database, never `localcardboard`.
- Two runs at once in one checkout need a throwaway `DATABASE_URL` each.

## Writing and debugging tests

- CI runs on Postgres. Gate a test that needs several Postgres sessions or streaming `COPY` on `hasRealPostgres` from `test/db.ts`.
- Answer Scryfall and MTGJSON requests from fixtures, never the network ([data sources](data-sources.md)).
- Restore the environment variables, globals, spies and connections a test file changes. Files in one Postgres worker share loaded modules.
- Vitest shuffles files on each run (decision 93). If a file fails only in some orders, rerun with the printed seed. Fix the file that leaked state, and leave retry counts and timeouts alone.
- When claiming a Git, GitHub, filesystem or database failure is harmless, make that call fail in a test and check the outcome.
