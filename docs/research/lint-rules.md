# Lint rule audit, Dec 21, 2026

Every lint rule available to this repository, what it found here, and why it is on, on trial or off. Measured at `ce999f8d` with Oxlint 1.94.0, tsrs-lint 7.1.0-beta.tsrs4, Clippy 0.1.100 on Rust 1.100.1, Knip 6.45.1, ShellCheck 0.12.0 and actionlint 1.7.12.

- [`lint-rule-census.tsv`](lint-rule-census.tsv) has one row per rule: 872 Oxlint rules, the 9 local rules and 832 Clippy lints.
- [`oxlint.config.ts`](../../oxlint.config.ts) holds the rules. [`apps/api/test/lint-fixtures.ts`](../../apps/api/test/lint-fixtures.ts) seeds a violation of each one.

## Result

| State | Oxlint rules | What decides it |
| --- | --- | --- |
| Enforced | 29 built-in, 9 local | Its seeded violation is reported and the type checker accepts the same code. A local rule guards an invariant its message names. |
| On trial | 29 | Its seeded violation is a mistake the type checker accepts, and it is silent on today's tree. Reported by a step that can't block. |
| Dropped | 1 | `typescript/prefer-namespace-keyword`: `typescript/no-namespace` reports the same code in every linted file. |
| Off | 813 | See the census. 489 report nothing with every rule on, 103 were read and labelled, 131 are preferences nobody read, 28 are Jest twins of Vitest rules, 27 are covered by the type checker or an enforced rule 24 report nothing here and seed only as redundant or unusual code, and 11 report nothing here and also report code that works. |

No rule was dead. The move into `apps/api` left every path, exception and selector working.

No finding was a defect. Of 839 Oxlint findings and 209 Clippy findings read, 26 were labelled a hazard and none wrong today.

## What each experiment showed

### Liveness

- All 59 `files`, `excludeFiles`, `allowed` and `under` paths match a tracked file. One message named a file without its folder (`scryfall-transport.ts`); it now gives the full path, and the suite fails on the old wording.
- The fixture suite seeds 126 violations across the 38 enforced rules, 104 clean forms, 87 placements in an excepted or out-of-scope file, 135 banned imports and 29 violations of rules on trial. All behave as the config says.
- The suite fails on 15 faults seeded one at a time: pre-move paths, a swapped override order, a dropped ban, a ban or rule with no seed, a selector typo, a rule switched off, a narrowed type-aware scope, a message naming a missing file, a pre-move path or a bare file name, a column added to an SQL pattern with no seed, and a table or column's SQL seed removed (three cases). It passes on two it can't see: a one-word column added beside others in an SQL pattern, and a new selector that reuses another selector's message.
- The suite deleted in #909 was run once from history: 641 of 642 probes pass. The one failure is a newer boundary reporting a fifth finding.

### Shadow run

Every plugin and category on, type-aware: 267 of 872 rules fire, 71,031 findings in 372 files.

| Category | Rules firing | Findings |
| --- | --- | --- |
| correctness | 25 | 1,529 |
| suspicious | 22 | 808 |
| pedantic | 50 | 7,877 |
| perf | 4 | 545 |
| nursery | 2 | 21 |
| restriction | 44 | 10,784 |
| style | 120 | 49,467 |

Up to 20 findings were read for each correctness, suspicious, perf and nursery rule, and 6 to 12 for each loud pedantic or restriction rule. Rules with any hazard:

| Rule | Findings | Hazard of read | Second labeller |
| --- | --- | --- | --- |
| `vitest/require-to-throw-message` | 12 | 12 of 12 | agrees on all 12 |
| `typescript/no-unnecessary-condition` | 20 | 3 of 20; 8 of 20 wrong to follow | agrees on the 3 |
| `eslint/preserve-caught-error` | 3 | 3 of 3 | calls all 3 style |
| `vitest/no-conditional-expect` | 31 | 2 of 20 | agrees on 1 |
| `typescript/unbound-method` | 12 | 1 of 12 | style |
| `unicorn/no-array-sort` | 110 | 1 of 20 | agrees |
| `typescript/no-unsafe-type-assertion` | 282 | 1 of 20 | style |
| `typescript/restrict-template-expressions` | 2 | 1 of 2 | style |
| `clippy::cast_possible_truncation` | 141 | 1 of 9 | style |
| `clippy::cast_sign_loss` | 71 | 1 of 10 | style |

