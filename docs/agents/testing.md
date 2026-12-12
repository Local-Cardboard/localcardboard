# Testing

Start with the [player journey](journeys.md) and its endpoint tests. Then run the [verification recipe](../../.agents/skills/verify-localcardboard/features/README.md) on a disposable copy. Keep tests outside that copy. They reset the tables they touch.

## Running tests

- Run `npm run check:guides` after changing instructions, decisions or linked files. Stage new files so the check can see them. It reads the root instructions, follows local Markdown links and checks headings. It checks decision numbers in guides and source comments against the records, their index and replacement links. CI warns on a failure. A reviewer still checks that the guidance matches what players see.
- `TEST_DATABASE=pglite` runs on PGlite instead of local Postgres, needs about 10.5 GB of RAM for a full run, and takes about four times as long.
- Two runs at once in one checkout need a throwaway `DATABASE_URL` each.
- The search daemon tests need `lcb-search` and local Postgres. If either is missing, they skip after one line that says why. Build the binary with `npm run searchd:build`. Set `LCB_SEARCH_DAEMON_TESTS=required` to make that skip fail the run instead.

## Writing and debugging tests

- CI runs on Postgres. Gate a test that needs several Postgres sessions or streaming `COPY` on `hasRealPostgres` from `test/db.ts`.
- If a file fails only in some orders, rerun with the printed seed. Fix the file that leaked state, and leave retry counts and timeouts alone.
- When claiming a Git, GitHub, filesystem or database failure is harmless, make that call fail in a test and check the outcome.
