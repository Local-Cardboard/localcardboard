# Search daemon and fallback

Players should find the same cards, shops, prices, warnings and suggestions when Postgres takes over. A shop change must reach search even if publishing the snapshot fails.

## Sub-features

- `daemon-search` serves a command-line search.
- `daemon-suggest` serves command-line suggestions.
- `daemon-standby` keeps searches on the verified generation after the primary stops.
- `daemon-site` serves both player routes.
- `daemon-same` matches Postgres results.
- `daemon-fallback` keeps search working through Postgres.
- `daemon-fallback-off` reports the daemon failure.
- `daemon-site-fallback` keeps both routes working during an outage.
- `daemon-reconnect` restores dev site lookups without a site restart.
- `daemon-pending` bypasses a stale snapshot and returns 503 with fallback off.
- `daemon-reload` publishes a change to shop visibility and retries a failed refresh on replay.

## How to get to it (user POV)

Run `npm run search -- bolt` or `npm run suggest -- lightn`. Open `/api/search?q=bolt` and `/api/suggest?q=lightn`. The run supplies `LCB_SEARCH_SOCKET` and clears the standby socket. Use the [standby rehearsal](../../../../docs/agents/server.md#check-the-search-standby) for two readers.

## Driving it with lcb-verify

Preconditions:

Use the baseline with a current publication and a priced Lightning Bolt at Board Wipe. Use a shell with `LCB_SEARCH_FALLBACK` unset. Follow [search path proof](../SKILL.md#prove-the-search-path) and save [evidence](../SKILL.md#evidence) before restarts. The outage check uses dev to test reconnection.

### Stop the daemon and recover

```sh
RUN=$($V doctor | sed -n 's/^run folder //p')
BOLT='name:/^Lightning Bolt$/'
LCB_SEARCH_FALLBACK=off LCB_VERIFY_LABEL=bolt-daemon $V search "$BOLT"
LCB_SEARCH_FALLBACK=off $V run suggest-daemon -- npm run -s suggest -- lightn
```

Require daemon activity for each lookup. Expect one Lightning Bolt with shops and prices, then ten names with Lightning Bolt among the prefixes and none confident.

```sh
$V web start
BASE=$($V doctor | awk '/^dev site / {print $3}')
$V daemon stop
LCB_VERIFY_LABEL=bolt-fallback $V search "$BOLT"
LCB_SEARCH_FALLBACK=off $V search "$BOLT"
```

Keep the socket configured. Compare the two successful searches' full stdout. The last command must exit 1 with a socket error and no cards.

```sh
check_search_routes() {
  $V run "suggest-$1" -- curl -qsSi "$BASE/api/suggest?q=lightn"
  $V run "search-$1" -- curl -qsSi "$BASE/api/search?q=lightning+bolt&place=36.154,-95.9928&miles=30"
}
check_search_routes fallback
$V run fallback-log -- grep -E 'Trying Postgres instead|"route":"/api/(search|suggest)"' "$RUN/web.log"
```

Expect 200 on both routes. Save the route lines and any fallback warning before restarting.

```sh
$V web start LCB_SEARCH_FALLBACK=off
BASE=$($V web status | awk '/^dev site / {print $3}')
$V run down -- curl -qsSi "$BASE/api/suggest?q=sol+ri"
```

Require 503, `no-store`, `ok: false` and `refusal: "unavailable"`. Note the PID from `$V web status`. Keep this site running.

```sh
$V daemon start
$V doctor
check_search_routes recovered
```

Check the published generation, unchanged site PID and daemon activity for both requests. Require 200 again. Compare parsed JSON with the fallback replies, including list order. All four must have `ok: true`.

- Suggestions have `mode: "name"`, `query: "lightn"`, the command's ranked names, `confident: false` and an hour of caching.
- Search has `no-store` and includes Lightning Bolt with the same shops, prices and warnings in both runs.

Even on failure, restart any stopped daemon and run `$V web start` to clear the override.

### Check a pending publication

Use `$V web prod` and `SHOP=board-wipe-owasso`. Keep the [original quote and shop link](card-trip.md#reopen-the-original-price) from a successful card trip. Confirm `unchanged` before hiding the shop. Keep the daemon running throughout.

```sh
RUN=$($V doctor | sed -n 's/^run folder //p')
Q='shop:board-wipe-owasso !"Lightning Bolt"'
LCB_SEARCH_FALLBACK=off $V search "$Q"
```

Require Board Wipe. Do only the hide step of the [shop import](../../../../docs/agents/journeys.md#publish-stock). Require a published stock refresh. Repeat the search immediately. Expect no cards and a shop warning. Check the saved quote and link while hidden. Expect `unavailable`, 404 on the link and no new click.

```sh
$V run relist -- env LCB_SEARCH_SNAPSHOT= npm run -s import:shops -- data/shops.json
```

Require exit 1 **after commit**. Leave publication pending.

```sh
$V doctor
REVISIONS="SELECT import_run.id, status, search_revision, published_at, revision, published_revision
  FROM import_run CROSS JOIN search_publication WHERE source='shops'
  ORDER BY started_at DESC, import_run.id DESC LIMIT 3"
$V sql pending "$REVISIONS"
LCB_VERIFY_LABEL=pending-pg $V search "$Q"
LCB_SEARCH_FALLBACK=off LCB_VERIFY_LABEL=pending-off $V search "$Q"
```

Record the successful relist’s ID. Its `search_revision` exceeds `published_revision` and `published_at` is null. Postgres shows Board Wipe. With fallback off require exit 1, `search publication is pending or unverified` and no cards.

```sh
$V web start prod LCB_SEARCH_FALLBACK=off
BASE=$($V doctor | awk '/^prod site / {print $3}')
$V run pending-health -- curl -qsSi "$BASE/api/health"
$V run pending-search -- curl -qsSi "$BASE/api/search?q=lightn"
$V run pending-suggest -- curl -qsSi "$BASE/api/suggest?q=lightn"
```

Expect health 200, `ok: false`, daemon `stale` and `searches: "unavailable"`. Both player routes must return 503, `no-store`, `ok: false`, `refusal: "unavailable"` and `The search daemon is unavailable right now. Try again later.`

```sh
$V web start prod
BASE=$($V doctor | awk '/^prod site / {print $3}')
$V run stale -- curl -qsSi "$BASE/api/health"
$V run retry -- npm run -s import:shops -- data/shops.json
LCB_SEARCH_FALLBACK=off LCB_VERIFY_LABEL=retried $V search "$Q"
$V sql retried "$REVISIONS"
$V run idle -- npm run -s searchd:publish -- --out "$RUN/search.lcb-snap.bin" --socket "$RUN/search.sock"
sleep 6
$V run fresh -- curl -qsSi "$BASE/api/health"
```

Before replay expect health 200, `ok: false`, `stale` and `searches: "postgres"`. The unchanged file publishes the pending stock revision. Verify Board Wipe returns through the daemon. The original save now has a publication date, the retry has no new revision and both counters agree. The next publish returns `idle`. After the health cache expires expect 200, `ok: true` and `searches: "daemon"`. Reopen the original quote and expect `unchanged`.

## Gotchas

- Restarting the daemon rebuilds its snapshot and can erase the failure under test. If interrupted, save evidence, clear site overrides and [clean up](../SKILL.md#cleanup) before starting over.
- A late [suggestion](suggest.md) cannot establish fallback or recovery.
