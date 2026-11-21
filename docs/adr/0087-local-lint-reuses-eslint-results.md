---
status: superseded by 0095
date: Nov 19, 2026
---

# Local lint reuses ESLint's results for unchanged files

`npm run lint` runs ESLint with `--cache`, keyed on each file's content, and keeps the results in `node_modules/.cache/eslint/`. CI checks out fresh, has no cache, and so lints every file. The pre-commit hook lints only the staged files, without the cache.

**Why:**

- Ronny, Nov 19, 2026, after a review of what agents' commands cost: agents ran a whole-repo lint 531 times in 14 days of transcripts.
- Measured on Nov 19, 2026 on the development machine: `eslint .` took 13.9 s (median of 5, 13.8 to 14.5 s), 1.76 s with the cache when nothing had changed (4 runs), and 4.0 s after an edit to one file (1 run).
- The cost is a stale result. ESLint decides whether a cached result still holds from the file and the config alone, so a change in one file that causes an error in another, which the type-aware rules (`no-floating-promises`, `no-misused-promises`) can report, is missed locally until that other file changes. CI still reports it. The cache is also not cleared when a plugin is upgraded.

**Considered options:**

- Rejected: linting on several cores (`--concurrency`). 12.5 s at 4 threads and 14.9 s at `auto` (median of 5 each), because each thread builds the TypeScript program again.
- Rejected: the cache in CI too. CI is the source of truth, and a stale pass there would reach `main`.

**Changes:**

- Nov 21, 2026, superseded by decision 95: Oxlint lints every file on each run, with no cache, in about the time this cache's run with nothing changed took.
