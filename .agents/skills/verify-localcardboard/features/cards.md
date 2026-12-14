# Open a card and switch printings

A player opens a suggestion, checks the picture and switches printings. The list of shops belongs to the selected printing. An empty list can mean that no shop has sent stock yet.

## Sub-features

- `card-page` keeps the selected printing while the player pages through alternatives.
- `card-default` opens a printing a counted shop has in stock when the request names none, the one an unfiltered search pictures.
- `card-faces` gives each face its picture: its own, a shared one or `null`.
- `card-selection` opens the same printing by either route and offers alternatives for a lost selection.
- `card-coverage` distinguishes missing stock reports from reports with no copies.
- `card-refusal` lets the player correct a bad request or restart a page.

## How to get to it (user POV)

Open `GET /api/cards/{cardKey}` from a [suggestion](suggest.md). Choose a printing with `?printing={scryfallId}` or open `GET /api/printings/{scryfallId}`. For a shop price, follow the [card trip](card-trip.md).

## Driving it with lcb-verify

Preconditions:

- Run `$V web prod`. Use Bash and jq. Keep the same search area on both routes.
- Use Lightning Bolt with at least two shown printings. Both routes read Postgres and return `Cache-Control: no-store`.

### Page and switch

```sh
BASE=$($V doctor | awk '/^prod site / {print $3}')
AREA='place=36.154,-95.9928&miles=30'
KEY=$($V run choose -- curl -qfsS "$BASE/api/suggest?q=lightnig%20bolt" |
  jq -er '.names[] | select(.name=="Lightning Bolt") | .cardKey')
CARD="$BASE/api/cards/$KEY"
first=$($V run first -- curl -qfsS "$CARD?$AREA&pageSize=1")
ID=$(jq -er '.printing.scryfallId' <<<"$first")
CURSOR=$(jq -er .nextCursor <<<"$first")
second=$($V run second -- curl -qfsS "$CARD?$AREA&pageSize=1&printing=$ID&cursor=$CURSOR")
NEXT=$(jq -er '.printings[0].scryfallId' <<<"$second")
byCard=$($V run select -- curl -qfsS "$CARD?$AREA&printing=$NEXT")
byId=$($V run printing -- curl -qfsS "$BASE/api/printings/$NEXT?$AREA")
diff <(jq -S . <<<"$byCard") <(jq -S . <<<"$byId")
pictured=$($V run pictured -- curl -qfsS "$BASE/api/search?q=Lightning%20Bolt&$AREA" |
  jq -er --arg key "$KEY" '.cards[] | select(.cardKey==$key) | .printing.scryfallId')
[[ $ID == "$pictured" ]] && jq -e '.shops | length > 0' <<<"$first"
FACES='[.faces[] | .image.urls.grid]'
$V run shared -- curl -qfsS "$BASE/api/printings/18303862-4726-4136-814f-157aa7006579?$AREA" | jq -c "$FACES"
```

`ID` is the default printing. With stock in the area it equals the unfiltered search's picture and has at least one shop. Fire // Ice gives the same picture URL for both faces. A printing of Delver of Secrets gives two. Check the [default printing tests](../../../../test/card-default-printing.test.ts) for unknown stock, no stock and stock that changes.

Expect `ID` to equal the cursor. Page two keeps `ID` selected while its one summary gives a different ID. Both ways of selecting `NEXT` must return that printing, the same card key, faces, stock and market prices. Compare the summary's `shopCount` with the length of `byId.shops`. If a shop just opened or closed, repeat both requests.

### Recover a selection

```sh
MISSING=00000000-0000-4000-8000-000000000001
$V run gone -- curl -qsSi "$BASE/api/printings/$MISSING?$AREA"
$V run alternatives -- curl -qsSi "$CARD?$AREA&printing=$MISSING&pageSize=1"
$V run bad-cursor -- curl -qsSi "$CARD?$AREA&cursor=no"
$V run stale-cursor -- curl -qsSi "$CARD?$AREA&cursor=$MISSING"
$V run bad-size -- curl -qsSi "$CARD?$AREA&pageSize=49"
$V run incomplete -- curl -qsSi "$CARD?miles=30"
```

Expect 404 `not-found` for the printing alone. Expect 409 `printing-unavailable` on the card, with coverage and alternatives but no selected printing. Open the first alternative with `$V run recover -- curl -qfsS "$CARD?$AREA&printing=$ID"`. Expect the original selection. Both a malformed cursor and a printing ID missing from this card give 400 `invalid-cursor` with `Cache-Control: no-store`. The last two requests give 400 `bad-request`.

### Read stock coverage

```sh
$V run counted -- curl -qfsS "$BASE/api/shops?$AREA" |
  jq '[.shops | length, (map(select(.noStockYet == false)) | length)]'
jq .coverage <<<"$first"
$V run outside -- curl -qfsS "$CARD?place=0,0&miles=1" | jq '.coverage, .shops'
```

Compare the two counts with `countedShops` and `shopsWithArrivals`. Expect `all-reported` on made-up stock. Outside Tulsa, expect `no-shops`, two zeroes and an empty list.

### Compare a missing report with an empty one

Run this last on a copy with made-up stock only at 2d6 Games. Use the [shop list](shops.md) to check the coordinates. The small area must contain only that shop.

```sh
RUN=$($V doctor | sed -n 's/^run folder //p')
NEAR='place=36.061585,-95.89937&miles=0.1'
$V run one -- curl -qfsS "$BASE/api/shops?$NEAR" | jq '.shops[].slug'
$V sql remove-lines "DELETE FROM stock_line WHERE shop_id=(SELECT id FROM shop WHERE slug='2d6-games-tulsa')"
$V sql remove-arrival "DELETE FROM stock_arrival WHERE shop_id=(SELECT id FROM shop WHERE slug='2d6-games-tulsa')"
$V daemon snapshot --stock-only
$V run partial -- curl -qfsS "$CARD?$AREA" | jq .coverage
$V run unknown -- curl -qfsS "$CARD?$NEAR" | jq '.coverage, .shops'
$V run missing-report -- curl -qfsS "$BASE/api/shops?$NEAR" | jq '.shops[].noStockYet'
printf '[]\n' > "$RUN/empty.json"
$V run empty -- npm run -s import:stock -- 2d6-games-tulsa "$RUN/empty.json"
rm "$RUN/empty.json"
$V sql arrival "SELECT source, arrived_at FROM stock_arrival WHERE shop_id=(SELECT id FROM shop WHERE slug='2d6-games-tulsa')"
$V run reported -- curl -qfsS "$CARD?$NEAR" | jq '.coverage, .shops'
$V run empty-report -- curl -qfsS "$BASE/api/shops?$NEAR" | jq '.shops[].noStockYet'
```

Expect `partial` across Tulsa, with one fewer arrival. In the small area expect `unknown` and `noStockYet: true`. The accepted empty list adds one arrival. Expect `all-reported` and `noStockYet: false` there. Both small-area card requests must show no shops with copies. Run `$V cleanup` after this check.

## Gotchas

- A printing can be selected off the page. Never replace it with the first summary.
- On 503 `busy` or `timed-out`, check `Retry-After: 1` and `retryAfterSeconds: 1`, and retry the same selection after one second. See the [route tests](../../../../test/card-endpoint.test.ts).
- The [development asset server](../../../../docs/agents/dev-assets.md) has separate routes for previews. A preview cannot prove either player route.
