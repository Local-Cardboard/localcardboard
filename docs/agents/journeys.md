# Player journeys

Pick the action the player takes. Run its tests, then try the next action on a [verification copy](../../.agents/skills/verify-localcardboard/SKILL.md). Use the [feature recipes](../../.agents/skills/verify-localcardboard/features/README.md) for individual checks.

For the trip below, set `V=src/tools/lcb-verify.sh` and run `$V doctor` first. Leave another owner's run alone. On a fresh copy, run `$V launch --daemon --web`, then `$V web prod`. Take `BASE` from the `prod site` line of `$V doctor`. Use this production URL throughout the trip, even where an individual recipe uses the dev site. Keep the same search area throughout. The example omits it. Save the evidence and run `$V cleanup` even if a step fails.

## Find a card

[GET /api/suggest](../../src/db/search/suggest-endpoint.ts) looks up names in the [name indexes](../adr/0160-compact-autocomplete-index-and-weighted-scorer.md). A player can search even when suggestions are empty. [GET /api/search](../../src/db/search/search-endpoint.ts) matches `card_printing` against the listed shops' `stock_line` rows. Check `ok` and read warnings. A refusal can return HTTP 200.

Try [suggestions](../../.agents/skills/verify-localcardboard/features/suggest.md) for `lightnig bolt`. [Search](../../.agents/skills/verify-localcardboard/features/search.md) for the suggested name. Keep the card key. The [picture](../adr/0069-representative-printing.md) can show a different printing from the one behind a [shop price](../adr/0068-shop-and-shopprice-words.md). Repeat with `shop:<slug> unique:prints` to see which printings the shop offers. To [follow a shop link](#follow-a-shop-link) from one of those printings, set `FROM=search`, `SHOP` to its shop slug and `PRINTING` to its `printing.scryfallId`.

Open [card details](../api/cards.md) with the suggestion's key. Pick a printing from `printings`. Open its `scryfallId` by both routes and compare the selected printing and faces. A missing selection gives alternatives. Check the [endpoint tests](../../test/card-endpoint.test.ts). Keep the search area on both requests. Compare `shopCount` with the number of shops on the selected printing.

[Open the search picture and the shop price](../api/cards.md#open-a-picture-or-a-shop-price) separately. Use the same card key, displayed printing and area. For the price, add the original `q`, the chosen shop's `shop` slug and its quoted `price`. Compare `offer.matches` with the [stock lines](../../test/card-offer.test.ts). If there are matches, open one by its Scryfall ID. For the [shop link](#follow-a-shop-link), set `FROM=card`, `SHOP` to `offer.shop`, `PRINTING` to the match’s Scryfall ID and `GO` to `offer.goPath`. An unavailable offer has no link. On a fresh copy, use the [stock recipe](../../.agents/skills/verify-localcardboard/features/stock-import.md) to change the shop price and then withdraw the line. Reopen the old link each time. Check both prices and the empty result when no priced match remains.

Check [stock coverage](../api/cards.md#find-copies-of-the-selected-printing) against the [shop list](../../.agents/skills/verify-localcardboard/features/shops.md). Count shops with `noStockYet: false` and compare with `shopsWithArrivals`. For an empty list of shops with copies, distinguish missing stock reports from an accepted empty list. See the [stock tests](../../test/card-stock.test.ts) and [decision 7](../adr/0007-one-stock-table.md).

Open a printing with a positive shop count. Use its ID as `PRINTING`. Check the stock lines and `openNow` against the shop's hours in its time zone. Keep the shop's slug as `SHOP` and its `goPath` as `GO`. Set `FROM=card` and [follow the shop link](#follow-a-shop-link).

Check [suggestions](../../test/suggest-endpoint.test.ts), [search replies](../../test/search-endpoint.test.ts), [picture choice](../../test/search-representative.test.ts) and [copy filters](../../test/search-copies.test.ts).

## Check a deck

[POST /api/deck](../../src/lib/deck/deck-endpoint.ts) [matches a paste](../../src/lib/deck/check.ts) to `card_printing` and [counts copies](../../src/lib/deck/cover.ts) from each listed shop's stock. Keep unresolved entries visible. Check `shopsLeftOut` and `mayHaveMore` before describing a shortfall. See [decision 127](../adr/0127-deck-matching-existing-tables.md), [deck tests](../../test/deck-check.test.ts) and [route tests](../../test/deck-endpoint.test.ts).

Use the [pasted deck recipe](../../.agents/skills/verify-localcardboard/features/deck.md) with one stocked card. From a shop that covers it, keep the slug and the printing the shop supplied. Use Bash and jq for these examples.

```sh
FROM=deck
deck=$($V run paste -- curl -qfsS "$BASE/api/deck" -H 'Content-Type: application/json' \
  --data '{"list":"1 Lightning Bolt"}')
read -r SHOP PRINTING < <(jq -er 'first(.shops[] | select(.covered > 0) |
  [.shop.slug, .needs[0].lines[0].scryfallId] | @tsv)' <<<"$deck")
```

If there is no covered copy, choose another card from search. Use the same name below.

## Follow a shop link

Find `SHOP` in [GET /api/shops](../../src/db/shops-endpoint.ts) and check its `goPath`. From a card, follow the link the card returned. From search or a deck, use the shop list link. If the shop disappeared or the links differ, refresh the results. [GET /api/go](../../src/db/go-endpoint.ts) checks the current `shop` record. It returns 404 for a hidden shop. A redirect can still succeed when a [click write](../../src/db/clicks.ts) fails. Check `clickLost` in the [request log](../../src/lib/request-log.ts).

Follow the [shops](../../.agents/skills/verify-localcardboard/features/shops.md) and [shop link](../../.agents/skills/verify-localcardboard/features/go.md) recipes. Set `FIREFOX` as in the link recipe. Count `shop_click` rows before and after. Never follow the redirect off the copy.

```sh
(
set -euo pipefail
listed=$($V run path -- bash -o pipefail -c 'curl -qfsS "$1/api/shops" |
  jq -er --arg shop "$2" ".shops[] | select(.slug == \$shop) | .goPath"' _ "$BASE" "$SHOP")
if [[ ${FROM:?} == card ]]; then
  [[ ${GO:?} == "$listed" ]]
else
  GO=$listed
fi
$V sql before 'SELECT count(*) FROM shop_click'
$V run visit -- curl -qsS -i -A "$FIREFOX" "$BASE$GO&from=${FROM:?}&printing=${PRINTING:?}"
$V sql after 'SELECT count(*) FROM shop_click'
$V sql last 'SELECT s.slug, c.page, c.scryfall_id FROM shop_click c
  JOIN shop s ON s.id = c.shop_id ORDER BY c.clicked_at DESC LIMIT 1'
)
```

Expect 302 to that shop and one new row with the slug, the page you came from (`card`, `deck` or `search`) and the printing. A prefetch adds none. Check [redirects](../../test/go-endpoint.test.ts), [clicks](../../test/clicks.test.ts) and [pool isolation](../../test/pools.test.ts) against [161](../adr/0161-clicks-counted-by-our-own-redirect.md) and [164](../adr/0164-each-heavy-kind-of-request-gets-a-pool-of-its-own.md).

## Publish stock

[Stock imports](../../src/imports/stock.ts) write `stock_arrival` and `stock_line`. [Shop imports](../../src/imports/shops.ts) control which shops appear. A first accepted empty list means the source offers no copies. Without an accepted delivery, `noStockYet` means the stock is unknown. See the [arrival decisions](../adr/README.md#read-stock-and-accept-a-delivery), [stock tests](../../test/stock.test.ts), [shop import tests](../../test/import-shops.test.ts) and [shop list tests](../../test/shops-endpoint.test.ts).

Use the [stock recipe](../../.agents/skills/verify-localcardboard/features/stock-import.md) for deliveries. To check a listing change on the copy, first search for `shop:<slug> name:/^Lightning Bolt$/ unique:prints` and find the deck's printing. Then hide that shop using a temporary copy of the shop file.

```sh
hidden=$(mktemp)
jq --arg shop "$SHOP" 'map(if .slug == $shop then .listed = false else . end)' data/shops.json > "$hidden"
$V run hide -- npm run -s import:shops -- "$hidden"
rm "$hidden"
```

Repeat the search immediately. Check that the offer disappears, the shop list and deck drop the shop and its link returns 404. Restore with `$V run restore -- npm run -s import:shops -- data/shops.json` and check all four answers. Use a prefetch to check the restored link without adding a click. Repeat with the [daemon](../../.agents/skills/verify-localcardboard/features/search-daemon.md) stopped. Expect a [publication error](database.md#refresh-search-after-an-import) after the database commit. Postgres must show the new result even before recovery.
