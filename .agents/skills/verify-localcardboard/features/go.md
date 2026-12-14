# Shop links

A player opens a shop's website. Local Cardboard counts the visit for that shop.

## Sub-features

- `go-forward` answers a listed shop's slug with `302`, `location` set to the shop's stored website, with letters outside ASCII encoded, and `cache-control: no-store`.
- `go-count` adds one `shop_click` row per player click, with `from` as its page and `printing` as its printing.
- `go-page-none` stores a `from` outside `search`, `card`, `deck` and `shop` as no page.
- `go-printing-none` stores a `printing` that is not a stored printing as no printing, and still counts the click.
- `go-not-counted` forwards a crawler, plain curl, a link preview, an empty `User-Agent`, a prefetch (`Sec-Purpose: prefetch`, `Purpose: prefetch` in any case, or `Next-Router-Prefetch`), a Next.js router fetch with any `RSC` header and a `HEAD` request, and counts none of them.
- `go-timeout` gives 503 when the shop lookup runs out of time.
- `go-lost` still redirects and logs `clickLost` if the write times out.
- `go-unknown` answers an unknown or unlisted slug, or one with a NUL byte (`%00`), with `404` and `cache-control: no-store`, and counts nothing.
- `go-path` gives every reply a [complete link](../../../../docs/api/README.md#follow-a-shop-link). A shop in `/api/shops` has `/api/go?shop=<slug>&from=shop`. A card's shop, a shop price match, a search result's shop and a deck line also name their printing.
- `go-during-search` forwards the player in under one second and counts one click while both Postgres searches wait for stock.

## How to get to it (user POV)

- Open `/api/go?shop=<slug>&from=<page>&printing=<Scryfall ID>` on the production site.
- Read a `goPath` from `/api/shops`, a search result, a card, a shop price match or a deck check. Use it unchanged.

## Driving it with lcb-verify

Preconditions:

- `$V launch --web`, then `$V web prod`, and `$V doctor` exits 0. Read `<port>` from doctor's `prod site` line.
- The route reads Postgres only, so the daemon is not needed.
- Use `curl -q` without `-L` so the redirect stays on the copy.
- Run `FIREFOX='Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0'` in your shell. Every step sends it with `-A "$FIREFOX"` unless the step names another `User-Agent`.

- **Count first.** Run `$V sql clicks "SELECT count(*) FROM shop_click"`. Run it again after each step.
- **Forward and count.** Run `$V run go -- curl -qs -i -A "$FIREFOX" 'http://127.0.0.1:<port>/api/go?shop=board-wipe-owasso&from=search'`. Expect `HTTP/1.1 302 Found`, `location: https://boardwipe.com/` and `cache-control: no-store`. The count is up by 1. `$V sql last "SELECT page, scryfall_id FROM shop_click ORDER BY clicked_at DESC LIMIT 1"` shows `search` and no printing.
- **Script and router.** Repeat the request without `-A "$FIREFOX"`, then with it and `-H 'RSC: 0'`. Both give 302 and neither adds a click.
- **Crawler.** The same request with `-A 'Googlebot/2.1'`. Expect `302` and the count unchanged.
- **Prefetch.** The same request with `-H 'Sec-Purpose: prefetch'` added. Expect `302` and the count unchanged.
- **HEAD.** The same request with `-I` in place of `-i`. Expect `302` and the count unchanged.
- **Unknown shop.** The same request with `shop=nope`. Expect `HTTP/1.1 404 Not Found`, `cache-control: no-store`, a body with `"ok":false` and `"refusal":"not-found"`, and the count unchanged.
- **Page and printing dropped.** The same request with `from=search` replaced by `from=nonsense&printing=00000000-0000-4000-8000-000000000001`. Expect `302`, and one new row with no page and no printing.
- **goPath.** Run `$V run shops -- curl -qs 'http://127.0.0.1:<port>/api/shops'`. Expect board-wipe-owasso's `goPath` to be `/api/go?shop=board-wipe-owasso&from=shop`. Follow it with `-A "$FIREFOX"`. Expect 302 and one new row with page `shop` and no printing.
- **Log.** Run `grep -c '"route":"/api/go"' <run folder>/web.log`. Expect the number of requests sent to `/api/go`. Run `grep -c 'shop=' <run folder>/web.log`. Expect 0.

**While searches wait.** Start from `$V launch --daemon --web` and `$V web prod` for this check. Use a copy with synthetic Lightning Bolt stock at Board Wipe. Stop the daemon after reading the production URL. Keep the default fallback.

```sh
BASE=$($V doctor | awk '/^prod site / {print $3}')
(
  set -e
  $V daemon stop
  trap '$V daemon start' EXIT
  $V run go-during-search -- node deploy/check/blocked-search.mjs "$BASE"
  $V sql last 'SELECT count(*) OVER (), slug, page, scryfall_id FROM shop_click JOIN shop ON shop.id = shop_click.shop_id ORDER BY clicked_at DESC LIMIT 1'
)
```

Expect the same two waiting sessions before and after the 302 to `https://boardwipe.com/`. Check that the click count rose by one. The last click should match the probe's shop, page and printing. All four searches for `bolt` should finish after the lock lifts. Check `web.log` for the Postgres fallback warning and no `"clickLost":true`.

**Lookup and write timeouts.** On the disposable production copy, run these after the other log checks. Each transaction holds a lock only during one request. Use the same `FIREFOX` value as above.

```sh
BASE=$($V doctor | awk '/^prod site / {print $3}')
RUN=$($V doctor | sed -n 's/^run folder //p')
$V sql clicks 'SELECT count(*) FROM shop_click'
$V run go-locks -- env BASE="$BASE" FIREFOX="$FIREFOX" bash -c 'exec psql -X "$DATABASE_URL" -v ON_ERROR_STOP=1' <<'SQL'
BEGIN;
LOCK TABLE shop IN ACCESS EXCLUSIVE MODE NOWAIT;
\! curl -qsSi --max-time 5 -A "$FIREFOX" "$BASE/api/go?shop=board-wipe-owasso"
ROLLBACK;
BEGIN;
LOCK TABLE shop_click IN ACCESS EXCLUSIVE MODE NOWAIT;
\! curl -qsSi --max-time 5 -A "$FIREFOX" "$BASE/api/go?shop=board-wipe-owasso"
ROLLBACK;
SQL
$V run go-errors -- grep '"route":"/api/go"' "$RUN/web.log"
$V sql clicks 'SELECT count(*) FROM shop_click'
```

Check both responses even if psql exits 0. Expect 503 with `late: true` for the blocked lookup, then 302 to Board Wipe with `clickLost: true` for the blocked write. The count stays the same. Keep this log separate from successful [card visits](card-trip.md).

**Under load.** Use the [rehearsal box](../../../../docs/agents/server.md) with a production site on port 3000. The probe reads the box's `rehearsal` database as its `rehearsal` user and the site's request log at `/srv/logs/web.log`. Use the same stock and deck for each run. Run `deploy/check/mixed-load.sh <synthetic-deck-file>` once with the daemon answering and once with it stopped. The file needs 1,000 distinct names, one `1 <name>` per line.

The first line saves the deck, queries and lowest priced stock lines. The probe compares deck and search replies with the idle site. It checks the picture against search and every tied match against Postgres. It follows the first Lightning Bolt match's own `goPath`, which names the matched printing.

For 20 seconds it sends 80 deck checks, 60 searches, five price opens and two shop links per second. Expect 50 Forest and 50 Lightning Bolt requests. Each card's successful opens must have a p95 at or below 500 ms. Expect 40 correct redirects under one second, 40 matching clicks, no lost clicks, no deck timeouts and no wrong offers. Report busy replies and timeouts separately. Compare completed requests per second with the same run on main. Flag a drop above 10%.

## Gotchas

- A query that names `from` or `printing` twice keeps the first. Replace `from=search`, never add a second `from`.
- Use only synthetic decks. The load probe prints the entire deck.
- Run `$V cleanup` and launch again for a run with no clicks.
- A shop's website is from the shop file on Dec 10, 2026. Read `data/shops.json` when a step needs an exact value.
- Time the route only on the production site. The dev site compiles the route on its first request, and its own request log prints the query string into `web.log`.
