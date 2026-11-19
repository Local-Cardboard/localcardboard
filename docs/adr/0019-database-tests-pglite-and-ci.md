---
status: accepted
date: Oct 27, 2026
---

# Database tests on real Postgres in CI and where a machine has one, PGlite otherwise

CI runs database tests against real Postgres + PostGIS and is the source of truth. Locally they run on the machine's own Postgres when its socket is there, and on PGlite otherwise or when asked with `TEST_DATABASE=pglite`

**Why:**

- “The first CI run caught a bug PGlite can't show: postgres.js JSON-encodes a value it sees typed as `jsonb`, so sets and symbols were stored as one long string.” ([PR #17](https://github.com/healingpro/localcardboard/pull/17))
- “the local Postgres you chose, with decision 19 widened to match.” ([PR #51](https://github.com/healingpro/localcardboard/pull/51))

**Changes:**

- Oct 29, 2026, widened: on the development machine they may also run against its local Postgres, decision 76
- Nov 19, 2026, changed: a bare `npm test` uses the local Postgres when `/var/run/postgresql/.s.PGSQL.5432` exists, on a database it makes for the checkout and drops. Measured on the development machine: the whole suite took 152 s on PGlite (median of 5), used about 10.5 GB of memory and skipped 14 tests, against 40 s on its Postgres
