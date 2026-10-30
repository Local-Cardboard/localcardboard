---
status: accepted
date: Oct 27, 2026
---

# Database tests on PGlite locally, real Postgres in CI

Database tests run locally on PGlite; CI runs them against real Postgres + PostGIS and is the source of truth

**Why:**

- “The first CI run caught a bug PGlite can't show: postgres.js JSON-encodes a value it sees typed as `jsonb`, so sets and symbols were stored as one long string.” ([PR #17](https://github.com/healingpro/localcardboard/pull/17))
- “the local Postgres you chose, with decision 19 widened to match.” ([PR #51](https://github.com/healingpro/localcardboard/pull/51))

**Changes:**

- Oct 29, 2026, widened: on the development machine they may also run against its local Postgres, decision 76
