# Writing and debugging tests

For database selection, worker limits and running tests, see [commands](commands.md). On the shared server, use bare `npm test` for a full run. Two runs in one checkout can queue on the local Postgres socket. For simultaneous runs against an unlocked TCP database, give each run its own throwaway database via `DATABASE_URL`. Tests reset tables. Never point them at `localcardboard`, `lcb_verify` or an `lcb_verify_*` copy.

- A test file restores the environment variables, globals, spies and connections it changes. Postgres workers share loaded modules across files (decision 93). `test/worker-database-setup.ts` checks environment, arguments, working directory, exit code, global changes, selected spies and fake timers. Check connections and other module state during review.
- If a file fails only in some shuffled orders, reproduce with Vitest's printed seed and fix the file that leaked state. Keep the retry count and timeout intact.
- When claiming a Git, GitHub, filesystem or database failure is harmless, make that call fail in a test and check the outcome.
- For HTTP tests, use fixtures or a stand-in server. See [data sources](data-sources.md) for the Scryfall network boundary.
