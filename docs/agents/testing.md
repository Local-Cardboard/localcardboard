# Writing and debugging tests

For database selection, worker limits and running tests, see [commands](commands.md). On the shared server, use bare `npm test` for a full run; pass `--maxWorkers` only to go lower. Runs on the local Postgres socket take one shared lock and wait in turn, in the same checkout too. Concurrent runs against an unlocked TCP database each need their own throwaway database in `DATABASE_URL`. Tests reset tables. Never point them at `localcardboard`, `lcb_verify` or an `lcb_verify_*` copy.

- A test file restores the environment variables, globals, spies and connections it changes. Postgres workers share loaded modules across files (decision 93). `test/worker-database-setup.ts` checks environment, arguments, working directory, exit code, global changes, selected spies and fake timers. Check connections and other module state during review.
- If a file fails only in some shuffled orders, reproduce with Vitest's printed seed (`npx vitest run --sequence.seed=<seed> --maxWorkers=1`) and fix the file that leaked state, never with a retry or a longer timeout.
- When claiming a Git, GitHub, filesystem or database failure is harmless, make that call fail in a test and check the outcome.
- For HTTP tests, use fixtures or a stand-in server. See [data sources](data-sources.md) for the Scryfall network boundary.
