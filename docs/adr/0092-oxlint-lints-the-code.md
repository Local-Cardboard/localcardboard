---
status: accepted
date: Nov 21, 2026
---

# Oxlint lints the code, in ESLint's place

Oxlint checks the code in `npm run lint` and the pre-commit hook, with `oxlint.config.ts`: the rules `eslint-config-next`'s core-web-vitals and typescript presets turned on, by Oxlint's names and at the same severity, and the repository's own. Oxlint's default rules stay off. The four type-aware rules run through tsrs's `tsrs-lint` (`--type-aware`); without tsrs installed, the run fails. Next's rules come from Next's own plugin (`@next/eslint-plugin-next`) and @shadcn/lint's from its plugin, both as Oxlint JS plugins. `oxlint-local-rules.mjs` holds the rules Oxlint lacks or has differently: `exit-code-only`, `restricted-syntax` (ESLint's `no-restricted-syntax`, which takes the same selectors) and `restricted-globals` (ESLint 10's `no-restricted-globals`, which doesn't count a name in a type such as `typeof fetch`). No cache: every run lints every file. Oxlint reads the code's `eslint-disable` comments as its own, so they stay as they are.

**Why:**

- Measured on Nov 21, 2026 on the development machine, held to two cores as CI's runner is: `npm run lint` took 2.65 s (median of 7, 2.58 to 2.78 s), against about 19 s with ESLint (`eslint . --max-warnings 0` without its cache 17.1 s, median of 3, 17.1 to 17.9 s, plus Oxfmt 0.4 s and Knip 1.3 s). Oxlint itself took 1.76 s (median of 7, 1.71 to 1.82 s), 1.27 s without the type-aware rules, and at most 390 MB of memory against ESLint's 2.0 GB.
- It lints the same 319 files, and both pass on the repository. On 56 files of intentional mistakes, one or more for every rule, at the paths whose rules they test, ESLint reported 193 findings across 95 rules and Oxlint the same findings but the 8 below.
- Its departures from ESLint, from those files:
  - `react/no-deprecated` doesn't run (6 findings): Oxlint has no such rule, and eslint-plugin-react can't load without ESLint installed. TypeScript reports React 19's removed calls (`ReactDOM.render`, `hydrate`, `React.createClass`) in TypeScript files; a legacy lifecycle method such as `componentWillMount` on a class component goes unreported. The repository has no class components. `typescript/no-deprecated`, the stand-in Oxlint suggests, reported none of the six and found one other use (`execCommand`).
  - `typescript/ban-ts-comment` checks TypeScript files only (1 finding, in a `.mjs` file). TypeScript doesn't read JavaScript here (`allowJs` is false), so a `@ts-ignore` there hides nothing.
  - `typescript/no-unsafe-declaration-merging` reports the interface but not the class it merges with (1 finding): the same mistake still fails.
  - `react-hooks/config` and `gating` don't run: they check React Compiler options this config never sets. `react/jsx-uses-react` and `jsx-uses-vars` don't run: they only mark names used, which Oxlint's `no-unused-vars` does itself.
  - `no-restricted-properties` and `no-restricted-imports` print the repository's message as the `help:` line under Oxlint's own.
  - The type-aware rules read types through tsrs, a port of TypeScript 7.1 beta, while `npm run typecheck` stays on TypeScript 6.0 (decision 16).
- With no cache there is no stale result, the cost decision 87 took on: a whole run on two cores (1.76 s) takes what ESLint's cached run with nothing changed took on every core.
- The cost: Oxlint calls its JavaScript config experimental, and tsrs is a prerelease (`7.1.0-beta.tsrs4`), so an upgrade can change what they report. ESLint is still installed, unused, as a peer of a package Next's plugin needs: 71 of `bun.lock`'s 656 packages, against 825 before.

**Considered options:**

- Rejected: Oxlint's own Next rules. They would drop ESLint from `bun.lock` entirely (585 packages), but `no-location-assign-relative-destination` is missing, two `pages/_document` rules miss their mistakes and `no-duplicate-head` reports outside `_document` too. Next's plugin cost nothing measurable (1.77 s either way, median of 3).
