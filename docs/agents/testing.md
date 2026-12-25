# Testing and verification

## Choose the checks

- **Any change.** Run the tests it affects.
- **Behavior, data or migrations.** Then follow the [player journey](journeys.md) it touches with [verify-localcardboard](../../.agents/skills/verify-localcardboard/SKILL.md) on your own disposable copy. Keep tests outside that copy. They reset the tables they touch.
- **The Linear skill.** After changing its rules, run its [practice cases](../../.agents/skills/linear/evals/) from `.agents/skills/linear`. They send nothing to Linear. One run of all four takes about a minute and cost about $5 on Opus. `--no-publish` keeps the report off claude.ai.

  ```sh
  claude plugin eval . --ablation none --runs 1 -j 4 --allow-tools Write Edit --no-publish
  ```

- **Read-only work.** Leave the repository and shared data unchanged. You can still run tests and use a disposable copy, for example to confirm a problem before filing it.

Report evidence, failures and blocked player actions.

## Running tests

A nonempty `DATABASE_URL` takes precedence over `TEST_DATABASE=pglite`. To use PGlite, clear the URL for this run only.

```sh
DATABASE_URL= TEST_DATABASE=pglite npm test
```

- On a Mac, the tests of `lcb-verify.sh`, `deploy/check/box.sh` and the dev machine's updater skip, because those scripts need Linux. The run names each file.
- For Postgres, point `DATABASE_URL` at a dedicated throwaway database. Use a different base for each concurrent run. The runner keeps the explicit base, but setup and teardown can drop any database named `<base>_w<number>`, including the `_w0` template.
- Automatic local Postgres names include a hash of the Git worktree's full path. Moving Vitest into `apps/api` keeps the same base. Outside Git, the config directory supplies the path.
- While holding the local Postgres lock, setup also drops stale `lcb_test_` databases owned by the current role. It protects the running base, this clone’s listed worktrees (including their older folder-only names) and their workers. Another clone’s databases can look stale because `git worktree list` omits that clone.
- The search daemon tests need `lcb-search` and local Postgres. If either is missing, they skip after one line that says why. Build the binary with `npm run searchd:build`. Set `LCB_SEARCH_DAEMON_TESTS=required` to make that skip fail the run instead.
- Stage new guides and link targets so the guide check can see them. Check the instructions against what players see.

## Writing and debugging tests

- **The testing bar.** Keep a permanent test only if it would catch a realistic regression that existing checks miss.
- Reproduce PostgreSQL or PostGIS compatibility issues with [CI's database image](../../.github/workflows/ci.yml) (the `Start PostgreSQL` step).
- Gate a test that needs several Postgres sessions or streaming `COPY` on `hasRealPostgres` from `apps/api/test/db.ts`.
- If a file fails only in some orders, rerun with the printed seed. Fix the file that leaked state, and leave retry counts and timeouts alone.
- When claiming a Git, GitHub, filesystem or database failure is harmless, make that call fail in a test and check the outcome.
