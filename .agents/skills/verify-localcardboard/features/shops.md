# Shops

A player chooses a city or ZIP, checks nearby shops and uses the same area to find a card or check a deck.

## Sub-features

- `places` offers up to eight choices, best match first.
- `shops-list` lists all listed shops by slug without an area.
- `shops-go-path` gives each shop a [shop link](go.md).
- `shops-area` sorts counted shops by distance, then slug.
- `shops-bad-area` refuses an invalid or incomplete area before querying.
- `shops-unlisted` hides a shop on the next request.
- `shops-missing` distinguishes unknown details from empty schedules.
- `shops-open-now` uses local hours, including overnight periods.
- `shops-events-this-week` dates events for seven local days.
- `shops-made-up` marks shops with made-up listings.
- `shops-no-stock-yet` identifies shops without a stock arrival.
- `shops-no-store` prevents caching, including refusals.

## How to get to it (user POV)

List shops at `GET /api/shops`. [Choose an area](../../../../docs/api/README.md#choose-a-search-area) with `POST /api/places`, then use it for shops, search and a pasted deck.

## Driving it with lcb-verify

Preconditions:

- Use a disposable Postgres-only copy with all stock made up. Include Lightning Bolt near the test ZIP. Run `$V launch`, then `$V web prod`, then `$V web start prod LCB_PHOTON_URL=<address>` with your own [Photon](../../../../deploy/dev/README.md#place-lookup). Start it on a spare port from a `places:index --out` build. Without it, only `places` fails. Read `BASE` and `RUN` from a passing [doctor](../SKILL.md#api-server).
- Use only synthetic inputs and pasted decks. Never submit a deck link. Keep place queries and replies out of storage. Use the production build because dev can log URLs.

**List and schedule.** Compare the reply with the rows below. Require 200, `ok: true` and `Cache-Control: no-store`. Check that header on refusals too.

```sh
$V sql listed "SELECT slug, name, street, city, state, postal_code, phone, website,
  ST_Y(location::geometry) AS lat, ST_X(location::geometry) AS lng,
  time_zone, hours, schedule_checked_on,
  NOT EXISTS (SELECT FROM stock_arrival WHERE shop_id=s.id) AS no_stock_yet,
  EXISTS (SELECT FROM stock_line WHERE shop_id=s.id AND source='made-up') AS made_up
  FROM shop s WHERE listed ORDER BY slug"
$V sql events "SELECT slug, day_of_week, starts_at, format, e.name, fee_cents, note
  FROM shop_weekly_event e JOIN shop s ON s.id=e.shop_id WHERE listed ORDER BY slug,e.id"
$V run shops-list -- curl -q -sSi "$BASE/api/shops"
```

- Match the ordered slugs and names. Check contact details, `location` (only `lat` and `lng`) and `/api/go?shop=<slug>&from=shop`. Expect no `distanceMiles`, `listed` or `inventoryRoute`. Missing phone, hours and `scheduleCheckedOn` are null.
- Check `openNow` at the request time in each `timeZone`. Opening is inclusive, closing exclusive. Include yesterday's overnight hours. Missing hours give `unknown`. Use the [fixed-clock tests](../../../../apps/api/test/proofs/shops-stock-hours.test.ts) for overnight, closed and daylight saving boundaries.
- Compare `weeklyEvents` in stored order (Monday is 1, times are `HH:MM`). Expect each once in `eventsThisWeek`, sorted by date then `startsAt`, from today through six days ahead. Earlier events today still count. Both arrays default to `[]`. Both use `fee` as two-decimal USD text (0 cents gives `"0.00"`, 500 gives `"5.00"`) and omit it for unknown fees. Neither exposes `feeCents`.
- Match `noStockYet` to missing arrivals across all sources. Even an old or empty accepted list counts. Expect `madeUpStock: true` only while made-up lines remain, otherwise absent.

**Choose a place.** Send only the JSON text field `q`, with no URL parameters. Inspect the headers and bodies.

```sh
places() {
  curl -q -sS -w '\n' -D /dev/stderr "$BASE/api/places" -H 'Content-Type: application/json' \
    --data "$(jq -nc --arg q "$1" '{q:$q}')"
}
places Owas
places Springfield
mo=$(places 'Springfield, MO')
jq . <<<"$mo"
places 'Owasso, TX'
places 'Butler, OK'
places Unlistedville
places '???'
places 'Owasso, OK'
places 00601
zip=$(places 74104)
jq . <<<"$zip"
```

Expect 200 and `no-store`. Compare choices with a map.

- Owas offers Owasso (`kind: "city"`, state OK). For Springfield, check the eight-choice cap and narrow to MO. Never pick the first ambiguous result automatically.
- Owasso, TX offers only similar Texas names, never the Oklahoma city. `Unlistedville` gives `ok: true, places: []`. Butler, OK gives two places with different counties. Unusable text gives `ok: false` and `unreadable-place`. Neither selects an area. See [place tests](../../../../apps/api/test/places-endpoint.test.ts) for malformed bodies.
- ZIPs have `kind: "zip"`, their city and state, and a text name including any leading zeros.

**Use the chosen ZIP.** Send the selected latitude, longitude and positive radius separately from the card query.

```sh
point=$(jq -ce '.places[] | select(.kind=="zip" and .name=="74104") | {lat,lng}' <<<"$zip")
miles=10
area="place=$(jq -r '[.lat,.lng] | join(",")' <<<"${point:?}")&miles=$miles"
nearby() {
  curl -q -sSi -w '\n' "$BASE/api/shops?$area"
  curl -q -sSi -w '\n' "$BASE/api/search?q=Lightning%20Bolt&$area"
}
nearby
jq -nc --argjson place "$point" --argjson miles "$miles" \
  '{list:"1 Lightning Bolt",area:{$place,$miles}}' |
  curl -q -sSi -w '\n' "$BASE/api/deck" -H 'Content-Type: application/json' --data-binary @-
curl -q -sSi "$BASE/api/shops?miles=10"
```

Expect three 200 replies with `ok: true`. Missing coordinates give 400 with `ok: false`, `bad-request` and a message.

- Check listed shops within the radius, nearest first with `distanceMiles`.
- Match search `coverage.countedShops` to the list length and `shopsWithArrivals` to shops with `noStockYet: false`. Require a Lightning Bolt offer and no outside shops.
- Require `shopsLeftOut: 0`. Match deck shops by slug, distance and report flag. Check a covered line for `madeUp: true`.

**Switch areas.** Choose a city outside the shops' range. Confirm the old shops disappear. Expect `shops: []` and search coverage `no-shops` when none are nearby. Keep the ZIP for the next step.

```sh
city=$(jq -er '.places[] | select(.name=="Springfield" and .state=="MO")
  | [.lat,.lng] | join(",")' <<<"$mo")
area="place=${city:?}&miles=$miles" nearby
```

**Change the records last.** Set `SHOP` to a nearby slug offering the card from made-up stock. Run one change at a time. Check the affected rows and both replies before continuing.

```sh
$V sql lines "DELETE FROM stock_line WHERE shop_id=(SELECT id FROM shop WHERE slug='${SHOP:?}')"
nearby
$V sql reports "DELETE FROM stock_arrival WHERE shop_id=(SELECT id FROM shop WHERE slug='${SHOP:?}')"
nearby
$V sql hide "UPDATE shop SET listed=false WHERE slug='${SHOP:?}' AND listed"
nearby
```

First that shop's marker and offers disappear but coverage stays put. Then its `noStockYet` becomes true and `shopsWithArrivals` drops by one. Finally only that slug leaves the list and the counted total falls by one.

## Gotchas

- Check `grep -E '"route":"/api/(places|shops|search|deck)"' "$RUN/web.log"` for one status per request. Reject raw queries, typed places, coordinates or deck contents. Keep them out of shared links and evidence.
- [Clean up](../SKILL.md#cleanup) and launch from the unchanged source to recover. Verify the original list and coverage. Regenerating stock or reimporting shops cannot restore an arbitrary copy.
