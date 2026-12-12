# Open a picture and check a shop price

A player chooses a shop price, checks two copies of the matched printing and follows the shop link. The picture can show a different printing.

## Sub-features

- `card-picture` opens the suggestion's card key and the search result's printing, then switches printings.
- `card-offer` checks the original shop price and matching copies.
- `card-visit` checks an exact deck and follows the returned link once.

## How to get to it (user POV)

Use the [standalone client](../../../../docs/api/cards.md#try-the-client). It calls `GET /api/suggest`, `GET /api/search`, both card routes, `POST /api/deck` and `GET /api/go`.

## Driving it with lcb-verify

Preconditions:

- Start with a fresh copy and run `$V web prod`. Use only made-up stock.
- Use the same shop throughout. The example expects two copies on one priced Lightning Bolt line at Board Wipe.
- Count clicks before each run. A successful run adds one. Never follow the redirect.

```sh
SHOP=board-wipe-owasso
$V web start prod LCB_SEARCH_FALLBACK=off
BASE=$($V doctor | awk '/^prod site / {print $3}')
$V sql before 'SELECT count(*) FROM shop_click'
$V run trip -- env -u DATABASE_URL -u LCB_SEARCH_SOCKET -u LCB_SEARCH_SNAPSHOT \
  node docs/api/card-trip.ts "$BASE" "$SHOP"
$V sql after 'SELECT count(*) OVER (), s.slug, c.page, c.scryfall_id,
  c.scryfall_id IN (SELECT l.scryfall_id FROM stock_line l
    WHERE l.shop_id = s.id AND l.in_stock AND l.quantity >= 2) AS stocked
  FROM shop_click c JOIN shop s ON s.id = c.shop_id ORDER BY c.clicked_at DESC LIMIT 1'
```

Expect daemon replies, a different `other` printing and `step: "visit"`. Check the deck subtotal in cents against twice the quoted shop price. Compare the 302 location to the shop website. The new row must give the chosen slug, page `card`, the first offer match's ID and `stocked` true. Check `web.log` for no lost click, search text, coordinates or deck list. Save it before restarting the site.

For [fallback](search-daemon.md), run `$V web start prod`, read `BASE` again, then `$V daemon stop`. Repeat the count and client commands. Expect the same picture, warnings, offer, subtotal and redirect. Check the fallback warning. Run `$V daemon start`.

Before a [new arrival](stock-import.md), save both the [price URL](../../../../docs/api/cards.md#open-a-picture-or-a-shop-price) and the shop link from `offer.goPath`. Change the shop price, then withdraw the line. Open the saved price URL after each import. Expect `changed`, then `unavailable` with no link.

Restore the stock and [hide the shop](../../../../docs/agents/journeys.md#publish-stock). The saved price URL still returns HTTP 200 with `offer.status` set to `unavailable`. The saved shop link returns 404. Check that none of these requests added a click. Run `$V cleanup` after the checks.

## Gotchas

- A new client run starts a new search. It cannot test an old quote.
- To repeat the trip after a restore in the [rehearsal box](../../../../docs/agents/server.md), run `deploy/check/box.sh probe docs/api/card-trip.ts http://127.0.0.1:3000 "$SHOP"`. Run the queries above against the restored database in the box. Compare the result with the saved stock and clicks before the visit.
