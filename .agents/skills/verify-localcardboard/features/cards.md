# Open a card and switch printings

A player opens a suggestion, checks the picture and switches printings. The list of shops belongs to the selected printing. An empty list can mean that no shop has sent stock yet.

## Sub-features

- `card-page` keeps the selected printing while the player pages through alternatives.
- `card-default` prefers stock at counted shops when the player chooses no printing.
- `card-faces` gives each face its picture: its own, a shared one or `null`.
- `card-filter` gives other printings the listings to filter by, including unpriced ones.
- `card-symbols` links each printing to our own copy of its set's symbol, or `null`.
- `card-rulings` lists a card's rulings oldest first, or an empty list.
- `card-selection` opens the same printing by either route and offers alternatives for a lost selection.
- `card-coverage` distinguishes missing stock reports from reports with no copies.
- `card-refusal` lets the player correct a bad request or restart a page.

## How to get to it (user POV)

Open `GET /api/cards/{cardKey}` from a [suggestion](suggest.md). Choose a printing with `?printing={scryfallId}` or open `GET /api/printings/{scryfallId}`. For a shop price, follow the [card trip](card-trip.md).

## Driving it with lcb-verify

Preconditions:

- Run `$V web prod` on a fresh copy with made-up stock and a current daemon. Use one Bash shell with jq. Keep the same search area on both routes.
- Require stocked Lightning Bolt and at least two shown printings. Both routes read Postgres. Check `Cache-Control: no-store` on successes and refusals.

### Page and switch

```sh
set -eo pipefail
BASE=$($V doctor | awk '/^prod site / {print $3}')
AREA='place=36.154,-95.9928&miles=30'
KEY=$($V run choose -- curl -qfsS "$BASE/api/suggest?q=lightnig%20bolt" |
  jq -er '.names[] | select(.name=="Lightning Bolt") | .cardKey')
CARD="$BASE/api/cards/$KEY"
first=$($V run first -- curl -qfsS -D /dev/stderr "$CARD?$AREA&pageSize=1")
ID=$(jq -er '.printing.scryfallId' <<<"$first")
CURSOR=$(jq -er .nextCursor <<<"$first")
jq -e --arg id "$ID" '
  [.printings[].scryfallId] == [$id] and .nextCursor == $id and
  (.shops | length > 0) and .printings[0].shopCount == (.shops | length)
' <<<"$first"
pair=$($V run pair -- curl -qfsS "$CARD?$AREA&pageSize=2")
second=$($V run second -- curl -qfsS "$CARD?$AREA&pageSize=1&printing=$ID&cursor=$CURSOR")
NEXT=$(jq -er '.printings[0].scryfallId' <<<"$second")
jq -e --arg id "$ID" --arg next "$NEXT" --argjson pair "$pair" '
  .printing.scryfallId == $id and $next != $id and .printings == $pair.printings[1:2]
' <<<"$second"
byCard=$($V run select -- curl -qfsS "$CARD?$AREA&pageSize=1&printing=$NEXT")
byId=$($V run printing -- curl -qfsS -D /dev/stderr "$BASE/api/printings/$NEXT?$AREA&pageSize=1")
diff <(jq -S . <<<"$byCard") <(jq -S . <<<"$byId")
jq -e --arg key "$KEY" --arg next "$NEXT" --arg id "$ID" --argjson page "$second" '
  .card.cardKey == $key and .printing.scryfallId == $next and
  [.printings[].scryfallId] == [$id] and .nextCursor == $id and
  (.shops | length) == $page.printings[0].shopCount
' <<<"$byId"
```

Page two must show the second summary from `pair` and keep the [default](../../../../apps/api/test/card-default-printing.test.ts) `ID` selected. Both routes then select `NEXT` off page one. Repeat both reads if a shop just opened or closed. Plain search skips extras, so it can picture another printing or omit the card.

Require both names below. Compare grid URLs as text only. Expect one shared picture for Fire // Ice and two different pictures for Delver. A face without a picture has `image: null`.

