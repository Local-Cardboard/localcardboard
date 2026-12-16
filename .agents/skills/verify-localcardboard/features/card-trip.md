# Open a picture and check a shop price

A player chooses a shop price, checks two copies of the matched printing and follows the shop link. The picture can show a different printing.

## Sub-features

- `card-picture` opens the suggestion's card key and the search result's printing, then [switches printings](cards.md).
- `card-offer` checks the original shop price and matching copies.
- `card-retry` can repeat a broken read or wait a second for a busy step. It never repeats the counted visit.
- `card-visit` checks an exact deck and follows the returned link once.

## How to get to it (user POV)

Use the [standalone client](../../../../docs/api/cards.md#try-the-client). It calls `GET /api/suggest`, `GET /api/search`, both card routes, `POST /api/deck` and `GET /api/go`.

## Driving it with lcb-verify

Preconditions:

- Start with a fresh copy and run `$V web prod`. Use Bash, jq and only made-up stock.
- Run the example with Node 24. Bun can repeat a counted visit if the connection closes before the reply arrives.
- Use the same shop throughout. The example expects two copies on one priced Lightning Bolt line at Board Wipe.
- Count clicks before each run. A successful run adds one. Never follow the redirect.
- Pass the copy's build ID, which `$V web prod` writes to `.next/BUILD_ID`. Before any other request, the client asks the site for that build's manifest. The shared development site is built in another folder and has another ID. It answers 404, and the client stops with no visit. The client also refuses `development`, the ID every `next dev` site shares. The ID names a build, not a database, so never start a second site from this checkout's `.next`.

```sh
SHOP=board-wipe-owasso
RUN=$($V doctor | sed -n 's/^run folder //p')
$V sql pre "SELECT p.scryfall_id, l.finish, l.condition, l.lang, l.quantity, l.shop_price
  FROM stock_line l JOIN card_printing p USING (scryfall_id) JOIN shop s ON s.id=l.shop_id
  WHERE s.slug='$SHOP' AND p.name='Lightning Bolt' AND l.in_stock ORDER BY l.shop_price"
$V web start prod LCB_SEARCH_FALLBACK=off
BASE=$($V doctor | awk '/^prod site / {print $3}')
BUILD=$(cat .next/BUILD_ID)
$V sql before 'SELECT count(*) FROM shop_click'
trip=$($V run trip -- env -u DATABASE_URL -u LCB_SEARCH_SOCKET -u LCB_SEARCH_SNAPSHOT \
  node docs/api/card-trip.ts "$BASE" "$SHOP" "$BUILD")
jq -e '.step=="visit" and .status==302 and .other!=.picture and .other!=null and .opened==.picture' <<<"$trip"
jq . <<<"$trip"
$V sql after 'SELECT count(*) OVER (), s.slug, c.page, c.scryfall_id,
  c.scryfall_id IN (SELECT l.scryfall_id FROM stock_line l
    WHERE l.shop_id = s.id AND l.in_stock AND l.quantity >= 2) AS stocked
  FROM shop_click c JOIN shop s ON s.id = c.shop_id ORDER BY c.clicked_at DESC LIMIT 1'
```

`opened` is the card's default printing and `openedAt` its shops. Expect at least one shop and the same ID as `picture`. `pictures` holds one resolved picture URL per face. Check the first match against the cheapest line in `pre`, including finish, condition, language and quantity. Expect `madeUp: true` on a made-up line. Only search and suggestions use the daemon. Expect replies for them. Check `pricedSubtotal` against twice the quoted shop price. Compare the 302 location to the shop website. The new row must give the chosen slug, page `card`, the first offer match's ID and `stocked` true. Check `web.log` for no lost click, search text, coordinates or deck list. Save it before restarting the site.

For [fallback](search-daemon.md), run `$V web start prod`, read `BASE` again, then `$V daemon stop`. Repeat the count and client commands. Expect the same picture, warnings, offer, subtotal and redirect. Check the fallback warning. Run `$V daemon start` and `$V doctor`.

### Check interruptions

Run `npx vitest run test/card-trip.test.ts`. The [client tests](../../../../test/card-trip.test.ts) interrupt the trip at the search, printing, price, deck and shop steps. After a brief refusal, the same request resumes and the shop gets one click. After a price change the client shows both prices and records no click. After a lost shop reply, the client sends no second visit. With no build ID, or one the site does not serve, the client asks for nothing more and no click is counted. A failure on both attempts stops the trip.

To check a live interruption, run the same command through a loopback proxy on the copy. Close the first search connection before sending its reply, then forward the rest. Keep redirects off in the proxy. Expect two identical search requests, the same price for two copies and one new click. Then drop the reply to the shop visit after forwarding it. The client should stop, with just one new click for that run.

### Reopen the original price

Keep the successful client output in `trip`. Rebuild the link with the client's original search, picture and area. Keep the path when the site changes ports.

```sh
KEY=$(jq -er .cardKey <<<"$trip")
PICTURE=$(jq -er .picture <<<"$trip")
PRICE=$(jq -er .offer.previousPrice <<<"$trip")
GO=$(jq -er '.offer.matches[0].goPath' <<<"$trip")
PATH_TO_CARD="/api/cards/$KEY?printing=$PICTURE&place=36.154,-95.9928&miles=30"
QUOTE="$PATH_TO_CARD&shop=$SHOP&price=$PRICE&q=name%3A%2F%5ELightning%20Bolt%24%2F"
$V run quote -- curl -qfsS "$BASE$QUOTE" | jq .offer
$V run incomplete-price -- curl -qsSi "$BASE$PATH_TO_CARD&shop=$SHOP&q=bolt"
$V run refused-price -- curl -qsSi "$BASE$PATH_TO_CARD&shop=$SHOP&price=$PRICE&q=%28"
```

Expect `unchanged` with the original matches. Missing the price gives 400 `bad-request`. The unmatched bracket gives 200 with `ok: false`, `refusal: "unpaired-bracket"`, a `message` and `warnings`, the same body search sends.

On a copy with just one Lightning Bolt line at this shop and no earlier `import-stock` arrival there, take over that line. Other made-up lines stay in place. If several printings qualify, use the [whole list](stock-import.md) and withdraw every matching printing.

```sh
jq '[.offer.matches[0] | {scryfallId, finish, condition, lang: .language, shopPrice, quantity}]' \
  <<<"$trip" > "$RUN/restore.json"
jq '.[0].shopPrice = (if .[0].shopPrice=="1.23" then "1.24" else "1.23" end)' \
  "$RUN/restore.json" > "$RUN/change.json"
printf '[]\n' > "$RUN/withdraw.json"
(
set -eo pipefail
for step in change withdraw restore; do
  touch "$RUN/$step.json"
  $V run "$step" -- npm run -s import:stock -- "$SHOP" "$RUN/$step.json"
  $V run "quote-$step" -- curl -qfsS "$BASE$QUOTE" | jq '.printing.scryfallId, .offer'
  $V sql "lines-$step" "SELECT scryfall_id, shop_price, quantity, updated_at FROM stock_line
    WHERE shop_id=(SELECT id FROM shop WHERE slug='$SHOP') AND source='import-stock'"
done
)
rm "$RUN"/{restore,change,withdraw}.json
```

Expect the same picture and previous price every time. Check `changed` with the new price, then `unavailable` with a null current price and no matches, then `unchanged` with the restored line. Each match from the shop's own file has no `madeUp`, while the shop keeps `madeUpStock: true` in `/api/shops` for its other lines. Run `$V sql dates "SELECT status, search_revision, published_at FROM import_run WHERE source='stock:$SHOP' ORDER BY started_at,id"` and repeat the click count. Expect three [confirmed saves](stock-import.md#check-the-records) and no new clicks.

Set `FIREFOX` as in the [visit recipe](go.md). While the shop is [hidden](search-daemon.md), run `$V run hidden-price -- curl -qsSi "$BASE$QUOTE"` and `$V run hidden-go -- curl -qsSi -A "$FIREFOX" "$BASE$GO"`. Use the [shop link user agent](go.md). Read `BASE` again if the site restarted. Expect 200 with `unavailable`, and 404 with `refusal: "not-found"`, respectively. Check that the click count stayed put. Finish the relist and replay steps before cleanup.

### Lose the pictured printing

After the other checks, make the pictured printing leave the card while the daemon still pictures it. Use the trip's `picture` as `PICTURE`.

```sh
$V sql leaves "UPDATE card_printing SET missing_since = current_date WHERE scryfall_id='$PICTURE'"
$V run gone -- curl -qsS "$BASE/api/cards/$KEY?printing=$PICTURE&place=36.154,-95.9928&miles=30" |
  jq '{refusal, requestedPrintingId, first: .printings[0].scryfallId}'
$V run trip-gone -- env -u DATABASE_URL -u LCB_SEARCH_SOCKET -u LCB_SEARCH_SNAPSHOT \
  node docs/api/card-trip.ts "$BASE" "$SHOP" "$BUILD" | jq '{step, gone, picture, opened}'
$V sql clicks-gone "SELECT count(*) FROM shop_click"
$V sql returns "UPDATE card_printing SET missing_since = NULL WHERE scryfall_id='$PICTURE'"
```

Expect 409 `printing-unavailable` with the card's other printings. The client's `gone` is the lost printing and `picture` the first one listed. The trip stops at `step: "replaced"` with no new click. The quoted price belonged to the search that pictured the lost printing, so the client never prices or visits after a replacement. `/api/printings/$PICTURE` gives 404, and a `cursor` set to it gives 400 `invalid-cursor`.

## Gotchas

- A new client run starts a new search. It cannot test an old quote.
- A stock restore changes the arrival time. Run `$V cleanup` for a new copy.
- The [restore rehearsal](../../../../docs/agents/server.md#rehearse-a-restore) uses its own `check_card_visit`, shop `rehearsal-1` and database in the box.
