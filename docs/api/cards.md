# Card and printing details

Use the `cardKey` from suggestions or search. Both routes return [`CardFound`](contract.ts) on success, even without reported stock. Their [refusals differ](#recover-from-an-error). Both use `Cache-Control: no-store`.

| GET request | What opens |
| --- | --- |
| `/api/cards/{cardKey}` | The card's [current default](README.md#choose-the-printing-to-open) |
| `/api/cards/{cardKey}?printing={scryfallId}` | That printing of this card |
| `/api/printings/{printingId}` | The printing with this Scryfall ID and its card |

Use the returned UUIDs. A card key is the oracle ID when available, otherwise the printing ID. Only [shown printings](../../GLOSSARY.md#cards) qualify. Keep the same [area](README.md#choose-a-search-area) when opening, switching, paging or checking a price.

## Open a saved search

A saved page can disappear when stock changes. This [search reply excerpt](../../apps/api/test/search-endpoint.test.ts) shows what happens when five matches shrink to four.

```json
{ "page": 3, "pageSize": 2, "lastPage": 2, "total": 4, "cards": [] }
```

If `page > lastPage` and `total > 0`, offer the last page. Change only `page`, keeping the words, sort, area and page size. With zero results, `lastPage` is 1. Show warnings, any spelling suggestion and [stock coverage](README.md#page-through-results). There's no page to open.

## Switch printings

Open a summary by `scryfallId`. Different art or languages can share a set and collector number. A selected printing stays open even off the current page or out of stock. It appears in `printings` only at its normal position.

Stocked printings at counted shops come first. Within each group, the [order](../../apps/api/src/db/search/representative.ts) favors released printings, then English, traditional treatment and latest release. Set code, collector number and Scryfall ID break ties. Without `printing` or `cursor`, the card opens `printings[0]`.

1. Use `pageSize` from 1 to 48 (default 24), in digits without a leading zero. Send it once.
2. Continue on `/api/printings/{printingId}` with the open ID. Without `printing`, the card route chooses a default on every request. Send `nextCursor` as `cursor` and stop at `null`.
3. Deduplicate by Scryfall ID. [Stock changes](../../apps/api/test/card-default-printing.test.ts) can move a printing across the cursor in either direction. Restart without a cursor to pick up skipped printings or after `invalid-cursor`. A cursor must be a single shown ID on this card with a following page.

## Display the selected printing

Use the selected printing for art, finishes, legalities and dated market prices. Read `faces` in order for text, stats and [pictures](README.md#show-a-picture). With no separate faces, use the card and printing fields. Allow missing face images and thumbnails.

`marketPrices` holds TCGplayer prices by finish via MTGJSON. Missing finishes have no entry. A treatment such as `galaxyfoil` uses the foil price. Show the date and [credit both sources](../architecture.md#5-licensing-and-data-terms).

## Find copies of the selected printing

Each summary's `shopCount` counts distinct shops reporting that printing in stock. Read [stock coverage](README.md#page-through-results) before explaining a zero, including on 409 alternatives.

`shops` lists only counted shops reporting copies of the selected printing, nearest first then by slug. Listings with zero copies or an out-of-stock flag are omitted. Show [unknown quantities](README.md#identify-a-listing), [unquoted prices](README.md#money) and [made-up stock](README.md#made-up-stock-in-development) explicitly. For the shop link from this printing, use [that shop's `goPath`](README.md#follow-a-shop-link).

## Open a picture or a shop price

**Picture.** Open the card with `printing` set to the search result's `printing.scryfallId`. Keep the search area on both requests.

**Shop price.** To check the [quote](../../GLOSSARY.md#prices), start with the same card request. Add the following values with `URLSearchParams`. Only the card route accepts a price check. Send `printing`, `q`, `shop` and `price` together, each once.

| Parameter | Value from search |
| --- | --- |
| `q` | Original text including filters and display options |
| `shop` | Chosen shop's exact slug |
| `price` | That shop's `lowestShopPrice`, decimal USD text from `0.01` to `99999999.99` with two decimals and no extra leading zeros |

If the price is `null`, show stock without a price link. Keep the original quote on a [retry](README.md#wait-and-resend).

On success, `printing` and `shops` still describe the pictured printing. Read `offer` separately and show its warnings. The server checks current stock at the chosen shop against the search filters. A single copy must meet all AND conditions. A cheap nonfoil and a costly foil can't satisfy `is:foil shopprice<10`.

- **`unique:cards` (default)** allows another matching printing of the card.
- **`unique:prints`** requires the pictured printing.
- **`unique:art`** groups by artwork across cards. The [grouping rule](../../apps/api/src/db/search/engine.ts) considers illustration IDs and whether the back repeats the front. Printings without illustration IDs form one group. Search can quote another card in the group. The card route checks only the requested card within that group, so the offer can be `changed` or `unavailable` even with unchanged stock.

Compare the original quote with the current offer. A cheaper listing can win. Equal prices don't establish that the same copy is still available.

| `offer.status` | Player action |
| --- | --- |
| `unchanged` | Show all matches tied at the current lowest price. Let the player choose. |
| `changed` | Show both prices. Require explicit confirmation of the new amount, even a decrease, before choosing a copy or continuing to the shop. |
| `unavailable` | No priced copy qualifies. Remove the offer link and refresh search. The shop may have withdrawn stock, stopped quoting a price or left the area. |

Ties follow the search's printing preference, then Scryfall ID, finish, condition and language. Open `/api/printings/{match.scryfallId}` and check the [chosen listing](README.md#identify-a-listing) and price at `offer.shop`. If they no longer agree, refresh and let the player choose again. For the shop link, use [that match's own `goPath`](README.md#follow-a-shop-link).

## Recover from an error

- **409 `printing-unavailable` on the card route.** The requested printing disappeared, is hidden or belongs to another card. Keep the card open, explain what happened and let the player choose from `printings`. Drop any cursor to see the default first. The reply has no offer. Search again before quoting a replacement.
- **404 on either route.** The card has no shown printing or the printing path names an unknown or hidden printing. Refresh the source list.
- **Price check refused at 200.** Show the search message and warnings. Let the player edit the search before checking another quote.

For malformed requests, busy replies and timeouts, follow the [shared refusal table](README.md#refusals). Keep the selection when retrying.

## Response sizes

`pageSize` limits printing summaries only. The reply still includes the selected printing's listings and, for a price check, every tied match.

## Examples from a local copy

### One picture and a different printing at the shop

In this [fixture](../../apps/api/test/card-trip.test.ts), search shows Lightning Bolt M11 #1. Test Midtown quotes $2.01 for LEA #2. In this **partial card reply**, the match's shop link names LEA #2.

```json
{
  "printing": { "setCode": "m11", "collectorNumber": "1" },
  "offer": {
    "shop": "test-midtown",
    "status": "unchanged",
    "previousPrice": "2.01",
    "currentPrice": "2.01",
    "matches": [
      {
        "setCode": "lea",
        "collectorNumber": "2",
        "scryfallId": "00000000-0000-4000-8000-000000000002",
        "goPath": "/api/go?shop=test-midtown&from=card&printing=00000000-0000-4000-8000-000000000002"
      }
    ]
  }
}
```

Reopen the same quote after a rise to $3.00. The offer returns `changed` with `previousPrice: "2.01"` and `currentPrice: "3.00"`. If the shop withdraws the last priced match, the card still opens. This is the **complete `offer` field only**.

```json
{
  "shop": "test-midtown",
  "previousPrice": "2.01",
  "warnings": [],
  "status": "unavailable",
  "currentPrice": null,
  "matches": []
}
```

## Try the client

**The [example client](card-trip.ts) can record one local shop click.** Use Node 24 on a fresh [verification copy](../../.agents/skills/verify-localcardboard/features/card-trip.md) with made-up stock only. Bun can retry a shop link after a connection loss. Never use a shared development API or a live database.

1. Build and start the copy's API in production mode as in the recipe. Set `BASE` to its HTTP loopback `prod site` URL. Run from that copy's checkout. The client requires a 200 for the build manifest and rejects `development`. The build ID can't verify database isolation. Never run a second API server from this checkout's `apps/api/.next`.
2. Count `shop_click` rows on the copy. Run once.

   ```sh
   node docs/api/card-trip.ts "$BASE" board-wipe-owasso "$(cat apps/api/.next/BUILD_ID)"
   ```

3. At `step: "visit"` the client stops at the 302. Compare `location` with the shop's website and verify one new click for the shop, page `card` and first match's printing. **Never follow the external redirect or retry the shop link**, even if the reply was lost.

The client opens the suggestion's default and the search picture separately. It tries another printing on the page if available.

- If the picture disappeared, the example tries the first alternative and stops at `replaced` on success, before pricing or visiting. In the app, let the player choose.
- `no-match` means the search result didn't pair this card with this shop. Check warnings and stock coverage. `unpriced` means the shop gave no price.
- A changed or unavailable offer stops at `price`. For an unchanged offer the client requests two copies of the first match's printing with an `exact` pasted deck. One copy each of two different printings won't do.
- The client checks the listings used for the deck against the offer, their count and subtotal before requesting the match's link. On a mismatch, recheck stock before following the shop link. See the [client tests](../../apps/api/test/card-trip.test.ts) for interruptions and lost replies.
