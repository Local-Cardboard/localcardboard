# Shops

The site lists the counted shops at `/api/shops` as JSON: each shop's name, street, city, state, postal code, phone, website, map point, time zone, hours, weekly events and the date its schedule was checked. Each shop also says whether it is open now, and lists its events this week with their dates, both worked out at the moment of the request in the shop's time zone. With a search area it lists only the shops inside it, nearest first, each with its distance in miles. A shop that is not listed never appears. A shop with no stock arrival on record carries `"noStockYet":true`, whatever its inventory route (decision 162).

## Sub-features

- `shops-list` lists every listed shop by slug, with each field as the shop file gave it.
- `shops-go-path` gives each shop a complete `goPath`, `/api/go?shop=<slug>&from=shop`, the link that counts a click ([Shop links](./go.md)).
- `shops-made-up` marks a shop that holds made-up development stock lines with `madeUpStock: true`.
- `shops-area` lists only the shops inside `place` and `miles`, nearest first, each with `distanceMiles`.
- `shops-missing` gives `null` for a shop with no phone, no hours or no checked date, and `[]` for no weekly events.
- `shops-bad-area` answers 400 with `ok: false`, `bad-request` and a `message` for a place or miles it can't read, and sends no query.
- `shops-unlisted` drops a shop from the next answer once it is not listed.
- `shops-no-store` answers every request, the 400 too, with `cache-control: no-store`.
- `shops-no-stock-yet` marks each shop with no stock arrival on record with `"noStockYet":true`, and every other shop with `false`.
- `shops-open-now` gives each shop `openNow`: `open` or `closed` by its hours at the moment of the request, in its time zone, and `unknown` for a shop with no hours. Hours that close after midnight run on into the next morning.
- `shops-events-this-week` gives each shop `eventsThisWeek`: each weekly event with its `date`, from today in the shop's time zone through six days on, soonest first. `weeklyEvents` stays as the shop file gave it.

## How to get to it (user POV)

- Open `/api/shops` on the production site.
- Open `/api/shops?place=<lat>,<lng>&miles=<miles>` for a search area.

## Driving it with lcb-verify

Preconditions:

- `$V launch --web`, then `$V web prod`, and `$V doctor` exits 0. Read `<port>` from doctor's `prod site` line.
- The answer reads Postgres only, so the daemon is not needed.

- **List.** Run `$V run shops -- curl -s -i 'http://127.0.0.1:<port>/api/shops'`. Expect `HTTP/1.1 200 OK`, `cache-control: no-store`, `"ok":true` and 16 shops. Board-wipe-owasso's `street`, `phone`, `website` and `hours.mon` equal its entry in `data/shops.json`. Chronoforge-broken-arrow has `"phone":null`. Check each `goPath` against `/api/go?shop=<slug>&from=shop`. On a copy with made-up stock, every shop has `"madeUpStock":true`. At 2d6-games-tulsa both `weeklyEvents` and `eventsThisWeek` are empty lists.
- **Search area.** Run `$V run shops-area -- curl -s -i 'http://127.0.0.1:<port>/api/shops?place=36.154,-95.9928&miles=8'`. Expect only shops 8 miles away or less, nearest first, each with `distanceMiles`. On Dec 10, 2026 that was 5 shops with dice-addiction-tulsa first.
- **Bad area.** Run `$V run shops-bad -- curl -s -i 'http://127.0.0.1:<port>/api/shops?place=nope&miles=8'`. Expect `HTTP/1.1 400 Bad Request`, `cache-control: no-store` and a body that starts `{"ok":false,"refusal":"bad-request","message":"place takes a latitude`.
- **Unlisted.** Run `$V sql unlist "UPDATE shop SET listed = false WHERE slug = 'board-wipe-owasso'"`, then the List step again as `$V run shops-unlisted -- curl -s -i 'http://127.0.0.1:<port>/api/shops'`. Expect 15 shops and no board-wipe-owasso. No snapshot is needed.
- **Log.** Run `grep -c '"route":"/api/shops"' <run folder>/web.log`. Expect the number of requests sent to `/api/shops`. Run `grep -c 'place=' <run folder>/web.log`. Expect 0.
- **Put the shop back.** Run `$V sql relist "UPDATE shop SET listed = true WHERE slug = 'board-wipe-owasso'"`.
- **No stock yet.** Run the List step. Expect `"noStockYet":false` on every shop. Take one shop's stock away with `$V sql lines "DELETE FROM stock_line WHERE shop_id = (SELECT id FROM shop WHERE slug = 'trade-routes-tulsa')"` and `$V sql arrival "DELETE FROM stock_arrival WHERE shop_id = (SELECT id FROM shop WHERE slug = 'trade-routes-tulsa')"`, then run `$V run shops-no-stock-yet -- curl -s 'http://127.0.0.1:<port>/api/shops'`. Expect trade-routes-tulsa alone with `"noStockYet":true`, though every shop's inventory route is `none`. Repeat the [coverage counts](cards.md#read-stock-coverage). Expect one fewer arrival. Put the stock back with `$V run restock -- npm run -s dev-stock`, and ask again. Expect no shop marked. With a daemon, run `$V daemon snapshot --stock-only` before the next search.
- **Open now and events this week.** Run `TZ=America/Chicago date`, then the List step. Expect each shop's `openNow` to match its `hours` for that day and time. Expect each shop's `eventsThisWeek` to hold each of its `weeklyEvents` once, with a `date` from today through six days on, soonest first. An event earlier today still counts.
- **Closed, unknown and past midnight.** Run `$V sql closed "UPDATE shop SET hours = (SELECT jsonb_object_agg(day, '[]'::jsonb) FROM unnest(ARRAY['mon','tue','wed','thu','fri','sat','sun']) AS day) WHERE slug = 'trade-routes-tulsa'"` and `$V sql no-hours "UPDATE shop SET hours = NULL WHERE slug = '2d6-games-tulsa'"`. For the overnight check, use a closing time later than the current Tulsa time and earlier than yesterday's opening time. For example, before 19:00 in Tulsa, use 20:00 yesterday to an hour from now. Run `$V sql past-midnight "UPDATE shop SET hours = jsonb_set(jsonb_set(hours, '{<today>}', '[]'), '{<yesterday>}', '[[\"20:00\",\"<an hour from now>\"]]') WHERE slug = 'black-cat-gaming-sperry'"`, with days as `mon` to `sun` and the time as `HH:MM` in Tulsa, earlier than 20:00. Run `$V run shops-open-now -- curl -s -i 'http://127.0.0.1:<port>/api/shops'`. Expect trade-routes-tulsa `"openNow":"closed"`, 2d6-games-tulsa `"openNow":"unknown"` and the past-midnight shop `"openNow":"open"`. Put the hours back with `$V run reload-shops -- npm run -s import:shops`, and ask again.

## Gotchas

- A count or a shop named here is from the shop file on Dec 10, 2026. Read `data/shops.json` when a step needs an exact value.
- Time the route only on the production site. The dev site compiles the route on its first request.
- `npm run dev-stock` gives every shop a made-up stock arrival, so no shop is marked until a step deletes one shop's stock rows.
- `openNow` and `eventsThisWeek` follow the clock. Read the time in Tulsa just before each request. On a weekday afternoon every shop may be open, so use the Closed step to see `closed`.
