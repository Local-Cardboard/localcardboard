---
status: accepted
date: Nov 21, 2026
---

# Test files share their worker's modules, in a shuffled order

Vitest runs test files without isolation (`isolate: false` in `vitest.config.ts`): each worker loads the app's modules once and runs its files one after another on them, where before each file loaded its own. Files and the tests in them run in a shuffled order, with a new seed each run, which Vitest prints at the start. A test file restores what it changes outside its own tests: environment variables, globals, spies and connections. Vitest still scopes `vi.mock` to the file that calls it.

**Why:**

- Measured on Nov 21, 2026 on the development machine, with `--maxWorkers=2` as CI runs and seed 42 on both sides: 103.0 s isolated (median of 5, 100.3 to 109.8 s) and 82.5 s without isolation (median of 5, 78.2 to 84.5 s), runs alternated. All 1444 tests passed in every run.
- The time saved is each file's own module loading. Isolated, import, setup and transform were 13% of the workers' time, about 27 s; without isolation they were 2%, and test bodies were 98%.
- No leak was found. Six more seeds without isolation passed, three on one worker, where every file shares one set of modules, and three on two. In those runs the files after `test/import-command.test.ts` loaded the real `@/db/client`, and no worker database held more than 3 connections at once.
- The cost is a leak that a later file trips over. Shuffling makes one show as a failure that the printed seed repeats, not as a fixed order that hides it. Rerunning, or raising a timeout, is not the fix: the file that leaves its state behind is.

**Considered options:**

- Rejected: keeping isolation and the size order CI ran in. It costs about a fifth of the Test step.
- Rejected: isolation kept, through a second Vitest project, for the three files that stub or mock (`test/chromium.test.ts`, `test/import-command.test.ts`, `test/search-stock.test.ts`). Each already restores what it changes and passed in every order above, and a second project is one more list to keep in step with the tests.
