---
status: accepted
date: Nov 27, 2026
---

# One heavy run at a time on the machine: a second waits for the first, and says which it waits for

A heavy run, a deep search text proof (`npm run prove:search-text -- --deep`) or `npm run bench:suggest`, takes the heavy-run lock before its work starts and holds it until its process exits: `holdHeavyRunLock` in `src/tools/machine-lock.ts`, a `flock` on `.cache/localcardboard/heavy-run.lock` under the account's home as its user record names it (not `HOME`, and not under `TMPDIR`), so every agent in every worktree shares it. A second heavy run waits in `flock` and prints on stderr which run holds the lock, in which folder and since when, as the holder wrote it into the lock file; it prints again when it starts. The kernel frees the lock when the holder's process ends, killed included: a shell under `flock` reads a pipe from that process until it closes. `flock` runs in a process group of its own, so a Ctrl+C or a `SIGTERM` to the run's group frees the lock once the run has exited, not while it is still cleaning up, as `bench:suggest` stops its server. `npm test`'s lock on this machine's Postgres (`test/local-postgres-lock.ts`) is the same code on another file. A deep proof takes the lock after its build, so it proves the files as they were when it was asked to; `--check-record`, `--inputs-hash` and `--text` never wait. Where there is no `flock` (macOS has none) a run goes ahead unlocked.

**Why:**

- Ronny, Nov 27, 2026, 9:28 AM CT: at most one heavy run (a deep proof or a benchmark) on the server at a time, across every thread.
- That morning the LOC-113 and LOC-69 threads started deep proofs two minutes apart, at a load average of 25. One ran on 4.35 of its 8 cores and passed 17 minutes, where one alone takes 7 to 9 (LOC-175, LOC-176). Each paid for the other, and neither agent could tell why.
- The `prove-search-text` skill's advice to look for another deep run with `pgrep` first is only advice, and its pattern missed a run started with another flag first (LOC-149).
- A benchmark's times mean little beside another heavy run, and `bench:suggest` serves on a fixed port, 3170, so two at once collide.

**Considered options:**

- Rejected: refusing a second run. The agent would retry by hand, or start it anyway.
- Rejected: taking the lock in `package.json`'s script. Running `src/tools/prove-search-text.mjs` straight, as the tests do, would get past it.
- Rejected: a lock file holding the holder's pid. A killed holder leaves it behind (decision 139).

The costs:

- A second heavy run waits as long as the first takes: 7 to 9 minutes behind a deep proof.
- Runs waiting together start in no set order.
- A run killed while it waits leaves its `flock` waiting until the lock is free, when it takes the lock and lets it go at once.
- Other heavy work, such as a benchmark script of a thread's own, takes part only once its code calls `holdHeavyRunLock`.
- A checkout on an older `main` doesn't take part until it is rebased.
- A process another account runs isn't counted.

## Update, Nov 27, 2026

LOC-182 moves lock acquisition after flag validation and the two record-only exits. A valid deep scope still takes the lock after the build. The proof coordinator holds it through the record write.

LOC-192 and LOC-184 key the coverage record to the bytes the workers load, the launcher code Node loaded, and the configured and running Node majors. The launcher builds once and writes the bytes it hashed. esbuild removes comments and normalizes whitespace with syntax minification and identifier minification off. The bundle includes `src/tools/machine-lock.ts` because a deep run loads it through the bundle. The scope and part are tracked in the record. Worker count only changes how the same work is assigned.

LOC-180 makes a test run on PGlite a heavy run. A full one takes about 10.5 GB of memory, so beside a deep proof or a benchmark it could pass the server's limit of about 16 GB for one job. The global setup takes the lock (`takeHeavyRunLock`) and lets it go at its teardown, so a run on PGlite waits for a heavy run and a heavy run waits for it. A run of a few files on PGlite waits too: the global setup can't tell how many files will run. A Vitest watch session on PGlite holds the lock until it quits, as one on Postgres holds the Postgres lock.

LOC-186 makes a heavy run wait for one of older code too, from a checkout on an older `main`. Holding the lock, a heavy run also waits for a deep proof or `bench:suggest` of older code, which takes no lock. It looks for them among this account's processes in `/proc` every 5 seconds: a command line of a deep proof or of `suggest-bench.ts` with no `flock` on a heavy-run lock below it. It names each on stderr, and the lock file says what it waits for. A run of newer code counts as such only until it asks for the lock, a moment after it starts, so two runs of newer code never wait for each other. A run of older code still doesn't wait for anything. Only the machine's lock looks: a lock file a test names doesn't, so a test's run never waits for a real one.

LOC-178 lets a thread waiting for a quiet machine see when a heavy run should end. While it holds the lock, a deep proof rewrites the lock file's line every 15 seconds with its units of work done and when it should end at its pace so far, and `bench:suggest` after each of its runs; a run waiting for the lock prints that line. A thread that doesn't take the lock, such as one about to run `npm test`, reads the file while `flock -n` says the lock is held (`docs/agents/commands.md`). Rejected: making `npm test` on Postgres wait for a heavy run too, which would hold every thread's tests for up to 15 minutes behind a deep proof. LOC-174 gave the tests that timed out under load more time instead (#770).
