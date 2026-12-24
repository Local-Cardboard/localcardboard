# Stock, card data and external requests

## Shops and images

- Use only the inventory route the shop agreed to. Store access needs a shop-issued read-only key. Never scrape TCGplayer, Shopify or any storefront.
- `apps/api/data/shops.json` holds public shop details only. Change it through a PR and load it with `npm run import:shops`. Keep outreach notes and private contacts in the shop tracker.
- Use shop-supplied hours and recurring Magic events or search drafts the maintainer confirms. Never take them from shop sites, Google Maps or Facebook. One-off dates go stale between file reviews.
- Keep verified shop coordinates through address edits and automatic geocoding. Street estimates missed pilot shops by 22 to 600 metres. Verify a new point if the shop moves.
- After running `import:shops` by hand, read its warnings. The full file loads even when a shop loses hours or weekly events. The [warning](../../apps/api/src/lib/shop-import.ts) “lost its listing” means the shop became hidden. Its stock is unchanged. Reload the last good file to restore lost details. It cannot hide a newly added shop by omission.
- After a shop or stock change, including a restore, [refresh the running daemon](database.md#refresh-search-after-an-import). Check the [shop link and search result](journeys.md#publish-stock) together.
- Display Scryfall images as supplied, with the artist and copyright visible. Never crop, alter, blur or watermark them. Rounding the corners like a printed card is fine.
- Serve set symbols from our own copies. Scryfall advises against linking to its files. Never put its symbol address in a reply. [`import:set-symbols`](../../apps/api/src/imports/set-symbols.ts) downloads the ones we lack.
- Keep shop API keys and the database URL in server environment variables, never in the repository.

## Prices

Load only TCGplayer's market price through MTGJSON. Send TCGplayer no requests. Show credit to both as MTGJSON requires. Keep brand assets unchanged and imply no endorsement.

The latest price puts a shop's offer in context. We keep no history to avoid tracking shops against TCGplayer over time. Players buy at shops, so the Scryfall import drops prices and purchase links.

## Scryfall and MTGJSON

Follow the [source terms and credits](../architecture.md#5-licensing-and-data-terms). Keep card data free. Local stock adds value. Scryfall forbids using its service to sell, offer, advertise or trade goods or services. Ask the maintainer to resolve any doubt about a proposed use before proceeding. Disable a bad tag by stable ID in `apps/api/data/hidden-tags.json` through a PR.

- Take rulings only from Scryfall's bulk rulings file, through [`import:rulings`](../../apps/api/src/imports/rulings.ts). Never ask its API card by card.
- For local comparison use `npm run side-by-side -- --ours`. Plain `side-by-side` and `npm run scryfall:search` can contact Scryfall on a [saved answer](../../apps/api/src/lib/scryfall/saved-answers.ts) miss. `--only` just filters comparisons. `--ask-again` bypasses saved answers.
- For manual Scryfall requests use `npm run scryfall:get` (direct) or `npm run scryfall:search`, never curl. Use the [HTTP client](../../apps/api/src/lib/http-client/index.ts) with an accurate User-Agent and Accept header. Respect `REFUSE_SCRYFALL`. Use fixtures or local stand-ins for tests.
- Card, tag, ruling and set symbol imports contact Scryfall. Price imports contact MTGJSON. This includes `--check`. Shop and stock imports read local files.

Behind each public IP, share one Scryfall request per second across imports, tools and agent sessions. Count downloads too. Only Node callers using the [shared pace](../../apps/api/src/lib/http-client/scryfall-pace.ts) with the same writable `~/.cache/localcardboard/scryfall-pace` directory and monotonic clock share turns and pauses. Coordinate separate users, containers and hosts yourself. MTGJSON requests share neither Scryfall turns nor its pause files.

On HTTP 429 pause together for at least 30 seconds. Honor longer `Retry-After` values. Let the client handle any retry. A second 429 stops that client, even on another request. If Scryfall asks for more than 60 seconds, the client stops. The shared pause covers only the first minute. Never retry sooner or more often than the client permits.

## Moxfield

**Agents must never contact Moxfield or handle a deck link.** Give no command a link, even a dummy one. Use the saved deck and local stand-ins in the [deck recipe](../../.agents/skills/verify-localcardboard/features/deck.md). Only the maintainer may run the real link step by hand.

The [approval record](../../apps/api/data/source-terms.json) covers reading one deck on explicit player submission. Only a player can submit or retry a link. Never automate either action. Keep Moxfield data free for every player. Never ask Moxfield for API help. Keep the issued user-agent secret on the server. All players share one request per second. Exceeding it risks an IP ban and loss of access.

Only processes using the same [Postgres pacing row](../../apps/api/src/lib/moxfield/pace.ts) share reservations and pauses across restarts. A reservation protects the next call if the sender dies. Nothing is sent on a reservation that Postgres confirms late. Players get their answer before the pause after it is stored, and the site retries until it is. If the log says `Moxfield pacing can't be saved yet`, don't restart the site until it says `Moxfield pacing is up to date again`. A process that dies first takes the pause along. Keep other callers idle during a real link check.

The [gate](../../apps/api/src/lib/moxfield/gate.ts) shares a queued or in-flight read by deck ID within one process. It drops the raw Moxfield response when the call ends. Two players checking the same deck in different areas can share that read but get separate stock checks.

Byte-for-byte identical request bodies can also [share a Local Cardboard check](../../apps/api/src/lib/deck/same-submission.ts) across players in one process. To avoid duplicate work, the process can keep a salted request digest and a derived reply containing deck entries and shop results in memory. Reuse ends two seconds after completion. Repeats never extend it. The process keeps at most 64 completed replies with at most 16 MiB of reply bodies in total. It never keeps a 503 for reuse. Keep links, submissions, digests and replies off disk and out of logs.

With a [submission ID](../api/README.md#identify-a-deck-submission), a link gets at most one external read in 24 hours, across processes and restarts. The [claim](../../apps/api/src/lib/deck/submission-claims.ts) is saved before the gate and given back only when the gate confirms nothing was sent. The one automatic recovery after a lost reply is for pasted lists only. The API refuses it for a link.

**Duplicate submissions (LCB-407).** Keep this two-second protection against duplicate submissions. The maintainer confirmed that the access request disclosed caching. Moxfield granted access without adding caching restrictions. Cross-player reuse was not discussed separately or explicitly approved.

## The alert receiver

Stock alerts go from the server to one address the maintainer sets, planned as Grafana Cloud. Send only the [fields listed there](server.md#stock-alerts). Never send player data, stock lines, prices or shop contacts. The address is a secret. Agents rehearse against the [stand-in](server.md#rehearse-the-push) and never send to the real one.

## Terms re-reads

- Re-read each source's terms each quarter and update the [source record](../../apps/api/data/source-terms.json) through a PR.
- Never contact TCGplayer or Moxfield. For their public terms, use only text the maintainer pastes for this review. Read the other sources' public pages.
- Include Scryfall's [Tags](https://scryfall.com/docs/api/tags) and [Bulk Data](https://scryfall.com/docs/api/bulk-data) pages. The Oct 29, 2026 investigation found no separate tag licence. A contributor's grant to Scryfall doesn't establish permission for our reuse. Recheck our assumptions before changes to sales, paid access or redistribution.
- The maintainer received the MTGJSON and Moxfield approvals by email. Read them only with the recipient's authorization and only through the recipient's own mail connector.
- Never copy anything from the Moxfield thread beyond its four terms. It also holds the user-agent, which is a server secret.
- Name each approver by role, never by name. Keep their contact out of the repository.
- If review takes more than 7 days, repeat the public terms check before maintainer approval. Ask the maintainer for fresh TCGplayer and Moxfield text.
- If the public text is missing or you cannot check a required approval, leave that source's review pending. Keep `lastRead` null for the maintainer to set during review. Record "Nothing" only after a complete review finds no changes.

## Historical Scryfall notes

These retired notes provide background only. Follow the [player API guide](../api/README.md#show-a-picture) when showing images.

- [Card images](../../apps/api/src/lib/scryfall/shapes.ts) (§2.4 and §6) — `git show c95d6015:docs/research/scryfall-card-data.md`
- [Tag hierarchy and matching](../../apps/api/src/db/search/tags.ts) (§4 and §8) — `git show c95d6015:docs/research/scryfall-tags.md`

Section 5 of the card data note quotes Scryfall's [Oct 14, 2026 WebP announcement](https://scryfall.com/blog/new-webp-images-jpeg-deprecations-237). The [search notebook](search-words.md#historical-scryfall-research) cites it in §8 as `[b-webp]`. Scryfall planned to retire four JPEG sizes and end PNG hotlinking after January 1, 2027. It gave no exact cutoff.
