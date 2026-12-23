# Health

Check whether a player can still search and get suggestions when a reader or Postgres fails.

## Sub-features

- `health-ok` checks that the reader serves the published generation and answers a test search.
- `health-standby` checks each reader during failover.
- `health-daemon-down` checks fallback and recovery.
- `health-daemon-stale` catches an unverified revision.
- `health-daemon-unused` covers a site without a socket.
- `health-postgres-down` covers a failed read or missing setting.
- `health-kept` checks sharing and expiry.
- `health-no-store` checks caching headers.
- `health-plain` checks for private details.

## How to get to it (user POV)

Open `/api/health` and compare it with a search and suggestions for `bolt`.

## Driving it with lcb-verify

Preconditions:

Use a quiet disposable copy with Lightning Bolt in stock and `LCB_SEARCH_FALLBACK` unset. Run `$V launch --daemon`, then `$V web prod`. Require `$V doctor` to exit 0.

```sh
RUN=$($V doctor | sed -n 's/^run folder //p')
probe() {
  BASE=$($V web status | awk '/^prod site +http/ {print $3}')
  [ -n "$BASE" ] || return 1
  local path
  for path in health 'search?q=bolt' 'suggest?q=bolt'; do
    $V run "${path%%\?*}-$1" -- curl -q -sSi -w '\ntime_total=%{time_total}\n' "$BASE/api/$path" || return
  done
}
```

Run the rows in order. Match checks by name. Save relevant `$RUN/web.log` lines before each site restart. It clears the log and replaces all overrides.

Before changing `DATABASE_URL`, run `$V sql absent "SELECT NOT EXISTS (SELECT FROM pg_database WHERE datname='lcb_missing')"`. Skip the entire missing row unless it returns `t`. Never drop an existing database.

| Command | Health HTTP | `ok` | `postgres` | `daemon` | `searches` |
| --- | --- | --- | --- | --- | --- |
| `probe baseline` | 200 | true | ok | ok | daemon |
| `$V daemon stop && sleep 6 && probe down` | 200 | false | ok | failed | postgres |
| `$V web start prod LCB_SEARCH_FALLBACK=off && probe off` | 200 | false | ok | failed | unavailable |
| `$V daemon start && sleep 6 && probe up` | 200 | true | ok | ok | daemon |
| `$V web start prod LCB_SEARCH_SOCKET= && probe unused` | 200 | true | ok | unused | postgres |
| `$V web start prod LCB_SEARCH_FALLBACK=of && probe invalid` | 200 | false | ok | failed | unavailable |
| `$V web start prod DATABASE_URL=postgresql:///lcb_missing && probe missing` | 503 | false | failed | stale | unavailable |
| `$V web start prod DATABASE_URL= && probe empty` | 503 | false | failed | stale | unavailable |
| `$V web start prod && probe restored` | 200 | true | ok | ok | daemon |

- Require `Cache-Control: no-store` on every health reply, including 503. Reject paths, PIDs, connection details and error text in the body.
- When `searches` is `unavailable`, require [503 unavailable](../../../../docs/api/README.md#refusals) and `no-store` from both player routes. Otherwise require 200, `ok: true` and matching cards or names.
- Expect one log line per health request and `late: false` at baseline. For bad settings or database failures, look for the setting name or Postgres code. A publication warning may mention a retry. Reject raw queries, secrets and driver messages.
- On failure, restart any stopped daemon and run the restored row to clear overrides.

### Concurrent requests

```sh
grep -c '"route":"/api/health"' "$RUN/web.log"
$V run burst -- sh -c 'seq 50 | xargs -P 50 -I{} curl -q -sS -o /dev/null -w "%{http_code}\n" "$1/api/health"' sh "$BASE"
grep -c '"route":"/api/health"' "$RUN/web.log"
```

Require 50 HTTP 200s and 50 new log lines. This proves availability only. Run `npm test -- test/health.test.ts` [outside the copy](../../../../docs/agents/testing.md) to check one shared Postgres read and test search, broken replies from either reader and expiry at 5 s.

### Publication and standby

- Follow [pending publication and replay](search-daemon.md#check-a-pending-publication). Before replay require 200, `ok: false` and `stale`. Check both fallback settings without restarting the daemon. After replay and expiry require baseline health and confirm the shop is visible again.
- In an isolated [standby rehearsal](../../../../docs/agents/server.md#check-the-search-standby), freeze the primary. Require 200, `ok: false`, `daemon` failed, `standby` ok and `searches: "daemon"`. Always resume the primary and verify both readers return to `ok`.

## Gotchas

- The site caches health for 5 s from the start of the checks. Hits do not extend it. Wait 6 s after changes unless the site restarts, clearing its cache.
- Health checks share a 2 s limit. `late` records whether checks were still pending at that limit. Record curl's `time_total` in seconds separately. It can exceed 2 s.
- A reachable daemon reads `stale` when Postgres cannot confirm its generation.
- A pooled connection can still work when new connections fail. Check a fresh session as the site user if results disagree.