Rules that misfire at their defaults: `vitest/valid-expect` (408 findings, all on Vitest's own `expect(value, message)`; 0 with `maxArgs: 2`), `vitest/expect-expect` (121; 28 left after naming assertion helpers), the `typescript/no-unsafe-*` family (1,706, mostly untyped `.mjs` files and `expect.any()`), `typescript/prefer-nullish-coalescing` (its fix changes what an empty string does).

Clippy's pedantic group reports 555 findings from 37 lints and nursery 231 from 11. Two were labelled a hazard.

### Second labeller

A fresh agent labelled 86 findings without seeing the first labels: all 26 hazards and 60 drawn at random, at most 3 per rule. Agreement is 83% on four labels (kappa 0.70) and 90% on hazard against not (kappa 0.73). All 9 disagreements on hazard run one way: the first labeller said hazard, the second said style. Both used the same model.

### Type checker cover

A minimal violation was written for each of the 90 correctness rules that were off and silent. 85 are reported by their rule. The type checker rejects 24 of them, so those stay off. Of the 65 only lint reports, 28 are on trial, 2 are reported by an enforced type-aware rule, 24 are redundant or unusual code, and 11 stay off because they also report code that works.

A later review wrote deliberate code for 16 of the rules then on trial: code that passes the type checker under `--strict` and runs as written. 15 of the 16 rules report it; `no-constant-condition` leaves `while (true)` alone. Eleven came off trial, the last five by the maintainer's choice: `no-sparse-arrays` (a hole left on purpose), `require-yield` (a generator with no rows), `no-empty-pattern` (a parameter taken and ignored), `no-empty-character-class` (a pattern that matches nothing), `oxc/erasing-op` (a product that keeps the sign of zero), `typescript/no-unsafe-unary-minus` (a negated numeric string), `no-cond-assign` (an assignment tested in a condition), `no-ex-assign` (a caught error rewrapped), `no-unsafe-finally` (a `finally` that overrides the result), `typescript/no-for-in-array` (indexes read with `for...in`) and `typescript/no-array-delete` (an element deleted on purpose). Four stay on trial, because a finding of theirs in committed code is still a leftover or runs text as code: `no-debugger`, `no-eval`, `no-unassigned-vars` and `typescript/no-implied-eval`. The other 24 on trial were not tested this way.

The 11 `.mjs` files get no type check, so the 24 rules the type checker covers are uncovered there.

### History

- 211 commits fix something; 184 change JavaScript or TypeScript and were linted at their parent with every rule on.
- 16 fix a pattern a linter could plausibly report. In the older 8, today's rules flag the fixed line in 5: `typescript/no-floating-promises` (#460), `local/restricted-globals` (#521), `local/db-boundaries` (#568 and a follow-up to #583) and `local/no-bare-pipe` (#787). The three local rules were written after their bugs.
- In the newer 8 the rules chosen on the older half flag none. Recall on the newer half is 0 of 8.
- `eslint/preserve-caught-error` flags two of the newer 8. One fix kept the caught error. The other removed it on purpose, because the cause quoted the file it read.
- CI has failed at a lint step twice in 2,605 runs, both before Oxlint. Hooks leave no record, so rules blocked at commit or push are unobserved.
- Of 287 review comments on code, 11 match a lint-shaped keyword. Reviewers report behaviour on a named input.

### typescript-eslint's type-checked preset

`recommended-type-checked` adds 23 type-aware rules. Four are enforced here. On today's tree the other 19 report 476 findings in TypeScript files, none a defect and 2 labelled a hazard. On the Nov 18 parent the 23 report 354, of which one is the unawaited promise the four enforced rules also report. The Nov 18 decision stands.

### Cost

Five runs each, alternating between the old tree and the new, median wall seconds:

| Path | Before | After |
| --- | --- | --- |
| `npm run lint` | 5.2 | 4.8 |
| `npm run web:lint` | 2.4 | 2.3 |
| Oxlint alone, whole tree | 1.57 | 1.59 |
| Pre-commit, 3 staged files | 1.25 | 1.24 |
| `npm run lint:candidates` (new) | | 2.4 |
| `test/lint-rules.test.ts` (new) | | 1.4 |
| Clippy after a source change | 0.9 | 0.9 |

No rule on trial reports anything, so no autofix ran and no source file changed.

### The four paths agree

Four seeded files, one of them under an ignored folder, were linted by each path's own command. Pre-push on the whole tree, `npm run lint` with `npm run web:lint`, and lint-staged with absolute paths report the same five findings and leave the ignored file alone. Pre-push with only scripts changed reports the script's finding.

A commit lints only its staged files, so a finding a change causes in another file waits for pre-push.

### Other linters

| Linter | Blocks | Runs | Findings today |
| --- | --- | --- | --- |
| Knip | yes | `npm run lint`, `npm run web:lint`, pre-push | 0 |
| Clippy, default groups | no, warning step | CI when Rust paths change | 0 |
| ShellCheck | no, warning step | CI, on 13 of 16 tracked scripts | 0 on all 16 |
| actionlint | no | by hand | 0 on 6 workflows |

## Open choices

Each is the maintainer's.

1. **Style rules with no defect evidence.** `no-var`, `prefer-const`, `prefer-rest-params`, `prefer-spread` and `import/no-anonymous-default-export` are enforced and report nothing. Keep them as house style, or drop them.
2. **Accessibility on the player website.** All 36 `jsx-a11y` and 21 `nextjs` rules report nothing on the six files of `apps/web`, and a seeded file trips six of them. Turning them on for `apps/web` costs nothing today.
3. **The warning level.** `--max-warnings 0` makes `warn` block like `error`. Either name every enforced rule `error`, or keep `warn` as an editor hint. Rules on trial already have a step that can't block.
4. **One-time churn.** `vitest/require-to-throw-message` needs 12 hand edits in 9 test files. `typescript/no-unnecessary-condition` has 20 findings: 3 hazards, all `!` assertions in `apps/api/src/lib/search/suggest-rank.ts`, and 8 where following it would break the code.

## Run it again

```sh
npx oxlint --rules -f json                      # the catalog
npx oxlint --print-config                       # the resolved config
LINT_CANDIDATES=1 npx oxlint --print-config     # with the rules on trial
npm run lint:candidates                         # the rules on trial, on the tree
cd apps/api && DATABASE_URL= TEST_DATABASE=pglite npx vitest run test/lint-rules.test.ts
```

Promote a rule on trial, once a finding of its own was read and was a mistake, by moving its name from `CANDIDATES` to the enforced list and its seed from `CANDIDATE_FIXTURES` to `FIXTURES`. The [weekly health report](../../.github/weekly_health.py) counts, by rule, suppressions added and the failed lint jobs that reported it. It reads rule names from the annotations Oxlint writes in CI. Clippy writes none, so a failed Clippy step is counted as a step and its `allow` attributes as suppressions.

## Unverified

- 131 firing rules that Oxlint files under style or restriction were not read.
- Samples for loud pedantic and restriction rules were 6 to 12 findings, not 20.
- Review comments were counted by keyword, not read one by one.
- Type-aware results on old commits used today's dependencies, which inflates `no-unsafe-*` counts there.
- The weekly report reads a failed job's annotations through GitHub's API. That call was run against a past failed job and returned its annotations. No lint step has failed since Oxlint arrived, so reading a rule name from a real one has run only on fixtures. GitHub keeps ten annotations of each level for a step, so a step with more findings can leave a rule uncounted.
- The weekly report names no Clippy lint for a failed step: `gh api` refuses to print a job log, and Clippy writes no annotations.
- The weekly report counts a suppression by its text, so a string that spells one counts too.
- `unicorn/prefer-set-size`, `import/default` and `import/namespace` have no working seed.
- No Clippy lint was checked against the daemon's fix commits.
