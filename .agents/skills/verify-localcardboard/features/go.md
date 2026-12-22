# Shop links

A player chooses a shop link. Check the destination and the click record separately. A 302 can succeed even when the write fails.

## Sub-features

- `go-path` supplies a complete link for each [player action](../../../../docs/api/README.md#follow-a-shop-link).
- `go-forward` redirects to the listed shop's stored website.
- `go-count` records one row with the shop, page and optional printing.
- `go-page-none` stores an unrecognized page as null.
- `go-printing-none` stores an invalid or unknown printing as null.
- `go-not-counted` redirects plain curl, recognized crawlers and previews, empty user agents, prefetches, router fetches and HEAD without counting.
- `go-unknown` refuses a missing, unknown or unlisted shop.
- `go-during-search` forwards and counts while searches wait for stock.
- `go-timeout` returns 503 on a lookup timeout.
- `go-lost` logs a lost write even though the player gets a redirect.

## How to get to it (user POV)

Use the returned `goPath` unchanged for `GET /api/go`. Shop lists and deck shops omit `printing`. Search uses the pictured printing, card details the open printing, and price matches and deck lines their own printing. On 404 refresh the page that supplied the link.

## Driving it with lcb-verify

Preconditions:

- Use a quiet disposable copy with synthetic stock and decks only. Run `$V launch`, then `$V web prod`. Require a passing [doctor](../SKILL.md#api-server) with Postgres only and no API server overrides. Read `BASE` and `RUN` there.
- Request each synthetic shop link once from that local API. Never follow a redirect, contact a shop or retry a shop link, even after a lost reply.

**Take a baseline.** Choose a listed shop. Stop unless its path is `/api/go?shop=<slug>&from=shop`. Compare each 302 `Location` with `new URL(website).href`. Expect an empty body and `Cache-Control: no-store`. Check that header on errors too.

```sh
FIREFOX='Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0'
shops=$($V run listed -- curl -q -fsS "$BASE/api/shops")
read -r SHOP GO WEBSITE < <(jq -er 'first(.shops[]) | [.slug,.goPath,.website] | @tsv' <<<"$shops")
printf '%s\n' "$SHOP" "$GO" "$WEBSITE"
counts() {
  $V sql clicks "SELECT s.slug, c.page, c.scryfall_id, count(*)
    FROM shop_click c JOIN shop s ON s.id=c.shop_id
    GROUP BY GROUPING SETS ((s.slug,c.page,c.scryfall_id), ()) ORDER BY 1,2,3"
}
counts
```

The blank slug gives the total. Compare each result with the previous counts. For a recorded click require **both** the total and the expected group to rise by one. A missing group starts at zero.

**Check exceptions.** Expect no change for the prefetch (302) and missing slug (404, `ok: false`, `not-found`, no Location). The last request gives a 302 and adds one for `SHOP` with both page and printing null.

```sh
$V run prefetch -- curl -q -sSi -A "$FIREFOX" -H 'Sec-Purpose: prefetch' "$BASE$GO"
counts
$V run missing -- curl -q -sSi -A "$FIREFOX" "$BASE/api/go?from=shop"
counts
$V run invalid -- curl -q -sSi -A "$FIREFOX" "$BASE/api/go?shop=$SHOP&from=nonsense&printing=nope"
counts
```

Use the [endpoint tests](../../../../apps/api/test/go-endpoint.test.ts) for other user agents, headers, HEAD, unlisted shops, NUL and unknown IDs.

**While searches wait.** The probe needs a listed `board-wipe-owasso` with a shown Lightning Bolt printing in stock from made-up lines only.

```sh
$V run go-during-search -- env -C ../.. node deploy/check/blocked-search.mjs "$BASE"
counts
```

Require the same two blocked search PIDs before and after a 302 in under a second. Check its destination against Board Wipe's website. Both `clicks` and `matching` must rise by one for the printed slug, results page (`search`) and printing. All four searches must return Lightning Bolt after release.

**Block the lookup, then the write.** Check both HTTP replies even if psql exits successfully. Each lock ends at rollback.

```sh
$V run go-locks -- env BASE="$BASE" FIREFOX="$FIREFOX" SHOP="$SHOP" \
  bash -c 'exec psql -X "$DATABASE_URL" -v ON_ERROR_STOP=1' <<'SQL'
BEGIN;
LOCK TABLE shop IN ACCESS EXCLUSIVE MODE NOWAIT;
\! curl -q -sSi --max-time 5 -A "$FIREFOX" "$BASE/api/go?shop=$SHOP"
ROLLBACK;
BEGIN;
LOCK TABLE shop_click IN ACCESS EXCLUSIVE MODE NOWAIT;
\! curl -q -sSi --max-time 5 -A "$FIREFOX" "$BASE/api/go?shop=$SHOP"
ROLLBACK;
SQL
counts
```

Expect 503 with `timed-out` and no Location, then 302 to the stored website. Neither adds a row. In the log below look for `late: true` then `clickLost: true`.

**Prove recovery.** Request a new shop link from the shop list. Expect 302 and one additional row for `SHOP`, page `shop`, null printing.

```sh
$V run go-forward -- curl -q -sSi -A "$FIREFOX" "$BASE$GO"
counts
$V run go-log -- grep '"route":"/api/go"' "$RUN/web.log"
```

Match one status per request. Only the blocked write should show `clickLost`. Reject query strings, slugs and printing IDs in the log.

**Under load.** Only in an isolated [rehearsal box](../../../../docs/agents/server.md#the-rehearsal-box), run `deploy/check/mixed-load.sh <synthetic-deck-file>` with the daemon up and again with it stopped. Use the production build of the API on box port 3000. Keep the same synthetic deck and stock, including priced Forest and Lightning Bolt at Board Wipe. The probe prints the deck. Use 1,000 distinct card names, one `1 <name>` per line. Leave out Plains, Island, Swamp, Mountain and Forest, which a deck check never counts.

Compare deck and search replies with idle results. Check tied offers against Postgres. Over 20 seconds expect 40 correct redirects under one second, deltas of 40 total and 40 matching card clicks, and zero losses. Expect 50 opens per card and a p95 of at most 500 ms for each card's successful opens. Require no wrong offers or deck timeouts. Report busy replies and timeouts separately. Flag throughput drops over 10% against the same run on main.

## Gotchas

- Repeated parameters use the first value. Keep a returned path intact.
- Save evidence before [cleanup](../SKILL.md#cleanup). A new clone can already contain clicks. Always measure the difference.
