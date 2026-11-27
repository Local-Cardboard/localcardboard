---
status: accepted
date: Nov 25, 2026
---

# Moxfield calls are spaced by a one-row Postgres table and a monotonic gate in each process, and no deck is cached

Two locks space Moxfield calls, and both must allow a call before it is sent. In each process, a gate on Node's monotonic clock (`src/lib/moxfield/gate.ts`) starts a call no sooner than 1,100 ms after the previous call ended, lets a few callers wait a few seconds at most, and gives a second request for a deck already in flight the same answer instead of a call of its own. Across processes and restarts, a table in Postgres with one row, `moxfield_pace`, holds when the next call may start, a lease on the call in flight, and a pause. A call takes the row in one short transaction with `SELECT ... FOR UPDATE` (`claimMoxfieldSlot` in `src/lib/moxfield/pace.ts`), sets an 8-second lease and commits before it sends, and a second short transaction after the answer clears the lease, sets the next start to 1,100 ms on, and sets a pause after a 429, Cloudflare's 403, a 5xx or a timeout. No connection is held while the call is out. A pause holds across a restart and works the same whether the site runs on bare Node or in Docker. No deck is cached, in memory or in the database.

**Why:**

- At most one call a second, or Moxfield's firewall bans our server's address and revokes the user-agent (Moxfield's terms, Nov 6, 2026, `docs/architecture.md` §6). 1,100 ms leaves 100 ms for clocks that disagree. Counting from the end of one call to the start of the next keeps two calls a second apart even when the first is slow.
- Whether production runs bare Node or Docker is not decided (Ronny, Nov 24, 2026), and a pause must survive a restart (Ronny, Nov 24, 2026, so that a deploy a minute after a 429 cannot call Moxfield again). A file on disk or a Unix socket depends on how the containers are laid out. Postgres is already on the server (decision 2), and a rolling deploy's two processes both reach it.
- Each transaction takes about a millisecond, and the lease frees the row if a process dies mid-call. Holding a lock open for a call of up to 5 seconds would tie up a connection, and this server allowed 20 (60 since Nov 27, 2026, 57 of them for non-superusers).
- The monotonic clock can't jump when the wall clock is set, and the gate answers without a query while calls come too fast.
- Moxfield answers `cache-control: no-store` (`docs/research/moxfield-api.md`, "The response"). Players may check unlisted decks, which must not be kept (decision 126). A deck's prices change between two calls, so a cached copy is stale anyway.
- Coalescing two requests for one deck in flight spends one call for both, and keeps nothing once the call ends.

**Considered options:**

- Rejected: the gate in each process alone. A restart forgets a pause, and two processes during a deploy each send.
- Rejected: a file on disk or an abstract Unix socket. Each depends on the container layout that is not decided.
- Rejected: Redis or a queue service. It is a second service on one server to space one call a second.
- Rejected: a Postgres advisory lock held over the call. It ties up a connection for up to 5 seconds.
- Rejected: a short cache of decks. Moxfield asks for none, and it would store unlisted decks.

The costs:

- Every call costs two short transactions on the database the site uses.
- A process that dies mid-call blocks every Moxfield call for up to 8 seconds, until its lease ends.
- A player who sends the same Moxfield link twice, once the first call has ended, spends two calls.

**Changes:**

- Nov 27, 2026, corrected (LOC-91; Ronny raised the server's connection limit from 20 to 60): this server allows 60 connections, 57 of them to non-superusers. The decision stands, as a lock held through a call of up to 5 seconds still ties up a connection the site shares with every other session.
