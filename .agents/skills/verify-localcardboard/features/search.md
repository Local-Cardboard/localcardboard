# Card search

A player searches for a card, opens its pictured printing and compares shop prices. By default each card needs a matching copy reported at a listed shop in the search area.

## Sub-features

- `search-name` ignores case, accents, punctuation and spaces and supports exact names.
- `search-words` combines filters, alternatives and exclusions.
- `search-paging` reports totals and moves between pages.
- `search-did-you-mean` offers a correction after a miss.
- `search-ignored` skips a term and explains why.
- `search-nothing` explains a kept term that matches nothing.
- `search-refused` explains a search that cannot run.
- `search-each` times several searches separately.
- `search-stock` lists shops and prices and can include cards without reported copies.
- `search-coverage` counts listed shops and those with an accepted stock arrival.
- `search-area` limits distance and lists nearer shops first.
- `search-shop` selects one shop and explains when it falls outside the area.
- `search-endpoint` serves up to 175 results per page without caching.

## How to get to it (user POV)

Run `npm run search -- '<search>'`. Add `--page <n>`, `--page all`, `--ids` or `--place <latitude>,<longitude> --miles <n>`. Use `--each '<search>' '<search>'` to compare searches. Open `/api/search?q=<search>` with optional `page`, `pageSize`, `place` and `miles`.

## Driving it with lcb-verify

Preconditions:

