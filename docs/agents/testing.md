# Testing

## Running tests

- `TEST_DATABASE=pglite` runs on PGlite instead of local Postgres, needs about 10.5 GB of RAM for a full run, and takes about four times as long.
- Two runs at once in one checkout need a throwaway `DATABASE_URL` each.
- The search daemon tests need `lcb-search` and local Postgres. If either is missing, they skip after one line that says why. Build the binary with `npm run searchd:build`. Set `LCB_SEARCH_DAEMON_TESTS=required` to make that skip fail the run instead.

## Writing and debugging tests

- CI runs on Postgres. Gate a test that needs several Postgres sessions or streaming `COPY` on `hasRealPostgres` from `test/db.ts`.
- If a file fails only in some orders, rerun with the printed seed. Fix the file that leaked state, and leave retry counts and timeouts alone.
- When claiming a Git, GitHub, filesystem or database failure is harmless, make that call fail in a test and check the outcome.
