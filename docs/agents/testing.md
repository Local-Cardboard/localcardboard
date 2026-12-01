# Testing

## Running tests

- On the shared server, run the full suite with bare `npm test`. With the local socket available, the suite makes a throwaway Postgres database named `lcb_test_<folder>` and drops it at teardown. If local Postgres refuses the connection, the run stops and reports the PGlite option. With `DATABASE_URL` unset, Vitest uses PGlite with PostGIS and `pg_trgm` when you set that flag or the socket is absent.
- A run on the shared server's Postgres socket takes a machine-wide lock before database setup. Local socket runs in the same checkout queue without holding a connection open while they wait. A Vitest watch session holds the lock until it exits. For concurrent runs against an unlocked TCP database, set a different throwaway `DATABASE_URL` for each run. See `test/local-postgres-lock.ts`.
- Tests reset tables. If you set `DATABASE_URL`, name a throwaway database. Test setup and the test connection helper reject `localcardboard`, `lcb_verify` and any `lcb_verify_*` name regardless of case. Setup also rejects a URL with no database name. See `test/test-database.ts` and `test/db.ts`.
- Postgres runs default to one worker per CPU, up to six. CI passes `--maxWorkers=3` on its 2 CPUs ([Git and CI](git.md)). On the shared server's socket, the suite budgets two connections per worker and leaves five free for other sessions. If that lowers the worker count, the run prints which sessions hold connections. Use `--maxWorkers` only to lower the count further on that socket. See `vitest.config.ts`, `test/local-postgres-workers.ts` and `test/worker-databases.ts`.
- Each Postgres worker gets its own database under the base name, with a suffix such as `_w1`. The next run cleans up databases left by a killed run in the same checkout. While holding the socket lock, the suite also cleans up databases it recognizes as belonging to a removed worktree. It prints the database names it drops and skips that cleanup if Git cannot list the worktrees.
- All PGlite runs take the shared heavy-run lock described in [commands](commands.md), including runs of a few files. A full run can use about 10.5 GB of RAM and take about four times as long as a Postgres run.

## Writing and debugging tests

- Gate tests that need multiple PostgreSQL sessions or streaming `COPY` on `hasRealPostgres` from `test/db.ts`. CI runs on Postgres. Use `runCommand` in `test/command.ts` to check a command's output and exit code. That command connects to the worker's database through `DATABASE_URL`, so apply the same gate.
- For tests of imports and `npm run scryfall:search`, use the `downloads` option in `test/command.ts`. It uses `test/fake-downloads.ts` to answer Scryfall and MTGJSON requests from fixtures. See [data sources](data-sources.md) for the Scryfall network fences.
- Restore the environment variables, globals, spies and connections a test file changes. In Postgres runs, files in a worker share loaded modules. PGlite loads modules per file. `test/worker-database-setup.ts` checks environment, arguments, working directory, exit code, global changes, selected spies and fake timers. Check connections and other module state during review.
- Vitest shuffles files on each run (decision 93). If a file fails only in some orders, reproduce with the printed seed via `npx vitest run --sequence.seed=<seed>`. Pass `--maxWorkers=1` to put every file in one worker. Fix the file that leaked state and leave retry counts and timeouts intact.
- When claiming a Git, GitHub, filesystem or database failure is harmless, make that call fail in a test and check the outcome.
