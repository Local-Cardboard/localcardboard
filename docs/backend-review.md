# From a card name to a shop

Backend review · December 11, 2026 · `7c3388b` · Tulsa pilot

**Keep the search engine, database and import code. Fix how a change reaches search, then connect one card to one shop all the way through.** The biggest risk I found is that two working parts can give a player conflicting answers. A rewrite would leave that problem unsolved.

This review describes the six HTTP routes at `7c3388b`. The recommendations were proposals. See the [architecture map](architecture.md#3-system-overview) for the current routes and the [update after #955](#shop-links-under-load) for the change to database connections.

## What happens when a player searches for Lightning Bolt

I ran the production build locally against a disposable copy of Postgres with 111,114 printings, 16 listed shops and 88,914 **made-up** stock lines. All shop prices and quantities below are examples from that copy.

1. **Find the card.** Typing `lightnig bolt` put Lightning Bolt first. Suggestions and search returned the same card key. A search within 30 miles of central Tulsa returned one card and 15 shops.
2. **Choose a copy.** Search showed FDC #163 as the representative printing. One shop's lowest shop price was $18.55. Its only matching stock line was for **STA #105, in Japanese**. Both answers were correct. A player could easily mistake the shop price for the price of the pictured printing.
3. **Inspect it.** Searching again with `shop:` and `unique:prints` identified STA #105. The search response still lacked condition, language, quantity and last updated. There is no production route to open the card by key. The [development tool](../src/tools/dev-assets.ts) can supply artwork, text and market prices, but runs separately.
4. **Check a deck.** Pasting `2 Lightning Bolt (STA) 105` in exact mode found two Near Mint, Japanese nonfoil copies at that shop. The command and API agreed on $37.10. This proves the backend can describe those copies. A deck check only returns the lines it used to fill the request, so it would make a poor substitute for a card view.
5. **Go to the shop.** The shop's slug led to its hours, distance and `goPath` in the shop list. A GET with the page and printing returned a redirect to the shop website. A prefetch also redirected. Together they recorded one click. The check stopped at the redirect.

The first missing step is small enough to name. **A player should be able to open a card, identify the copy behind a shop price and follow a working link.**

## Where the answers disagree

### A hidden shop can still appear in search

I hid Board Wipe in a copy of the shop file and ran the normal shop import. The import succeeded. The shop list and deck check both dropped the shop. The daemon kept showing Lightning Bolt there. The shop link returned 404. A fresh health check contacted the daemon and reported both services healthy.

A stock-only snapshot reload removed the result. Reimporting the original file and reloading restored it. I reproduced the broken link twice. When I stopped the daemon separately, Postgres gave the same Lightning Bolt search response as the daemon on unchanged data.

**Cause.** Postgres owns the records. The daemon serves a copy. [Imports](../src/db/import-run.ts) and [snapshot publication](../src/tools/searchd-snapshot.ts) are separate operations. [Health](../src/lib/health/daemon.ts) checks whether the daemon answers. A working daemon serving old data never triggers the normal fallback. This is tracked in [LCB-313](https://linear.app/local-cardboard/issue/LCB-313/search-still-sends-players-to-a-hidden-shop-after-importshops-and-its).

**Proposed fix.** When the daemon is enabled, give the import process one way to publish changes. Record pending work when the database change commits. Refresh shops and stock together. Rebuild fully when cards, sets, tags or market prices change. Even an [unchanged card file](../src/lib/scryfall/import.ts) can refresh sets and card types. A pending full build takes precedence over a stock-only update.

Confirm the running daemon loaded the intended snapshot before reporting publication complete. Keep a failed refresh visible and retryable across a restart. Preserve newer changes that arrive during a build. If a shop loses its listing and publication fails, use Postgres for affected searches until the results agree. Test that fallback under load. Running Postgres alone initially is simpler, but broad searches cost more.

### An empty search has several meanings

I narrowed the search area to one shop and refreshed the snapshot after each change.

| What the shop supplied | Search for Lightning Bolt | Shop list and deck check |
| --- | --- | --- |
| No stock arrival | No results, one card left out | `noStockYet: true` |
| An accepted empty file | Same response, byte for byte | `noStockYet: false` |
| Two copies at $1.23 each | One result at $1.23 | Deck check covered both copies |

The empty responses follow [decision 162](https://github.com/Local-Cardboard/localcardboard-api/blob/7c3388b60b25b3a9c260b342edb7502a299cd664/docs/adr/0162-listed-shops-with-no-stock-arrival-are-marked.md). A search area with no shops also returned no results and one card left out. Adding `include:unstocked` found the card. A client cannot infer “sold out” from any of those empty results.

Use the counted shops and their stock arrivals to distinguish **no shops in the area**, **stock unknown** and **no matching copies reported**. Where coverage is partial, show how many shops supplied stock. Report last updated separately. Having received a file once says little about how current it is.

### Shop links under load

At `7c3388b`, search fallback, deck checks, shop lookups and redirects shared the main database pool. A deck check could delay a shop link past its one-second limit ([LCB-307](https://linear.app/local-cardboard/issue/LCB-307)). The load findings came from existing reports. This review exercised normal requests and fallback.

**Update after [#955](https://github.com/Local-Cardboard/localcardboard-api/pull/955).** At `be71c32`, shop links and their clicks have a [dedicated connection](../src/db/client.ts). The [redirect](../src/db/go-endpoint.ts) still sends the player to the shop if the click write fails or stores no row. The [request log](../src/lib/request-log.ts) now records that loss as `clickLost: true`. See [decision 164](https://github.com/Local-Cardboard/localcardboard-api/blob/be71c32468d4176a1b767870a062616b83123853/docs/adr/0164-each-heavy-kind-of-request-gets-a-pool-of-its-own.md) for the deck limit and rehearsal results.

Keep checking redirects with the daemon down. Overloaded searches ([LCB-311](https://linear.app/local-cardboard/issue/LCB-311)) and heavy shop traffic on the web server ([LCB-312](https://linear.app/local-cardboard/issue/LCB-312)) remain separate risks.

## Who should own each decision

Keep one backend with a small HTTP interface. The code under `src/lib` and `src/db` already calls across those folders in both directions. Moving files alone would leave the hard decisions scattered. For the next feature, organize the work around these responsibilities.

- **The UI** chooses how to display cards and remembers the player's selection. It sends identifiers and the search area. It should never need database access, the development server or a second set of rules for matching copies.
- **The API** validates the request and returns one documented answer. Keep [route files](../src/app/api/) short. Keep command output and HTTP formatting separate from the code that decides which records count.
- **The card view** should gather printing, market price, stock and shop information in a consistent database read. Reuse the existing rules for each. The [deck check](../src/lib/deck/check.ts) already reads related records together so they agree during an import.
- **The imports** own writes and publication. **Search** owns filtering, ranking and representative printings. Keep the daemon focused on those searches and suggestions. A card key is enough for Postgres to find a card directly.

## The first card view

Start with one proposed request, `GET /api/cards/{cardKey}`. Search and suggestions already supply the key. Let the client pass the selected printing ID and the same search area. A shared link can keep the printing while leaving the player's location out.

| What the player needs | What the backend should return |
| --- | --- |
| Recognize the card | Name, rules text, mana cost, type, legalities and each face's own fields |
| See the printing they chose | Set, collector number, art, artist, finishes and dated market prices by finish |
| Switch printings | A compact list with thumbnails, set, collector number and the number of shops with copies in the search area. Load more as needed. |
| Decide where to go | Stock lines grouped by printing and shop, with finish, condition, language, quantity, shop price and last updated. Include distance, open now and a shop link. |

Keep the request useful when no shop has supplied stock. Use the same [shown printing rule](../src/db/shown-printings.ts) as search. Validate that the chosen printing belongs to the card. If it has disappeared, say so and offer the other shown printings. Never silently substitute another printing.

**Preserve what the player selected.** Opening the picture should keep that printing. A price labelled “from” can cover several printings. To open the exact offer, carry the matching printing and copy details from search or resolve the original filters when opening the card. The current price alone cannot identify a stock line. A cheap nonfoil must never satisfy a foil search. If a shop has since changed its stock, show the new answer and explain the change.

**Keep the first response small.** The catalogue had 70 shown printings of Lightning Bolt and 880 of Forest. Return full details for the selected printing. Measure Forest before choosing a page size. Load rulings independently so an upstream outage cannot block shop details. Add a batch lookup when a second player journey, such as recently viewed cards, needs it.

## What to keep, simplify or retire

I traced the local imports under `src/`. I found no cycle among the static runtime imports I followed. The six routes do not pull in the development server or import commands. Both Knip checks passed. [Knip's configuration](../knip.jsonc) deliberately counts tools as entry points and exempts some test helpers. Passing those checks cannot show that a player can reach a feature.

| Area | Recommendation |
| --- | --- |
| Search | Keep the [shared reader](../src/db/search/refusals.ts), SQL reference and fast daemon. [SQL](../src/db/search/copies.ts) and the [daemon response reader](../src/db/search/daemon-search.ts) both describe search results. Test any change to those fields on both paths. |
| Card data | Share the printing and face readers that [development assets](../src/tools/dev-assets.ts) need with the new route. Keep the development image cache and raw source data out of the public response. Retire the duplicate extraction code once both callers use the same reader. |
| Shops and stock | Reuse [counted shops](../src/db/shops.ts), [schedules](../src/lib/schedule.ts), [market prices](../src/db/prices.ts) and [stock lines](../src/db/stock.ts). Only tests currently call `cardStock`. Give its query a production caller and keep the stock rules in one place. |
| Search area | Search calls [a command argument parser](../src/lib/command-args.ts). [Shops](../src/db/shops-endpoint.ts) parses the same query independently. Share one URL reader before adding a third caller. Keep the deck's POST body separate and share the geographic checks. |
| Frontend contract | Publish tested examples for success, missing data, refusal and busy responses. Search can refuse with HTTP 200. Deck checks can return 503. Search returns decimal shop prices as text. Deck lines use integer cents. Make units explicit and test the conversions once. |
| Events | Five [Oinkers Island events](../data/shops.json) name a second address only in a note. Sunday Commander starts at 11 am while the listed address opens at noon. Give events a venue before using shop hours or distance to recommend a trip. |
| Imports and operations | Keep the per-source lock, atomic saves, run log and [stock arrival rules](https://github.com/Local-Cardboard/localcardboard-api/blob/7c3388b60b25b3a9c260b342edb7502a299cd664/docs/adr/0142-a-sources-latest-stock-is-the-one-that-arrived-last.md). Replaying the same file did nothing. Forcing an older one failed and left the newer copies intact. Before a real feed, test printing resolution, unmatched lines and an unexpectedly empty file. |

## Recommended order

1. **Make a shop change visible everywhere.** Hide and restore a shop through the import process. After publication, search, shop list, deck check and redirect must agree without a manual reload. Repeat with a failed reload and a retry.
2. **Complete one card journey.** Open a search result, switch printings, find the correct shop price and follow the link. Prove it with a foil filter, a double-faced card, missing market prices and a shop with no stock arrival. Give the UI a working example in the same change.
3. **Prove the pilot can run.** Exercise mixed traffic in the [rehearsal box](agents/server.md). Schedule imports, alert on missed data or failed publication, and restore a backup into a clean database. Rebuild search and repeat the card journey before launch.
4. **Expand when a player needs it.** Add batch reads, rulings, more event tools or a two-shop deck plan one journey at a time. Keep each change small enough to verify from input to outcome.

For future reviews, start with the player's goal. Name the route that serves it, the record that owns the answer and what happens when that record changes or is absent. Finish by showing the next action works. A green unit test for each part can miss a broken link between them.

## How to repeat the checks

Use [verify-localcardboard](../.agents/skills/verify-localcardboard/SKILL.md) on a fresh copy. Run `launch --daemon --web`, then `web prod` and `doctor`. Use only that run's database and port. Stock and printings may change between copies.

- Follow [suggestions](../.agents/skills/verify-localcardboard/features/suggest.md) and [search](../.agents/skills/verify-localcardboard/features/search.md) with `name:/^Lightning Bolt$/`. Compare a shop's lowest price to its lines. Check an exact printing with [deck](../.agents/skills/verify-localcardboard/features/deck.md), then verify the [redirect and click](../.agents/skills/verify-localcardboard/features/go.md) without following the redirect.
- Compare [daemon and Postgres](../.agents/skills/verify-localcardboard/features/search-daemon.md) on the same data. For the hidden shop case, set one listed shop's `listed` to false in a **copy** of the shop file. Use the run's `import:shops` command. Check all four routes before and after `daemon snapshot --stock-only`. Allow the [health](../.agents/skills/verify-localcardboard/features/health.md) answer five seconds to expire. Restore the original file through the import and reload.
- In an area containing one shop, use the [no stock yet check](../.agents/skills/verify-localcardboard/features/shops.md). Then [import](../.agents/skills/verify-localcardboard/features/stock-import.md) an empty list and a newer file with a matching line. Reload after each change. Compare search, shops and deck. Run `cleanup` when done.

The review used a saved Moxfield fixture and a pasted deck. It did not contact Moxfield, a shop or a live deployment. The separate frontend was outside the checkout. An integrated browser journey remains to be verified when the card view is connected.
