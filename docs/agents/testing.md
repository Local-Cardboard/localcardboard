# Testing and verification

## Choose the checks

- **Any change.** Run the tests it affects.
- **Behavior, data or migrations.** Then follow the [player journey](journeys.md) it touches with [verify-localcardboard](../../.agents/skills/verify-localcardboard/SKILL.md) on your own disposable copy. Keep tests outside that copy. They reset the tables they touch.
- **The Linear skill.** After changing its rules, run its [practice cases](../../.agents/skills/linear/evals/) from `.agents/skills/linear`. They send nothing to Linear. One run of all four takes about a minute and cost about $5 on Opus. `--no-publish` keeps the report off claude.ai.

  ```sh
  claude plugin eval . --ablation none --runs 1 -j 4 --allow-tools Write Edit --no-publish
  ```

- **Other agent instructions, hooks or settings.** Compare the [agent evals](../../tools/agent-evals/README.md) on `origin/main` and on your change.
- **Read-only work.** Leave the repository and shared data unchanged. You can still run tests and use a disposable copy, for example to confirm a problem before filing it.

Report evidence, failures and blocked player actions.

## Attack your change before you call it done

Reviews confirmed 105 bugs in 54 merged PRs after the agent had called the work done, with its tests passing. Most were one of these. Attack the finished change in each way that could apply, by running it, and fix what breaks. Say in your report what you tried.

- **Make its tests fail.** Undo or break each behavior a new test guards, and see that test fail. A test that still passes proves nothing. Run the rest of its file with it failing: what a failed test leaves locked, running or on disk must not fail the next one.
- **Stop it halfway.** Send `TERM` to a command while its children and grandchildren work, and `kill -9` between two steps that belong together. Whatever it started must end, whatever it holds must stay held until then, and the next run must recover.
- **Run two at once**, from two worktrees with different inputs. Any shared file can vanish, change or be half-written between looking at it and using it. A run must never take another's unfinished file or log for its own.
- **Break each thing it depends on**: missing, refused, cancelled, empty, cut off, unwritable. A failed or unknown answer never counts as success, and losing something optional, such as a cache, never stops the work. Then supply the fix and run it again, because a failed step must not block the change that repairs it.
- **Feed it the largest and strangest input** it can get. It stops reading at its limit, not after it, and its time grows in step with the input.
- **Try what already worked.** Run the old version and the new one on the same varied inputs, and explain every difference.

## Running tests

```sh
npm test
```

With `DATABASE_URL` unset, tests use this machine's Postgres and fall back to PGlite when there is none. Keep to Postgres where you have it. A PGlite run takes several times the CPU and about 1 GB of memory per worker, up to 8 GB, and skips the tests that need a real server. Use PGlite to check PGlite itself or when no Postgres is running. A nonempty `DATABASE_URL` takes precedence over `TEST_DATABASE=pglite`, so clear it for that run only:

```sh
DATABASE_URL= TEST_DATABASE=pglite npm test -- <test file>
```

- A run on local Postgres waits for any other on it, and a run on PGlite for any other on PGlite, in every worktree. Both print a line while they wait. Don't start a second run to get around it. A machine that sets `LCB_TEST_RUNS` lets that many runs share its Postgres, one per worktree.

- On a Mac, the tests of `lcb-verify.sh`, `deploy/check/box.sh` and the dev machine's updater skip, because those scripts need Linux. The run names each file.
- For Postgres, point `DATABASE_URL` at a dedicated throwaway database. Use a different base for each concurrent run. The runner keeps the explicit base, but setup and teardown can drop any database named `<base>_w<number>`, including the `_w0` template.
- Automatic local Postgres names include a hash of the Git worktree's full path. Moving Vitest into `apps/api` keeps the same base. Outside Git, the config directory supplies the path.
- While holding the local Postgres lock, setup also drops stale `lcb_test_` databases owned by the current role. It protects the running base, this clone’s listed worktrees (including their older folder-only names) and their workers. Another clone’s databases can look stale because `git worktree list` omits that clone.
- The search daemon tests need `lcb-search` and local Postgres. If either is missing, they skip after one line that says why. Build the binary with `npm run searchd:build`. While editing the crate, `cargo build --manifest-path apps/api/searchd/Cargo.toml` rebuilds in about a second instead of half a minute, and these tests use the newer of the two binaries. Never measure or serve that one. A linked worktree copies the binary if another has built the same crate with the same compiler. A plain clone never uses or saves a shared build. Set `LCB_SEARCH_DAEMON_TESTS=required` to make that skip fail the run instead.
- Stage new guides and link targets so the guide check can see them. Check the instructions against what players see.

## Sharing the machine

Many agents work on one machine at once, each in its own worktree. When it is overloaded, everyone's runs slow down and timing tests fail for no real reason.

- Put Rust builds and tests, benchmarks, proofs and repeated test runs behind [`tools/heavy.sh`](../../tools/heavy.sh), such as `tools/heavy.sh npm run searchd:build`. Two run at a time across all worktrees, or as many as the machine's `LCB_HEAVY_SLOTS` says, and the rest wait, so run it in the background. A single `npm test` on local Postgres has a queue of its own and doesn't need it.
- Let the harness wake you when a background job ends, instead of holding the thread with `sleep` or a polling loop. In Claude Code, start the job with `run_in_background: true` and without `nohup` or `&`. A [hook](../../tools/foreground-wait-hook.ts) refuses long sleeps in the foreground. If a script or subagent must wait, use `wait "$pid"` in the shell that started it, or `timeout 300 tail --pid="$pid" -f /dev/null` from another. The second doesn't report the job's exit status, so have the job log it.
- Leave `LCB_HEAVY_SLOTS` and `LCB_TEST_RUNS` to whoever runs the machine. They belong in `/etc/environment`, so every session has the same limits. Unset them to go back to two heavy commands and one test run. [The agent server](../../deploy/agents/README.md) sets both.
- While you work, run only the test files your change affects. Run the full suite once at the end, and again only if the code, inputs or setup changed.
- When a run fails, rerun the failed files, not the suite. Check `uptime` first. A timing test that fails while the load average is above the number of CPUs proves nothing until it is rerun on a quieter machine.
- Keep build output, such as a `CARGO_TARGET_DIR`, out of `/tmp`. It is held in memory on many Linux machines. Use the worktree's own `target`, or `/var/tmp`, and delete what you put there.

## Writing and debugging tests

- **The testing bar.** Keep a permanent test only if it would catch a realistic regression that existing checks miss.
- Reproduce PostgreSQL or PostGIS compatibility issues with [CI's database image](../../.github/workflows/ci.yml) (the `Start PostgreSQL` step).
- Gate a test that needs several Postgres sessions or streaming `COPY` on `hasRealPostgres` from `apps/api/test/db.ts`.
- If a file fails only in some orders, rerun with the printed seed. Fix the file that leaked state, and leave retry counts and timeouts alone.
- When claiming a Git, GitHub, filesystem or database failure is harmless, make that call fail in a test and check the outcome.
