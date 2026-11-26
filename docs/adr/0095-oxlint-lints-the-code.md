---
status: accepted
date: Nov 21, 2026
---

# Oxlint lints the code, in ESLint's place

Oxlint checks the code in `npm run lint` and the pre-commit hook, with `oxlint.config.ts`: the rules `eslint-config-next`'s core-web-vitals and typescript presets turned on, by Oxlint's names and at the same severity, and the repository's own. Oxlint's default rules stay off. The four type-aware rules run through tsrs's `tsrs-lint` (`--type-aware`); without tsrs installed, the run fails. Next's rules come from Next's own plugin (`@next/eslint-plugin-next`) and the design-system rules from outtrue (decision 130; `@shadcn/lint` until then), both as Oxlint JS plugins. `oxlint-local-rules.mjs` holds the rules Oxlint lacks or has differently: `exit-code-only`, `restricted-syntax` (ESLint's `no-restricted-syntax`, which takes the same selectors), `restricted-globals` (ESLint 10's `no-restricted-globals`, which doesn't count a name in a type such as `typeof fetch`), `react-no-deprecated` (eslint-plugin-react's `no-deprecated`, against the installed React's version), `react-class-display-name` (eslint-plugin-react's `display-name` for a class component without a name, which Oxlint's `react/display-name` never reports) and `ban-ts-comment` (typescript-eslint's, with its default options). The rules ported from ESLint, eslint-plugin-react and typescript-eslint carry those projects' copyright lines and MIT notice at the top of the file, as their license asks of a copy. Oxlint's own `typescript/ban-ts-comment` checks TypeScript files only, reports a `@ts-nocheck` below the first statement, which TypeScript ignores, and counts a description's length in UTF-16 code units, so `🎉🎉` passes as three or more. No cache: every run lints every file. Oxlint reads the code's `eslint-disable` comments as its own, so they stay as they are.

**Why:**

- Measured on Nov 21, 2026 on the development machine, held to two cores as CI's runner is: `npm run lint` took 2.54 s (median of 7, 2.49 to 2.59 s), against about 19 s with ESLint (`eslint . --max-warnings 0` without its cache 17.1 s, median of 3, 17.1 to 17.9 s, plus Oxfmt 0.4 s and Knip 1.3 s). Oxlint itself took 1.43 s (median of 5, 1.40 to 1.47 s), 0.95 s without the type-aware rules, and at most 400 MB of memory against ESLint's 2.0 GB. The two local React and `@ts-` rules add 0.03 s (`npx oxlint`, median of 9: 1.71 s against 1.68 s), and `react-class-display-name` nothing measurable (median of 9: 1.73 s either way, runs spread over 0.1 s).
- It lints the same 319 files, and both pass on the repository. On 64 files of intentional mistakes, one or more for every rule, at the paths whose rules they test, ESLint reported 239 findings across 95 rules and Oxlint 240, the same findings but 1 only ESLint reported and 2 only Oxlint did, below. On 11 more files of 71 classes, named and not, with and without a `displayName` (a member, `K.displayName`, `ui.K.displayName`), ESLint reported 30 missing display names and Oxlint the same 30, plus 1 in a `.cjs` file.
- Its departures from ESLint, from those files:
  - `typescript/no-unsafe-declaration-merging` reports the interface but not the class it merges with (1 finding): the same mistake still fails.
  - `react-class-display-name` counts a `displayName` member toward the nearest component class around it; eslint-plugin-react stops at the nearest component of any kind, so a function component between the two would take it. It looks `K` of `K.displayName` up in the scopes around it, without the plugin's extra look into the first scope inside each. Neither showed in those files.
  - React's rules run on `.cjs` files too, which eslint-config-next leaves out (2 findings). The repository has none.
  - `react-hooks/config` and `gating` don't run: they check React Compiler options this config never sets. `react/jsx-uses-react` and `jsx-uses-vars` don't run: they only mark names used, which Oxlint's `no-unused-vars` does itself.
  - `no-restricted-properties` and `no-restricted-imports` print the repository's message as the `help:` line under Oxlint's own.
  - The type-aware rules read types through tsrs, a port of TypeScript 7.1 beta, while `next build` type-checks with TypeScript 6.0 and `npm run typecheck` with Bun's checker (decision 16).
- With no cache there is no stale result, the cost decision 87 took on: a whole run on two cores (1.43 s) takes what ESLint's cached run with nothing changed took on every core.
- The cost: Oxlint calls its JavaScript config experimental, and tsrs is a prerelease (`7.1.0-beta.tsrs4`), so an upgrade can change what they report. ESLint is still installed, unused, as a peer of a package Next's plugin needs: 71 of `bun.lock`'s 656 packages, against 825 before.

**Considered options:**

- Rejected: eslint-plugin-react as an Oxlint JS plugin, for `no-deprecated` and `display-name`. It loads with ESLint installed and reported what ESLint did, given React's version in `settings.react.version` (Oxlint takes a number, not `"detect"`), but it adds 162 packages (`bun.lock` 656 to 818) and 0.27 s on two cores (`npx oxlint`, median of 9: 1.97 s against 1.70 s). `typescript/no-deprecated`, the stand-in Oxlint suggests, reported none of six deprecated calls and found one other use (`execCommand`).
- Rejected: Oxlint's own Next rules. They would drop ESLint from `bun.lock` entirely (585 packages), but `no-location-assign-relative-destination` is missing, two `pages/_document` rules miss their mistakes and `no-duplicate-head` reports outside `_document` too. Next's plugin cost nothing measurable (1.77 s either way, median of 3).

**Changes:**

- Nov 25, 2026, decision 130: outtrue's plugin replaces `@shadcn/lint`'s.
