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

- Nov 21, 2026: typescript-eslint left with ESLint (decision 95), so it no longer holds TypeScript at 6.0. The type-aware lint rules read types through tsrs, a port of TypeScript 7.1 beta; `npm run typecheck` stays on 6.0 until a move of its own.