```sh
ids=$($V sql faces "COPY (SELECT DISTINCT ON (name) scryfall_id FROM card_printing
  WHERE name IN ('Fire // Ice','Delver of Secrets // Insectile Aberration')
  AND NOT content_warning AND missing_since IS NULL
  AND (data #>> '{image_uris,grid}' IS NOT NULL OR data #>> '{card_faces,1,image_uris,grid}' IS NOT NULL)
  ORDER BY name, scryfall_id) TO STDOUT")
while read -r face; do
  $V run faces -- curl -qfsS "$BASE/api/printings/$face?$AREA" | jq '{name:.card.name, grids:[.faces[].image.urls.grid]}'
done <<<"$ids"
```

### Filter other printings

Recount the first page from its `listings` and compare it with search, which filters the same stock itself. Finish and language filters work in search. Condition doesn't, so compare that one with `$V sql`.

```sh
RUN=$($V doctor | sed -n 's/^run folder //p')
page=$($V run listings -- curl -qfsS "$CARD?$AREA&pageSize=48")
jq -e 'all(.printings[]; .setName != null and .shopCount == ([.listings[].shop] | unique | length))' <<<"$page"
for filter in 'is:foil|.finish=="foil"' 'is:nonfoil|.finish=="nonfoil"' 'lang:en|.language=="en"'; do
  $V run searched -- curl -qfsS -G "$BASE/api/search" -d "$AREA" \
    --data-urlencode "q=!\"Lightning Bolt\" unique:prints include:extras ${filter%%|*}" |
    jq -S '[.cards[] | {key: .printing.scryfallId, value: (.shops | map({key: .slug, value: .lowestShopPrice}) | from_entries)}] | from_entries' > "$RUN/searched.json"
  jq -S "[.printings[] | {key: .scryfallId, value: (.listings | map(select(${filter#*|})) | group_by(.shop)
    | map({key: .[0].shop, value: (map(.shopPrice | values) | min_by(tonumber))}) | from_entries)}
    | select(.value != {})] | from_entries" <<<"$page" > "$RUN/recounted.json"
  jq -ne --slurpfile s "$RUN/searched.json" --slurpfile r "$RUN/recounted.json" \
    '($r[0] | length > 0) and all($r[0] | to_entries[]; $s[0][.key] == .value)'
done
rm "$RUN/searched.json" "$RUN/recounted.json"
```

Require at least one listing with `shopPrice: null` before you claim that unpriced listings stay visible.

### Show set symbols

A copy has only the symbols its source database had. Fill the gaps with made-up ones rather than run `import:set-symbols`, which asks Scryfall once for each. Leave out Scryfall's `default` stand-in, as the import does.

```sh
$V sql symbols "INSERT INTO set_symbol (name, svg)
  SELECT DISTINCT name, '<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 9 9\"><!-- made up: ' || name || ' --><path d=\"M0 0h9v9H0z\"/></svg>'
  FROM (SELECT substring(icon_svg_uri from 'sets/([a-z0-9_]+)[.]svg') AS name FROM card_set) s
  WHERE name <> 'default' ON CONFLICT DO NOTHING"
page=$($V run symbols -- curl -qfsS "$CARD?$AREA&pageSize=48")
jq -e '.printing.setSymbol != null and all(.printings[].setSymbol | values; startswith("/api/set-symbols/"))' <<<"$page"
SYMBOL=$(jq -er .printing.setSymbol <<<"$page")
$V run symbol -- curl -qfsSi "$BASE$SYMBOL"
$V run no-symbol -- curl -qsSi "$BASE/api/set-symbols/default.svg"
bare=$($V sql bare "COPY (SELECT p.scryfall_id FROM card_printing p JOIN card_set s ON s.scryfall_id = p.set_id
  WHERE s.icon_svg_uri LIKE '%/default.svg%' AND NOT p.content_warning AND p.missing_since IS NULL LIMIT 1) TO STDOUT")
$V run bare -- curl -qfsS "$BASE/api/printings/$bare" | jq -e '.printing | .setName != null and .setSymbol == null'
```

Expect `image/svg+xml` with an `immutable` cache on the symbol, and 404 `not-found` for `default.svg`. The reply must hold no `svgs.scryfall.io` address.

### Show rulings

Compare the card with the most rulings with what is stored, then open a card with none. Lightning Bolt has none. A copy has only the rulings its source database had. If it has none, load them with `$V run rulings -- npm run -s import:rulings`, which asks Scryfall twice.

