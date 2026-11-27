---
status: accepted
date: Nov 27, 2026
---

# The app's database pool closes a connection after 20 seconds idle, and keeps 10 at most

`getDb()` in `src/db/client.ts` gives its postgres.js pool `idle_timeout: 20`. A connection that has run nothing for 20 seconds closes, and the next query opens a new one. A connection inside a transaction is never closed by it. The pool keeps postgres.js's default of 10 connections at most.

**Why:** Linear LOC-121. postgres.js 4.1.1 never closes an idle connection by default (`idle_timeout: null`), so each connection lived until `max_lifetime`, 30 to 60 minutes. A dev site or a verify run's site kept its connections that long after its last page. A test run on the shared server counts other sessions' connections as it starts (`test/local-postgres-workers.ts`), so it then started fewer workers. Measured on Nov 27, 2026 with the real `getDb()` against a copy of the card database, on a busy machine:

- Ten searches at once left 8 connections open for the whole minute watched. With the timeout, all 10 were open at 18 seconds and gone at 20.
- A reconnect costs the next search a fresh backend. Warm and reconnect runs alternated, 20 of each: `SELECT 1` took 3.5 ms longer, and a real search 17 to 79 ms longer at the median, depending on the search and the machine's load.
- A transaction that paused 25 seconds between two statements stayed on one backend and committed. postgres.js skips a connection with a query in flight or held by a transaction (`node_modules/postgres/src/pool.js`, `idle` and `idled`).
- `npm run search` and `npm run deck` still exit in about 2 seconds. Closing a connection clears its idle timer.

**Considered options:**

- Rejected: 10 seconds, node-postgres's default. It gives connections back sooner, but a player who reads a page of results for longer than that pays the reconnect on the next search.
- Rejected: a minute or more. A dev site would hold its connections through the start of the next test run.
- Rejected: a smaller `max`. Ten searches at once took a median 1242 ms with 10 connections and 1520 ms with 3. The idle connections were the problem, not the peak, and production's Postgres size isn't decided yet.
