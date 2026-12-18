# Player journeys

Pick the action the player takes. Run its tests, then try the next action on a [verification copy](../../.agents/skills/verify-localcardboard/SKILL.md). Use the [feature recipes](../../.agents/skills/verify-localcardboard/features/README.md) for individual checks.

Set `V=src/tools/lcb-verify.sh` and run `$V doctor` first. Leave another owner's run alone. On a fresh copy, run `$V launch --daemon --web`, then `$V web prod`. Take `BASE` and `RUN` from the `prod site` and `run folder` lines of `$V doctor`. Use the copy's production build even where a recipe uses dev. Keep the same search area throughout. The examples omit it. Save the evidence and run `$V cleanup` even if a step fails.

## Find a card

A player can [search](../../src/db/search/search-endpoint.ts) even when [suggestions](../../src/db/search/suggest-endpoint.ts) are empty. Check `ok` and warnings. Distinguish a [refusal of the player's text from a busy server](../api/README.md#read-a-reply).

Save page 3 of a search with five matches and `pageSize=2`. [Reopen it](../api/cards.md#open-a-saved-search) after a shop runs out and only four cards still match. Expect `page: 3`, `lastPage: 2` and `cards: []`. Follow the offered link. Check that only `page` changed and the right two cards appear in order.

Try [suggestions](../../.agents/skills/verify-localcardboard/features/suggest.md) for `lightnig bolt`. Open [card details](../api/cards.md) by `cardKey` without `printing` or `cursor`. For the [default printing](../api/README.md#choose-the-printing-to-open), expect `printing.scryfallId` to equal `printings[0].scryfallId`. [Search](../../.agents/skills/verify-localcardboard/features/search.md) for `lightning bolt` and look for that key. In the [stocked extra test](../../test/card-default-printing.test.ts), `include:extras` brings the missing card back with the default picture.

Pick a printing from `printings`. Open its `scryfallId` by both routes. Compare the printing, faces and [resolved pictures](../api/README.md#show-a-picture). Compare `shopCount` with the number of shops on the selected printing. Check the [alternatives for a missing selection](../../test/card-endpoint.test.ts).

[Open the search picture and the shop price](../api/cards.md#open-a-picture-or-a-shop-price) separately. Keep the pictured ID on both requests. Compare `offer.matches` with the [stock lines](../../test/card-offer.test.ts), including the `unique:art` case. After the player confirms any price change, open their chosen match by Scryfall ID. For a [visit](#follow-a-shop-link), use `offer.shop` and that match's `goPath`.

On a fresh copy, [reopen the original quote](../../.agents/skills/verify-localcardboard/features/card-trip.md#reopen-the-original-price) after a price change and again after withdrawal. Check both prices on `changed` and no matches or offer link on `unavailable`. The [example client](../../test/card-trip.test.ts) stops before a visit in both cases.

Check [stock coverage](../api/cards.md#find-copies-of-the-selected-printing) against the [shop list](../../.agents/skills/verify-localcardboard/features/shops.md). Compare `shopsWithArrivals` with the count of shops with `noStockYet: false`. Distinguish [missing reports from empty lists](../../test/card-stock.test.ts).

Add `shop:<slug> unique:prints` to the search. Open a stocked printing. Check the stock lines and compare `openNow` with the shop's hours in its time zone. [Check the shop links](#follow-a-shop-link) from search and the open printing.

Check [suggestions](../../test/suggest-endpoint.test.ts), [search replies](../../test/search-endpoint.test.ts), [picture choice](../../test/search-representative.test.ts) and [copy filters](../../test/search-copies.test.ts).

## Check a deck

Keep unresolved entries visible in [deck replies](../../src/lib/deck/deck-endpoint.ts). Check `shopsLeftOut` and `mayHaveMore` before describing a shortfall. See [deck tests](../../test/deck-check.test.ts) and [route tests](../../test/deck-endpoint.test.ts).

Try the [pasted deck recipe](../../.agents/skills/verify-localcardboard/features/deck.md) with one stocked card. These examples use Bash and jq.

```sh
deck=$($V run paste -- curl -qfsS "$BASE/api/deck" -H 'Content-Type: application/json' \
  --data '{"list":"1 Lightning Bolt"}')
read -r SHOP PRINTING GO < <(jq -er 'first(.shops[] | select(.covered > 0) |
  [.shop.slug, .needs[0].lines[0].scryfallId, .needs[0].lines[0].goPath] | @tsv)' <<<"$deck")
```

If there is no covered copy, choose another card from search. Use the same name below.

## Follow a shop link

For each [action](../api/README.md#follow-a-shop-link), set `SHOP` to the chosen slug and use its `goPath` unchanged as `GO`. Check `shop`, `from` and `printing` (or its absence) against the table and source reply. If the shop is missing from the [shop list](../../src/db/shops-endpoint.ts), refresh the results.

Set `FIREFOX` as in the [shop link recipe](../../.agents/skills/verify-localcardboard/features/go.md). Never follow the redirect off the copy or retry a counted visit.

```sh
(
set -euo pipefail
shops=$($V run listed -- curl -qfsS "$BASE/api/shops")
jq -er --arg shop "${SHOP:?}" '.shops[] | select(.slug == $shop) | .website' <<<"$shops"
$V sql before 'SELECT count(*) FROM shop_click'
$V run visit -- curl -qsS -i -A "$FIREFOX" "$BASE${GO:?}"
$V sql after 'SELECT count(*) FROM shop_click'
$V sql last 'SELECT s.slug, c.page, c.scryfall_id FROM shop_click c
  JOIN shop s ON s.id = c.shop_id ORDER BY c.clicked_at DESC LIMIT 1'
)
```

Compare the 302 `Location` with `new URL(website).href`. Expect one new row with `SHOP`, the expected page and the printing ID or SQL `NULL`. Check the [log](../../src/lib/request-log.ts) for `clickLost` even on a [successful redirect](../../test/go-endpoint.test.ts). A prefetch adds no row. See [clicks](../../test/clicks.test.ts) and [pool isolation](../../test/pools.test.ts).

## Publish stock

Distinguish a first empty delivery from unknown stock. Check [arrivals](../../test/stock.test.ts), [shop imports](../../test/import-shops.test.ts) and [shop listings](../../test/shops-endpoint.test.ts).

Use the [stock recipe](../../.agents/skills/verify-localcardboard/features/stock-import.md) for deliveries. Keep `SHOP`, `PRINTING` and `GO` from the [deck line](#check-a-deck). Find `PRINTING` in `shop:<slug> name:/^Lightning Bolt$/ unique:prints include:extras`. Then hide that shop on the copy.

```sh
hidden=$(mktemp)
jq --arg shop "$SHOP" 'map(if .slug == $shop then .listed = false else . end)' data/shops.json > "$hidden"
$V run hide -- npm run -s import:shops -- "$hidden"
rm "$hidden"
```

After each hide and restore, repeat the search immediately. For a [fresh deck check](../api/README.md#wait-and-resend), wait three seconds after the previous deck reply. Rerun only the `deck=` command with the same paste. Check `ok: true` and `shopsLeftOut: 0` in the reply. Require a new `/api/deck` request log line in `$RUN/web.log` without `"repeat":true`.

While hidden, expect the shop to disappear from search, the shop list and the deck. The saved `GO` must return 404 without a click. Restore with `$V run restore -- npm run -s import:shops -- data/shops.json`. Check that the shop returns in all three replies. Check `GO` with `Sec-Purpose: prefetch` for a 302 to its website and no new click.

Repeat with `$V daemon stop` and the socket still configured. Expect a [publication error](database.md#refresh-search-after-an-import) after commit. With `LCB_SEARCH_FALLBACK=postgres` (the default), check that search reflects each change before recovery. With `LCB_SEARCH_FALLBACK=off` on the site, expect HTTP 503 and `refusal: "unavailable"` from search. Run `$V daemon start` and [verify the restored listing through the daemon](../../.agents/skills/verify-localcardboard/features/search-daemon.md#stop-the-daemon-and-recover).
