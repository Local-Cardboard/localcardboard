---
status: superseded by 0095
date: Oct 27, 2026
---

# ESLint and Prettier

ESLint (Next.js config) for lint, and Oxfmt for formatting (decision 94).

**Why:** not recorded in the repo or its PRs.

**Changes:**

- Nov 21, 2026, narrowed: Oxfmt formats the code in Prettier's place (decision 94). ESLint stays, with `eslint-config-prettier` still turning off its layout rules.
- Nov 21, 2026, superseded by decision 95: Oxlint lints the code in ESLint's place.
