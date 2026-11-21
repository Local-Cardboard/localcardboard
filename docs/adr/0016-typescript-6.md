---
status: accepted
date: Oct 27, 2026
---

# TypeScript 6.0 until typescript-eslint supports TypeScript 7

TypeScript 6.0.x until typescript-eslint supports TS 7

**Why:**

- “TS 7 has no compiler API yet, so typescript-eslint can't support it.” ([`SPEC.md` as of 1c8831b, “Decisions”](https://github.com/healingpro/localcardboard/blob/1c8831b/SPEC.md#decisions))
- “(6.0.3 is the newest that typescript-eslint accepts)” ([`SPEC.md` as of 1c8831b, “Versions”](https://github.com/healingpro/localcardboard/blob/1c8831b/SPEC.md#versions))

**Changes:**

- Nov 21, 2026: typescript-eslint left with ESLint (decision 95), so it no longer holds TypeScript at 6.0. The type-aware lint rules read types through tsrs, a port of TypeScript 7.1 beta; `next build` still type-checks with 6.0.
- Nov 21, 2026: `npm run typecheck`, the command CI's Typecheck step runs, checks with Bun's checker (`bun check --no-script`) instead of `tsc --noEmit`, in about 0.2 s against about 7 s. CI's Build step still type-checks the whole project, tests included, with TypeScript 6.0 (`next build` prints `Running TypeScript` and fails on a planted error), so an error Bun's checker misses still fails CI before `main`. On 37 planted errors and 19 more that lean on library types, `tsc --noEmit` and `bun check --no-script` reported the same file, line, column and code. The pre-push hook checks with tsrs, a third checker; a disagreement among the three found later is a bug against this entry.
