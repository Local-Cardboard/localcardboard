# Open a picture and check a shop price

A player opens a card, checks a shop's price for two copies and follows the matched printing's link. The default, the search picture and the priced printing can all differ.

## Sub-features

- `card-picture` opens the suggestion's card key, selects the search picture and [switches printings](cards.md).
- `card-offer` checks the original shop price and matching copies.
- `card-retry` retries eligible reads and never repeats a counted visit.
- `card-visit` checks an exact deck and follows the match's link once.

## How to get to it (user POV)

Use the [standalone client](../../../../docs/api/cards.md#try-the-client). It calls `GET /api/suggest`, `GET /api/search`, both card routes, `POST /api/deck` and `GET /api/go`.

## Driving it with lcb-verify

Preconditions:

- Start with a fresh disposable copy, made-up stock and a current daemon. Run `$V web prod`. Use a fresh Bash shell, jq and **Node 26 only**. The client refuses Bun, which can repeat a counted visit after connection loss.
- Use only this run's loopback site. `run_trip` saves a new random marker as the shop's phone in the copy. The client stops unless `GET /api/shops` shows it, so a site that reads another database never gets the visit. The phone stays changed until cleanup.
- Count clicks before and after every run, even on failure. **Never follow the redirect or replay a visit**, even after a lost reply. Save `web.log` before restarts. Read `BASE` again after each restart.

```sh
SHOP=board-wipe-owasso
RUN=$($V doctor | sed -n 's/^run folder //p')
AREA='place=36.154,-95.9928&miles=30'
QUERY='q=name%3A%2F%5ELightning%20Bolt%24%2F'
$V sql sources "SELECT source, arrived_at FROM stock_arrival WHERE shop_id=(SELECT id FROM shop WHERE slug='$SHOP')
  UNION ALL SELECT source, started_at FROM import_run WHERE source='stock:$SHOP'"
$V sql pre "SELECT s.website, p.scryfall_id, l.finish, l.condition, l.lang, l.quantity, l.shop_price, l.source
  FROM stock_line l JOIN card_printing p USING (scryfall_id) JOIN shop s ON s.id=l.shop_id
  WHERE s.slug='$SHOP' AND s.listed AND p.name='Lightning Bolt' AND l.in_stock ORDER BY l.shop_price"
$V web start prod LCB_SEARCH_FALLBACK=off
BASE=$($V doctor | awk '/^prod site / {print $3}')
$V run search -- curl -qfsS "$BASE/api/search?$AREA&$QUERY" |
  jq --arg shop "$SHOP" '.cards[] | [.cardKey, .printing.scryfallId, (.shops[] | select(.slug==$shop))]'
```

Require only a `made-up` arrival and no prior file imports. Choose a shop with one in-stock Bolt line and at least two copies at its `lowestShopPrice` from search. Repeat the checks if you change `SHOP`. Only Board Wipe works for the pending publication recipe.

```sh
clicks() { $V sql "$1" 'SELECT count(*) FROM shop_click'; }
run_trip() (
  clicks before >&2 || exit
  trap 'clicks after >&2' EXIT
  marker=$(</proc/sys/kernel/random/uuid)
  $V sql mark "UPDATE shop SET phone='$marker' WHERE slug='$SHOP'" >&2 || exit
  $V run "$1" -- env -u DATABASE_URL -u LCB_SEARCH_SOCKET -u LCB_SEARCH_SNAPSHOT \
    node ../../docs/api/card-trip.ts "$BASE" "$SHOP" "$marker"
)
trip=$(run_trip trip)
jq -e 'select(.step=="visit" and .status==302 and .other!=null and .other!=.picture)' <<<"$trip"
KEY=$(jq -er .cardKey <<<"$trip")
$V run default -- curl -qfsS "$BASE/api/cards/$KEY?$AREA" |
  jq '[.printing.scryfallId, .printings[0].scryfallId, [.shops[].slug], .printing.images[0].urls.grid]'
$V sql latest 'SELECT s.slug, c.page, c.scryfall_id,
  c.scryfall_id IN (SELECT l.scryfall_id FROM stock_line l
    WHERE l.shop_id = s.id AND l.in_stock AND l.quantity >= 2) AS stocked
  FROM shop_click c JOIN shop s ON s.id = c.shop_id ORDER BY c.clicked_at DESC LIMIT 1'
$V run trip-log -- cat "$RUN/web.log"
```

Stop unless the trip reaches `visit`. Require [daemon activity](../SKILL.md#prove-the-search-path) for suggestion and search. Check the log for one visit, no `clickLost` and no search text, coordinates or deck list.

- Compare `opened` with the [default](cards.md#page-and-switch) and first summary. Match `openedAt` to its shop slugs and `pictures` to its grid URL. Plain search skips extras. Compare `picture` with the search printing for that key. Check that `other` is a different shown printing.
- Compare `offer.matches[0]` with `pre` by ID, finish, condition, language, quantity and price. Require `madeUp: true` and `pricedSubtotal` twice the quoted price.
- Check the 302 against the stored website. Expect one new click for `SHOP`, page `card`, the match's ID and `stocked` true.

### Check interruptions

Run the [client tests](../../../../apps/api/test/card-trip.test.ts) [outside the copy](../../../../docs/agents/testing.md) with `npm test -- test/card-trip.test.ts`. If using a loopback proxy, keep redirects off. A dropped search reply allows one retry. A lost shop reply must stop the client.

For a separate [fallback](search-daemon.md) trip before changing stock, run `$V web start prod`, reread `BASE` and run `$V daemon stop`. Use `fallback=$(run_trip fallback)` once. Expect the same picture, warnings, offer, subtotal and redirect, one new click and a fallback warning. Save the log. Even on failure, run `$V daemon start` and `$V doctor` or [clean up](../SKILL.md#cleanup).

### Reopen the original price

Save the paths and click count from the original `trip` before changing availability. A new trip starts a new search and cannot check an old quote.

```sh
PICTURE=$(jq -er .picture <<<"$trip")
PRICE=$(jq -er .offer.previousPrice <<<"$trip")
GO=$(jq -er '.offer.matches[0].goPath' <<<"$trip")
PATH_TO_CARD="/api/cards/$KEY?printing=$PICTURE&$AREA"
QUOTE="$PATH_TO_CARD&shop=$SHOP&price=$PRICE&$QUERY"
clicks baseline
$V run picture -- curl -qfsS "$BASE$PATH_TO_CARD" | jq '.printing.scryfallId, .shops'
$V run quote -- curl -qfsS "$BASE$QUOTE" | jq '.printing.scryfallId, .shops, .offer'
$V run incomplete-price -- curl -qsSi "$BASE$PATH_TO_CARD&shop=$SHOP&q=bolt"
$V run refused-price -- curl -qsSi "$BASE$PATH_TO_CARD&shop=$SHOP&price=$PRICE&q=%28"
```

Both picture and quote requests must select `PICTURE` with the same shops. Require `unchanged` and the original matches. Missing price gives 400 `bad-request`. The unmatched bracket gives 200 with `ok: false`, `refusal: "unpaired-bracket"`, a message and warnings.

For Board Wipe, set `FIREFOX` as in [shop links](go.md). Continue at the first search in [pending publication](search-daemon.md#check-a-pending-publication). Run this block only while hidden.

```sh
(
set -eo pipefail
BASE=$($V doctor | awk '/^prod site / {print $3}')
listed=$($V sql hidden "COPY (SELECT listed FROM shop WHERE slug='$SHOP') TO STDOUT")
[[ $listed == f ]]
$V run hidden-price -- curl -qsS -D /dev/stderr "$BASE$QUOTE" | jq .offer
$V run hidden-go -- curl -qsSi -A "${FIREFOX:?}" "$BASE$GO"
clicks hidden-clicks
)
```

Require 200 `unavailable`, 404 `not-found` and no new click. Finish the relist and replay steps there. Reopen `"$BASE$QUOTE"` and require `unchanged` before continuing.

For the price change, use the single line verified above. With several lines, adapt the [whole list](stock-import.md#load-two-arrivals) instead and change or withdraw all matches together. Each file must be newer than the preceding arrival. The empty file withdraws only lines this source owns.

```sh
(
set -eo pipefail
trap 'rm -f "$RUN"/{restore,change,withdraw}.json' EXIT
jq '[.offer.matches[0] | {scryfallId, finish, condition, lang: .language, shopPrice, quantity}]' \
  <<<"$trip" > "$RUN/restore.json"
jq '.[0].shopPrice = (if .[0].shopPrice=="1.23" then "1.24" else "1.23" end)' \
  "$RUN/restore.json" > "$RUN/change.json"
printf '[]\n' > "$RUN/withdraw.json"
for step in change withdraw restore; do
  touch "$RUN/$step.json"
  $V run "$step" -- npm run -s import:stock -- "$SHOP" "$RUN/$step.json"
  $V run "quote-$step" -- curl -qfsS "$BASE$QUOTE" | jq '.printing.scryfallId, .offer'
  $V sql "lines-$step" "SELECT scryfall_id, shop_price, quantity, updated_at FROM stock_line
    WHERE shop_id=(SELECT id FROM shop WHERE slug='$SHOP') AND source='import-stock'"
done
$V sql dates "SELECT status, search_revision, published_at FROM import_run WHERE source='stock:$SHOP' ORDER BY started_at,id"
clicks after-stock
)
```

Keep the picture and previous price throughout. Require `changed` with the new price, `unavailable` with null current price and no matches or offer link, then `unchanged`. A changed price needs player confirmation. Expect three [published saves](stock-import.md#check-the-records) and no clicks. Imported matches lose `madeUp`. Other made-up lines keep `madeUpStock: true` on the [shop](shops.md).

### Lose the pictured printing

Run last. Require a current publication and another shown printing. **Intentionally leave the daemon stale** after the SQL update. Do not refresh, import or restart it. Before running the client, verify search still returns the old picture and Postgres refuses it. The block cleans up even on failure.

```sh
(
set -eo pipefail
trap '$V run last-log -- cat "$RUN/web.log" || true; $V cleanup' EXIT
$V web start prod LCB_SEARCH_FALLBACK=off
BASE=$($V doctor | awk '/^prod site / {print $3}')
check_picture() {
  $V run "$1" -- curl -qfsS "$BASE/api/search?$AREA&$QUERY" |
    jq -e --arg key "$KEY" --arg id "$PICTURE" 'any(.cards[]; .cardKey==$key and .printing.scryfallId==$id)'
}
check_picture current
$V sql leaves "UPDATE card_printing SET missing_since=current_date WHERE scryfall_id='$PICTURE' AND missing_since IS NULL RETURNING scryfall_id"
check_picture stale
gone=$($V run gone -- curl -qsS -D /dev/stderr "$BASE$PATH_TO_CARD")
ALT=$(jq -er --arg id "$PICTURE" 'select(.refusal=="printing-unavailable" and .requestedPrintingId==$id)
  | .printings[0].scryfallId | select(. != $id)' <<<"$gone")
$V run lost-id -- curl -qsSi "$BASE/api/printings/$PICTURE?$AREA"
$V run lost-cursor -- curl -qsSi "$BASE/api/cards/$KEY?$AREA&cursor=$PICTURE"
run_trip trip-gone | jq -e --arg id "$PICTURE" --arg alt "$ALT" '
  .step=="replaced" and .gone==$id and .picture==$alt and (has("offer") | not)'
)
```

Require one updated row, daemon activity, 409 with alternatives, 404 `not-found` and 400 `invalid-cursor`. The client opens the first alternative from the 409 and stops before pricing, deck or visit. Require no new click. The old quote may not apply to the replacement.

## Gotchas

- On any failure, save evidence and [clean up](../SKILL.md#cleanup). Restoring a price changes its arrival time and source.
- The [restore rehearsal](../../../../docs/agents/server.md#rehearse-a-restore) uses its own `check_card_visit`, shop `rehearsal-1` and database in the box.