Require `$V doctor` exit 0, over 100,000 printings and made-up stock. Check for Lightning Bolt at two shops within ten miles of the test point (36.154, -95.9928) and Sol Ring at Dragonslayer. Use `$V web prod` for HTTP. Either reader works for basic checks. Use a published daemon for timings and coverage changes. Follow [search path proof](../SKILL.md#prove-the-search-path) and keep [evidence](../SKILL.md#evidence).

### Find a card

Run `$V search` with each argument list. Expect exit 0 unless marked otherwise.

| Arguments | Check |
| --- | --- |
| `bolt` then `BOLT` | Same cards, total and pages. Keep the number left out for lack of copies. |
| `'limdulsvault include:unstocked'` | Lim-Dûl's Vault despite punctuation, spaces and accent. |
| `'!"Lightning Bolt" (s:lea or s:m11) include:unstocked'` | One Lightning Bolt from either set. |
| `'t:goblin c:r mv<=2 include:unstocked'` | Expect red Goblins with mana value at most two. Add `-t:goblin` inside the quotes for zero. |
| `--each 't:elf include:unstocked' 't:goblin include:unstocked' '(t:elf or t:goblin) include:unstocked'` | Three timed lines. The third count is at least the larger of the first two and at most their sum. |
| `--page all --ids 'name:/^Lightning Bolt$/'` | One card, every page. Open the [printing](cards.md) by Scryfall ID and check set, number and name. |
| `'lightnig bolt'` | Zero cards. Run the suggested `$V search 'lightning bolt'` and find Lightning Bolt. |
| `'cube:vintage bolt'` | Same cards as `bolt`. `Ignored` explains the unpublished cube list. |
| `'shop:nosuchshop bolt'` | Zero cards. `Matches nothing` names the unknown shop. |
| `'(order:cmc bolt)'` and `'t:elf)'` | Each exits 1 with `Refused`. Check the option inside brackets and the unmatched closing bracket respectively. The latter also appears under `Ignored`. |

Run `$V search 't:creature include:unstocked'`. Set `P` to the reported last page (at least 2). Repeat with `--page 2` before the query. Expect the same total and page count with no repeated cards. With `--page "$((P+1))"` expect exit 1, no cards and the last page number. With `--page 0` expect exit 1 naming the invalid page.

### Check stock and distance

Run `$V search --page all 'bolt include:unstocked'`. The total increases by the number left out. That many lines say `no matching copies reported`. If none were left out, use a search with both kinds of result.

```sh
$V search 'name:/^Lightning Bolt$/ include:extras'
$V sql bolt-stock "SELECT s.slug, min(l.shop_price)
  FROM stock_line l JOIN shop s ON s.id=l.shop_id JOIN card_printing p USING (scryfall_id)
  WHERE p.name='Lightning Bolt' AND NOT p.content_warning AND p.missing_since IS NULL
    AND l.in_stock AND s.listed GROUP BY s.slug ORDER BY s.slug"
$V search --place 36.154,-95.9928 --miles 10 'name:/^Lightning Bolt$/'
$V search 'shop:dragonslayer-games-tulsa !"Sol Ring"'
$V search --place 36.154,-95.9928 --miles 1 'shop:"board wipe" bolt'
```

- Match the first line of shops and lowest prices to SQL, including extras. A null minimum leaves the price blank.
- Expect `(includes made-up stock)` after every shop that has a `made-up` line and after no other shop. The HTTP reply has no such mark.
- Expect distances in miles, nearest first and none over 10.0. Sol Ring must show only Dragonslayer. Board Wipe must give zero cards and a `Matches nothing` reason with distance and radius.
- Repeat the ten-mile command omitting each area flag and its value in turn. Then try `--place 999,999` and `--miles 0` separately with the other flag valid. Each exits 1 and names the missing flag or valid range.

### Open a result and an old page

```sh
BASE=$($V doctor | awk '/^prod site / {print $3}')
RUN=$($V doctor | sed -n 's/^run folder //p')
AREA='place=36.154,-95.9928&miles=30'
SEARCH="$BASE/api/search"
OLD="q=lightning+order:name+direction:desc+include:unstocked&place=36.154,-95.9928&miles=10&pageSize=2"
$V search --place 36.154,-95.9928 --miles 30 'lightning bolt'
$V run endpoint-search -- curl -qsSi "$SEARCH?q=lightning+bolt&$AREA"
$V run past -- curl -qsSi "$SEARCH?$OLD&page=9999"
$V run typo -- curl -qsSi "$SEARCH?q=lightnig+bolt"
```

Require JSON and `no-store` on every search reply. These three return 200 and `ok: true`.

- Compare cards, shops, prices and total with the command. Each `goPath` names the shop, `from=search` and the pictured `printing.scryfallId`. The lowest price may belong to another printing.
- Expect `page: 9999`, `cards: []` and `lastPage` equal to the positive total divided by two, rounded up. Change only `page` to that last page. Expect one or two cards and the same total.
- The typo has `total: 0`, `lastPage: 1` and `didYouMean.name` of Lightning Bolt.

Compare CLI `Coverage` and HTTP `coverage` with [card and shop counts](cards.md#read-stock-coverage) for the same area and again without an area. Within one area expect unchanged status and counts for `shop:dragonslayer-games-tulsa bolt`, `bolt include:unstocked`, `t:elf -t:elf` and an HTTP page past the end.

```sh
$V run refused -- curl -qsSi "$SEARCH?q=%28"
$V run cap -- curl -qsSi "$SEARCH?q=bolt&pageSize=5000"
$V run area -- curl -qsSi "$SEARCH?q=bolt&miles=10"
$V run endpoint-log -- grep '"route":"/api/search"' "$RUN/web.log"
```

Check the [status rule](../../../../docs/api/README.md#read-a-reply). Require `ok: false`, a message and no coverage. Expect 200 `unpaired-bracket`, then 400 `bad-request` for both the page size outside 1–175 and missing place. Check one new log line per request. Run `$V run privacy -- grep -Ei 'lightning|36[.]154|-95[.]9928' "$RUN/web.log"`. Expect no matches (exit 1). For 503 see [pending work](search-daemon.md#check-a-pending-publication).

### Time broad searches

Each query needs 175 results within 30 miles of the same test point. Use the current production build. Read the new URL after each start.

```sh
$V web start prod LCB_SEARCH_FALLBACK=off
BASE=$($V doctor | awk '/^prod site / {print $3}')
$V run broad-daemon -- env -C ../.. node deploy/check/broad-search.mjs "$BASE" daemon
$V web start prod LCB_SEARCH_SOCKET=
BASE=$($V doctor | awk '/^prod site / {print $3}')
$V run broad-postgres -- env -C ../.. node deploy/check/broad-search.mjs "$BASE" postgres
```

Even on failure, restore with `$V web start prod` and check `$V doctor`. Require daemon activity with fallback off. Compare totals and hashes by query. Record p95 and failures. The [speed targets apply to the rehearsal box](../../../../docs/agents/server.md#time-broad-searches).

### Compare missing and empty reports

Run the [empty delivery recipe](cards.md#compare-a-missing-report-with-an-empty-one) last. Start with all shops reporting. Keep the Lightning Bolt key from [the card check](cards.md#page-and-switch). After removing the report and again after importing the empty list, use both site starts above. Refresh `BASE` and `CARD="$BASE/api/cards/$KEY"` each time. Compare each card reply with the corresponding search.

```sh
for region in "$AREA" "$NEAR" 'place=0,0&miles=1'; do
  $V run coverage -- curl -qfsS "$BASE/api/search?q=lightning+bolt&$region" | jq '.coverage, .total'
done
```

Expect `partial` across `$AREA` after removal, `unknown` in `$NEAR` before delivery and `all-reported` there after it. Neither small-area search finds copies. Check `no-shops` with `place=0,0&miles=1`. Run `$V web start prod` and `$V cleanup` even on failure.

## Gotchas

- Changes affecting every search also require `$V search --every-word`. Investigate zero matches. Refusals, slow searches and missed land-list or exact names fail the check.
- An empty query gives 200 `empty` and a search timeout gives 200 `too-slow`. A full search line gives 503 `busy` with `Retry-After: 1`. Save the failure before retrying.
