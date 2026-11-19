---
status: accepted
date: Oct 27, 2026
---

# postgres.js for application queries and node-postgres for imports

Use postgres.js under Drizzle for application queries. An import uses a dedicated node-postgres client and streams its staging rows with `pg-copy-streams`. That client owns the import's session-level lock under [decision 85](0085-import-runs-wait-for-the-same-source.md).

**Why:** “postgres.js (`postgres`) under Drizzle, chosen for its built-in `COPY` for bulk imports” ([`SPEC.md` as of 1c8831b, “Decisions”](https://github.com/healingpro/localcardboard/blob/1c8831b/SPEC.md#decisions))

**Changes:**

- Nov 19, 2026, narrowed to application queries after the review for [issue #455](https://github.com/Local-Cardboard/localcardboard/issues/455). On PostgreSQL 18, terminating a backend while a save was paused exposed a race in postgres.js 3.4.9. A queued query reconnected the client despite a call to `end()`. The interrupted save wrote on the replacement backend after a newer file committed. A node-postgres client stays bound to one backend, so losing it makes later writes on that client fail. [node-postgres pool clients](https://node-postgres.com/apis/pool#poolconnect)
