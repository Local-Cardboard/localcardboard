# Reserve deck checks for players on other connections

**Backend ready. The pilot network is planned.** A browser on the player site will post to `/api/deck` on that same site. Cloudflare will route the API path through [Cloudflare Tunnel](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/) to the backend on loopback. The UI server never sends these posts on the player's behalf. That would give many players one address.

## When to turn it on

Leave `LCB_DECK_CLIENT_SOURCE` empty for development and on any server that accepts direct traffic. The [deck route](../../src/lib/deck/deck-endpoint.ts) then ignores client address headers. The [global limit](0164-each-heavy-kind-of-request-gets-a-pool-of-its-own.md#when-a-group-checks-decks-together) still applies. Four checks can be in progress and 44 can wait.

Set `LCB_DECK_CLIENT_SOURCE=cloudflare-tunnel` only after verifying how traffic reaches the pilot.

- The tunnel is the only way in. The site listens on loopback, the server is trusted, and there is no public route around Cloudflare.
- Cloudflare supplies [one visitor address](https://developers.cloudflare.com/fundamentals/reference/http-headers/#trust-visitor-ip-headers) in `CF-Connecting-IP`. No Worker changes this value, and no rule removes or rewrites it.
- Two browser clients on different networks each get their own allowance. A direct connection to the origin from outside cannot reach the route.

The setting records the operator's choice. The app cannot verify the tunnel itself. An unknown setting or a missing or malformed address in tunnel mode gives `503 unavailable` before any deck or link is read. The log names the setting or header. Clear the setting and restart to go back to the global limit alone.

## What the player sees

Two checks per address can run or wait in one site process. A place in the waiting line counts. A third gets `503 busy` and `Retry-After: 1`. If the line is already full, the site refuses before reading a paste or asking Moxfield. A slow upload or a Moxfield wait takes no place. The site checks again just before a database check begins.

The site keeps a count for each active address in memory. It drops the count when the last check ends, including on error. The app writes no address to logs, the database or the [shop click](0161-clicks-counted-by-our-own-redirect.md). IPv4 and its IPv4-mapped IPv6 spelling share a count.

Players on one network can share an address and a limit. A client with enough addresses can still fill the line. This protects a player on another connection during a burst from one address. It cannot identify a person or cap requests per minute.

## Rehearsal

On Dec 13, 2026, we sent 160 checks a second from one address to the two-CPU server. Each list had 300 entries. In five pairs of 20-second trials, other addresses got answers to 27 of 215 checks with the limit off and all 215 within 145 ms with it on.

We then repeated the trial with the limit on. Players sharing the script's address got 9 of 43 answers. When the script rotated through 50 addresses, a player on a separate address got 5 of 43. Every other request got `busy`. All 480 shop visits across the twelve trials were counted.
