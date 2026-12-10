# Shops

The site lists the counted shops at `/api/shops` as JSON: each shop's name, street, city, state, postal code, phone, website, map point, time zone, hours, weekly events and the date its schedule was checked. With a search area it lists only the shops inside it, nearest first, each with its distance in miles. A shop that is not listed never appears. A shop with no stock arrival on record carries `"noStockYet":true`, whatever its inventory route (decision 162).

## Sub-features

- `shops-list` lists every listed shop by slug, with each field as the shop file gave it.
- `shops-go-path` gives each shop a `goPath`, `/api/go?shop=<slug>`, the link that counts a click ([Shop links](./go.md)).
- `shops-area` lists only the shops inside `place` and `miles`, nearest first, each with `distanceMiles`.
- `shops-missing` gives `null` for a shop with no phone, no hours or no checked date, and `[]` for no weekly events.
- `shops-bad-area` answers 400 with an `error` for a place or miles it can't read, and sends no query.
- `shops-unlisted` drops a shop from the next answer once it is not listed.
- `shops-no-store` answers every request, the 400 too, with `cache-control: no-store`.
- `shops-no-stock-yet` marks each shop with no stock arrival on record with `"noStockYet":true`, and every other shop with `false`.

## How to get to it (user POV)

- Open `/api/shops` on the production site.
- Open `/api/shops?place=<lat>,<lng>&miles=<miles>` for a search area.

## Driving it with lcb-verify

Preconditions:

- `$V launch --web`, then `$V web prod`, and `$V doctor` exits 0. Read `<port>` from doctor's `prod site` line.
- The answer reads Postgres only, so the daemon is not needed.

- **List.** Run `$V run shops -- curl -s -i 'http://127.0.0.1:<port>/api/shops'`. Expect `HTTP/1.1 200 OK`, `cache-control: no-store` and 16 shops. Board-wipe-owasso's `street`, `phone`, `website` and `hours.mon` equal its entry in `data/shops.json`. Chronoforge-broken-arrow has `"phone":null`.
- **Search area.** Run `$V run shops-area -- curl -s -i 'http://127.0.0.1:<port>/api/shops?place=36.154,-95.9928&miles=8'`. Expect only shops 8 miles away or less, nearest first, each with `distanceMiles`. On Dec 10, 2026 that was 5 shops with dice-addiction-tulsa first.
- **Bad area.** Run `$V run shops-bad -- curl -s -i 'http://127.0.0.1:<port>/api/shops?place=nope&miles=8'`. Expect `HTTP/1.1 400 Bad Request`, `cache-control: no-store` and a body that starts `{"error":"place takes a latitude`.
- **Unlisted.** Run `$V sql unlist "UPDATE shop SET listed = false WHERE slug = 'board-wipe-owasso'"`, then the List step again as `$V run shops-unlisted -- curl -s -i 'http://127.0.0.1:<port>/api/shops'`. Expect 15 shops and no board-wipe-owasso. No snapshot is needed.
- **Log.** Run `grep -c '"route":"/api/shops"' <run folder>/web.log`. Expect the number of requests sent to `/api/shops`. Run `grep -c 'place=' <run folder>/web.log`. Expect 0.
- **Put the shop back.** Run `$V sql relist "UPDATE shop SET listed = true WHERE slug = 'board-wipe-owasso'"`.
- **No stock yet.** Run the List step. Expect `"noStockYet":false` on every shop. Take one shop's stock away with `$V sql lines "DELETE FROM stock_line WHERE shop_id = (SELECT id FROM shop WHERE slug = 'trade-routes-tulsa')"` and `$V sql arrival "DELETE FROM stock_arrival WHERE shop_id = (SELECT id FROM shop WHERE slug = 'trade-routes-tulsa')"`, then run `$V run shops-no-stock-yet -- curl -s 'http://127.0.0.1:<port>/api/shops'`. Expect trade-routes-tulsa alone with `"noStockYet":true`, though every shop's inventory route is `none`. Put the stock back with `$V run restock -- npm run -s dev-stock`, and ask again. Expect no shop marked.

## Gotchas

- A count or a shop named here is from the shop file on Dec 10, 2026. Read `data/shops.json` when a step needs an exact value.
- Time the route only on the production site. The dev site compiles the route on its first request.
- `npm run dev-stock` gives every shop a made-up stock arrival, so no shop is marked until a step deletes one shop's stock rows.
