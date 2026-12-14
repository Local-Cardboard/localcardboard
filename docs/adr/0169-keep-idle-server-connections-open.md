# Keep idle Postgres pool connections open on the server

Set `LCB_DB_IDLE_CONNECTIONS=keep` on a dedicated server so request pools do not close idle Postgres connections after 20 seconds. Leave the setting unset, empty, or set to `close` for development sites, tests, and verification runs so those environments keep the 20-second idle timeout.

## Why an explicit setting

Each kind of request has a small Postgres pool of its own in [`src/db/client.ts`](../../src/db/client.ts) ([decision 164](0164-each-heavy-kind-of-request-gets-a-pool-of-its-own.md)). With a 20-second `idle_timeout`, every pool goes cold on its own whenever a quiet spell passes. The next request opens a fresh Postgres session, loads PostGIS on first use, and plans its prepared statements again. On a quiet pilot server, a player who reads a page for 20 seconds pays that setup cost on the next click.

On Dec 14, 2026, two production builds on the development machine sat quiet together for 25 seconds, seven times over. The first card page afterwards took a median 26.6 ms when connections closed and 3.5 ms when they stayed open. A shop list went from 20.5 to 3.3 ms, a three-entry deck check from 42.5 to 8.6 ms, a search from 7.1 to 4.0 ms and a suggestion from 5.9 to 2.7 ms. All 70 replies matched.

Development sites and `lcb-verify.sh` copies share one local Postgres server with the test suite. The test runner counts other sessions before choosing how many parallel workers to start ([`test/local-postgres-workers.ts`](../../test/local-postgres-workers.ts)). Keeping the 20-second close there hands connections back before a test run counts them.

Keeping connections open uses an explicit `LCB_DB_IDLE_CONNECTIONS` setting in [`src/lib/env.ts`](../../src/lib/env.ts) rather than `NODE_ENV`. `lcb-verify.sh web prod` also runs with `NODE_ENV=production` and must still hand connections back. Any value other than `close`, `keep`, or empty throws `InvalidSetting`.

## Scope and memory cost

`LCB_DB_IDLE_CONNECTIONS=keep` sets `idle_timeout: null` on all eight request pools opened by `getDb` (`main`, `cards`, `deck`, `search`, `suggest`, `health`, `shops`, and `moxfield`). Passing `null` also prevents postgres.js from reading `PGIDLE_TIMEOUT` or an `idle_timeout` query parameter in `DATABASE_URL`. Imports and publication use `connectForImport`, which opens one `pg` client per session and closes it when done.

By default, the eight request pools open at most 11 Postgres sessions (`main: 1`, `cards: 1`, `deck: 2`, `search: 2`, `suggest: 2`, `health: 1`, `shops: 1`, and `moxfield: 1`). Raising `DATABASE_POOL_MAX` increases only `main`. Each pool opens connections lazily on first query, and those same 11 sessions already exist under load.

[Decision 164](0164-each-heavy-kind-of-request-gets-a-pool-of-its-own.md) measured 4 to 14 MiB per warm session and 19.6 MiB for `cards` with 12 offer plans. [Decision 168](0168-search-standby.md) measured about 11 MB for a `suggest` session holding short-name plans. Across all 11 sessions, keeping them open holds 60 to 160 MiB at those measured sizes, or 352 MiB at decision 164's 32 MiB allowance per session, within the 4 GB server budget that leaves about 1 GB spare.

## Connection lifetime

Leave postgres.js's `max_lifetime` at its default randomized 30 to 60 minutes per connection. Staggered retirement bounds long-term Postgres backend memory growth and triggers `onclose` on the `cards` pool so [`src/db/offer-plans.ts`](../../src/db/offer-plans.ts) clears and re-learns its 12-entry offer plan list over time.

## What health no longer shows

With `keep`, `/api/health` reuses its one open session. Before, it opened a new session after each quiet spell. If Postgres starts refusing new sessions, health can stay `ok` until a connection retires and fails to reopen, up to an hour later. The request pools hold 11 of the 97 sessions Postgres allows, so something else would have to fill the server first.

## Where it is turned on

- [`deploy/check/recover.sh`](../../deploy/check/recover.sh) sets `LCB_DB_IDLE_CONNECTIONS=keep` on the recovered site unit.
- [The server rehearsal guide](../agents/server.md#prepare-the-copy) sets `LCB_DB_IDLE_CONNECTIONS=keep` on the source site unit.
- [`src/tools/lcb-verify.sh`](../../src/tools/lcb-verify.sh) clears `LCB_DB_IDLE_CONNECTIONS` for a copy's site and commands. Name the setting on its `web` command to test `keep`.
- [`vitest.config.ts`](../../vitest.config.ts) clears `LCB_DB_IDLE_CONNECTIONS` so test runs never inherit it from the caller's shell.
- [`.env.example`](../../.env.example) documents `close` (default) and `keep`.
