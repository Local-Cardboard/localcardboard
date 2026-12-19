# Stock, card data and external requests

## Shops and images

- Obtain stock only through routes the shop agreed to. Never scrape TCGplayer, Shopify or any storefront.
- `data/shops.json` holds public shop details only. Change it through a PR and load it with `npm run import:shops`. Keep outreach notes and private contacts in the shop tracker.
- List weekly hours and recurring Magic events supplied by the shop or confirmed by Ronny. One-off dates go stale between file reviews.
- Keep verified shop coordinates through address edits and automatic geocoding. Street estimates missed pilot shops by 22 to 600 metres. Verify a new point if the shop moves.
- After running `import:shops` by hand, read its warnings. It loads the whole file even when a shop loses its hours, weekly events or listing. To undo an unintended loss, load the last good file.
- After a shop or stock change, including a restore, [refresh the running daemon](database.md#refresh-search-after-an-import). Check the [shop link and search result](journeys.md#publish-stock) together.
- Display Scryfall images as supplied, with the artist and copyright visible. Never crop, alter, blur or watermark them.
- Keep shop API keys and the database URL in server environment variables, never in the repository.

## Prices

Load only TCGplayer's market price from MTGJSON, the two sources we credit. The latest price puts a shop's offer in context. We keep no history to avoid tracking shops against TCGplayer over time. Players buy at shops, so the Scryfall import drops prices and purchase links.

## Scryfall and MTGJSON

Scryfall sees the combined traffic from one public IP. To avoid a lockout, imports, tools and agent sessions behind that address must share one request per second and pause together on a 429.

The client shares turns and pauses only among processes using the same writable `~/.cache/localcardboard/scryfall-pace` directory and monotonic clock. Separate users or containers with private directories do not coordinate, even on one machine.

- For a manual Scryfall request, use `npm run scryfall:get` or `npm run scryfall:search`, never curl.
- Scryfall locks a client out for 30 seconds after an HTTP 429 and forbids retrying through the lockout. Never retry a 429 sooner or more often than the client does.
- Switch off a bad Scryfall tag in `data/hidden-tags.json` through a PR.

## Moxfield

All players share Moxfield's limit of one call a second. Exceeding it risks an IP ban and loss of our issued user-agent. Keep it secret on the server. A caller can die after sending a request but before recording the result. Postgres keeps outstanding reservations and provider pauses so overlapping processes and restarted servers respect the same wait.

Agents send Moxfield no requests and give no command a deck link. Check link reading with the saved deck and the stand-in tests the [deck recipe](../../.agents/skills/verify-localcardboard/features/deck.md) names. Only Ronny checks a real link, by that recipe's Moxfield link step.

## Terms re-reads

- Re-read each source's terms each quarter and record it in `data/source-terms.json` through a PR.
- Include Scryfall's [Tags](https://scryfall.com/docs/api/tags) and [Bulk Data](https://scryfall.com/docs/api/bulk-data) pages. The Oct 29, 2026 investigation found no separate tag licence. A contributor's grant to Scryfall doesn't establish permission for our reuse. Recheck our assumptions before changes to sales, paid access or redistribution.
- Read the public pages. If nothing changed, record "Nothing".
- The MTGJSON and Moxfield approvals are emails to Ronny. An agent reads them only through Ronny's own mail connector. Without it, it leaves that `lastRead` as null for Ronny to set in review.
- Never copy anything from the Moxfield thread beyond its four terms. It also holds the user-agent, which is a server secret.
- Name each approver by role, never by name. Keep their contact out of the repository.
- Moxfield's terms page answers agents with HTTP 403, and agents send Moxfield no requests. Ask Ronny to paste the page's text into the thread.
- If review takes more than 7 days, re-read the public pages before Ronny approves.