```sh
$V sql rulings "SELECT count(*), sum(jsonb_array_length(rulings)) FROM card_rulings"
SHOWN="card_printing p WHERE NOT content_warning AND missing_since IS NULL"
RULED=$($V sql ruled "COPY (SELECT oracle_id FROM card_rulings r WHERE EXISTS (SELECT FROM $SHOWN AND p.oracle_id = r.oracle_id)
  ORDER BY jsonb_array_length(rulings) DESC, oracle_id LIMIT 1) TO STDOUT")
stored=$($V sql stored "COPY (SELECT md5(string_agg(ruling->>'text', '' ORDER BY position)) FROM card_rulings,
  jsonb_array_elements(rulings) WITH ORDINALITY listed(ruling, position) WHERE oracle_id = '$RULED') TO STDOUT")
ruled=$($V run rulings -- curl -qfsS "$BASE/api/cards/$RULED?$AREA")
jq -e '.rulings | length > 1 and . == sort_by(.publishedAt)' <<<"$ruled"
[ "$(jq -j '.rulings[].text' <<<"$ruled" | md5sum | cut -c1-32)" = "$stored" ] && echo same
UNRULED=$($V sql unruled "COPY (SELECT oracle_id FROM $SHOWN AND oracle_id IS NOT NULL
  AND NOT EXISTS (SELECT FROM card_rulings r WHERE r.oracle_id = p.oracle_id) LIMIT 1) TO STDOUT")
$V run unruled -- curl -qfsS "$BASE/api/cards/$UNRULED?$AREA" | jq -e '.ok and .rulings == []'
```

### Recover a selection

```sh
MISSING=$($V sql absent "COPY (SELECT gen_random_uuid()) TO STDOUT")
$V run gone -- curl -qsSi "$BASE/api/printings/$MISSING?$AREA"
alternatives=$($V run alternatives -- curl -qsS -D /dev/stderr "$CARD?$AREA&printing=$MISSING&pageSize=1")
ALT=$(jq -er --arg missing "$MISSING" '
  select(.refusal=="printing-unavailable" and .requestedPrintingId==$missing and
    .coverage and (has("printing") or has("offer") | not)) | .printings[0].scryfallId
' <<<"$alternatives")
$V run recover -- curl -qfsS "$CARD?$AREA&printing=$ALT" |
  jq -e --arg alt "$ALT" '.printing.scryfallId==$alt'
$V run bad-cursor -- curl -qsSi "$CARD?$AREA&cursor=no"
$V run stale-cursor -- curl -qsSi "$CARD?$AREA&cursor=$MISSING"
$V run bad-size -- curl -qsSi "$CARD?$AREA&pageSize=49"
$V run incomplete -- curl -qsSi "$CARD?miles=30"
```

Expect 404 `not-found` by ID. On the card, open the first alternative from the 409 `printing-unavailable` reply. Search again before quoting a replacement. Both cursors give 400 `invalid-cursor`. Restart without a cursor. The last two requests give 400 `bad-request`.

### Read stock coverage

```sh
counted=$($V run counted -- curl -qfsS "$BASE/api/shops?$AREA")
jq '[.shops | length, (map(select(.noStockYet == false)) | length)]' <<<"$counted"
$V run coverage -- curl -qfsS "$CARD?$AREA" | jq .coverage
$V run outside -- curl -qfsS "$CARD?place=0,0&miles=1" | jq '.coverage, .shops'
```

Compare the two counts with `countedShops` and `shopsWithArrivals`. Require at least two shops and `all-reported` for the next check. For the request at 0,0, expect `no-shops`, two zeroes and an empty list.

### Compare a missing report with an empty one

Run last. Choose a reporting shop with no other shop within 0.1 miles. Require just the `made-up` arrival and no prior stock file import.

