# Count players sent to shops through our own redirect

**Shipped.** [`GET /api/go`](../../src/db/go-endpoint.ts) counts eligible clicks. HEAD, prefetches, router fetches and crawlers can follow the redirect without recording a click. Decision [164](0164-each-heavy-kind-of-request-gets-a-pool-of-its-own.md) covers the deadline and lost clicks.

A shop link goes to our server, which tries to count the click before it forwards the player to the shop's website. Each recorded click is one row in `shop_click`, written only by `recordShopClick` in `src/db/clicks.ts`. A row keeps the shop, the time, the printing the player looked at if any, and the page the click came from: `search`, `card`, `deck`, `shop` or none. It keeps no IP address and no user agent, as Ronny chose on Dec 9, 2026. Only a listed shop counts. A printing that is not stored, or a page outside the list, is stored as none, so an eligible click with bad metadata can still count.

## Considered Options

- **An analytics tool.** It sends what players do to another company, and it counts pages, not the shop a player chose.
- **Tagged links that shops read in their own analytics.** Only a shop that runs analytics would see them, and we would see no count.
- **Count nothing.** We could never tell a shop how many players we sent. A click that is not counted when it happens can't be counted later.
- **Keep the address or the user agent too.** Either helps tell a repeat click or a crawler apart, but either is player data at rest.

## Consequences

- It counts clicks, not visits. A player who walks in without clicking leaves no row.
- Clicks before the redirect shipped cannot be recovered.
- Counts live only in Postgres. Until the nightly database export runs, a lost disk loses them.
- Any column added later needs its own migration and a new decision.
