---
status: accepted
date: Nov 21, 2026
---

# Test files share their worker's modules on Postgres, in a shuffled order

On Postgres, as in CI, Vitest runs test files without isolation: each worker loads the app's modules once and runs its files one after another on them, where before each file loaded its own. On PGlite each file still loads its own. Files and the tests in them run in a shuffled order, with a new seed each run, which Vitest prints at the start. A test file restores what it changes outside its own tests: environment variables, globals, spies and connections. Vitest still scopes `vi.mock` to the file that calls it.

**Why:**

- Measured on Nov 21, 2026 on the development machine, with `--maxWorkers=2` as CI runs and seed 42 on both sides: 103.0 s isolated (median of 5, 100.3 to 109.8 s) and 82.5 s without isolation (median of 5, 78.2 to 84.5 s), runs alternated. All 1444 tests passed in every run.
- The time saved is each file's own module loading. Isolated, import, setup and transform were 13% of the workers' time, about 27 s; without isolation they were 2%, and test bodies were 98%.
- On Postgres, six more seeds without isolation passed, three on one worker, where every file shares one set of modules, and three on two. In those runs the files after `test/import-command.test.ts` loaded the real `@/db/client`, and no worker database held more than 3 connections at once.
- One leak showed, on PGlite: `test/dev/motion-inspector/video-capture.test.ts` set `window` on the globals and never removed it, and every PGlite database opened after it in that worker failed to start, as Emscripten took the worker for a browser. The file then stubbed it with `vi.stubGlobal`, which its `afterEach` undid, until #522 deleted it with the motion inspector. Postgres runs never start PGlite, so they can't see a leak of that kind.
- PGlite keeps isolation. With that leak fixed, a full PGlite run at seed 42 took 173 s without isolation against 196 s with it, but peaked at 13.6 GB against 12.6 GB, close to this server's 16 GB limit for one job, and `test/bash-guard.test.ts` ran past its 5 s limit in both full runs without isolation, not in the one with it. PGlite is the fallback for a machine without Postgres, and its run is already slow and runs alone.
- The cost is a leak that a later file trips over. Shuffling makes one show as a failure that the printed seed repeats, not as a fixed order that hides it. Rerunning, or raising a timeout, is not the fix: the file that leaves its state behind is.

**Considered options:**

- Rejected: keeping isolation and the size order CI ran in. It costs about a fifth of the Test step.
- Rejected: isolation kept, through a second Vitest project, for the files that stub, mock or patch globals. Each restores what it changes and passed in every order above, and a second project is one more list to keep in step with the tests.