```sh
RUN=$($V doctor | sed -n 's/^run folder //p')
SHOP=2d6-games-tulsa
AT_SHOP="shop_id=(SELECT id FROM shop WHERE slug='$SHOP')"
NEAR=$(jq -er --arg shop "$SHOP" '.shops[] | select(.slug==$shop and .noStockYet==false) |
  "place=\(.location.lat),\(.location.lng)&miles=0.1"' <<<"$counted")
$V run one -- curl -qfsS "$BASE/api/shops?$NEAR" | jq -e --arg shop "$SHOP" '[.shops[].slug]==[$shop]'
$V sql sources "SELECT source FROM stock_arrival WHERE $AT_SHOP
  UNION ALL SELECT source FROM import_run WHERE source='stock:$SHOP'"
```

If those checks pass, remove the report and import an empty list.

```sh
$V sql remove-lines "DELETE FROM stock_line WHERE $AT_SHOP"
$V sql remove-arrival "DELETE FROM stock_arrival WHERE $AT_SHOP"
$V daemon snapshot --stock-only
$V run partial -- curl -qfsS "$CARD?$AREA" | jq .coverage
$V run unknown -- curl -qfsS "$CARD?$NEAR" | jq '.coverage, .shops'
$V run missing-report -- curl -qfsS "$BASE/api/shops?$NEAR" | jq '.shops[].noStockYet'
printf '[]\n' > "$RUN/empty.json"
$V run empty -- npm run -s import:stock -- "$SHOP" "$RUN/empty.json"
rm "$RUN/empty.json"
$V sql arrival "SELECT source, arrived_at FROM stock_arrival WHERE $AT_SHOP"
$V run reported -- curl -qfsS "$CARD?$NEAR" | jq '.coverage, .shops'
$V run empty-report -- curl -qfsS "$BASE/api/shops?$NEAR" | jq '.shops[].noStockYet'
```

Expect `partial` across the wider search area, with one fewer arrival. In the small area expect `unknown` and `noStockYet: true`. The accepted empty list adds one arrival. Expect `all-reported` and `noStockYet: false` there. Both small-area card requests must show no shops with copies.

Then check the sentences on the built [search page](../../../../apps/web/app/page.tsx). It has no search area yet, so `unknown` needs every report removed. Set `WEB_PORT` to a free port and `CHROME` to a local Chrome. The host rule keeps card images from loading from Scryfall.

```sh
WEB_PORT=3290
CHROME=google-chrome-stable
[ -z "$(ss -ltnH "sport = :$WEB_PORT")" ]
npm run web:build
API_BASE_URL="$BASE" node_modules/.bin/next start apps/web -H 127.0.0.1 -p "$WEB_PORT" & WEB=$!
page() {
  $V daemon snapshot --stock-only
  $V run "search-$1" -- curl -qfsS "$BASE/api/search?q=lightning+bolt" |
    jq -ec --arg status "$1" '.coverage | select(.status == $status)'
  curl -qfsS -o /dev/null --retry 20 --retry-delay 1 --retry-connrefused \
    "http://127.0.0.1:$WEB_PORT"
  kill -0 "$WEB"
  "$CHROME" --headless --no-proxy-server --user-data-dir="$RUN/chrome" \
    --host-resolver-rules='MAP * ~NOTFOUND, EXCLUDE 127.0.0.1' --screenshot="$RUN/evidence/page-$1.png" \
    "http://127.0.0.1:$WEB_PORT/?mode=live&q=lightning+bolt"
}
page all-reported
$V sql one-arrival "DELETE FROM stock_arrival WHERE $AT_SHOP"
page partial
$V sql every-line 'DELETE FROM stock_line'
$V sql every-arrival 'DELETE FROM stock_arrival'
page unknown
kill "$WEB"
rm -r "$RUN/chrome"
```

Open each picture beside its reply. Each must say `Live API`. Expect no coverage sentence for `all-reported`, the reply's two counts for `partial` and "No shops here have reported stock yet." for `unknown`.

Even on failure, stop the website, remove `$RUN/empty.json` and `$RUN/chrome` and [clean up](../SKILL.md#cleanup).

## Gotchas

- A printing can be selected off the page. Never replace it with the first summary.
- On 503 `busy` or `timed-out`, check `Retry-After: 1` and `retryAfterSeconds: 1`, and retry the same selection after one second. See the [route tests](../../../../apps/api/test/card-endpoint.test.ts).
- The [development asset server](../../../../docs/agents/dev-assets.md) has separate routes for previews. A preview cannot prove either player route.
