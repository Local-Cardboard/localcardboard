---
status: accepted
date: Nov 27, 2026
---

# One heavy run at a time on the machine: a second waits for the first, and says which it waits for

A heavy run, a deep search text proof (`npm run prove:search-text -- --deep`) or `npm run bench:suggest`, takes the heavy-run lock before its work starts and holds it until its process exits: `holdHeavyRunLock` in `src/tools/machine-lock.ts`, a `flock` on `.cache/localcardboard/heavy-run.lock` under the account's home as its user record names it (not `HOME`, and not under `TMPDIR`), so every agent in every worktree shares it. A second heavy run waits in `flock` and prints on stderr which run holds the lock, in which folder and since when, as the holder wrote it into the lock file; it prints again when it starts. The kernel frees the lock when the holder's process ends, killed included: a shell under `flock` reads a pipe from that process until it closes. `flock` runs in a process group of its own, so a Ctrl+C or a `SIGTERM` to the run's group frees the lock once the run has exited, not while it is still cleaning up, as `bench:suggest` stops its server. `npm test`'s lock on this machine's Postgres (`test/local-postgres-lock.ts`) is the same code on another file. A deep proof takes the lock after its build, so it proves the files as they were when it was asked to; `--check-record`, `--inputs-hash` and `--text` never wait. Where there is no `flock` (macOS has none) a run goes ahead unlocked. `src/tools/machine-lock.ts` is outside the proof's inputs hash (`prove-search-text` skill, "Coverage record"): it decides when a proof runs, not what the proof checks.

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
