# Card search

A player types a search in Scryfall's search syntax. Each card gets one line with its name, the printing that represents it, its release date and the shops that have it in stock, with their lowest shop price. By default the results leave out cards with no matching copies reported. The command and `/api/search` agree on the cards. They handle a page past the last differently.

## Sub-features

- `search-name` finds cards by a word of the name, ignoring case, accents, punctuation and spaces, and by an exact name with `!`.
- `search-words` narrows by search words (`t:`, `c:`, `mv`, `o:`, `is:` and the rest) joined by spaces, `or`, brackets and a minus sign.
- `search-paging` reports the total and the page, and `--page` moves through the pages, refusing a page past the last.
- `search-did-you-mean` suggests a name when a misspelled one finds nothing.
- `search-ignored` runs the rest of a search when one term can't be answered, and names the term and the reason.
- `search-nothing` names a kept term that can match nothing.
- `search-refused` refuses a search it can't run, with the reason, and exits 1.
- `search-each` runs several searches, one line each, with the time each took.
- `search-stock` lists the shops that have each card, and `include:unstocked` adds the cards with no matching copies reported.
- `search-coverage` counts listed shops in the area and those with an accepted stock arrival.
- `search-area` keeps only shops inside a search area, shows their distance, and lists them nearest first.
- `search-shop` narrows to one shop with `shop:`, and says when that shop is outside the search area.
- `search-endpoint` serves the same answer as JSON at `/api/search`, at most 175 cards a page, and never lets it be kept.

## How to get to it (user POV)

- Run `npm run search -- '<search>'` in the checkout.
- Add `--page <n>` or `--page all` for other pages, and `--ids` for Scryfall IDs.
- Run `npm run search -- --each '<search>' '<search>'` for one line per search.
- Run `npm run search -- --place <latitude>,<longitude> --miles <n> '<search>'` for a search area.
- Open `/api/search?q=<search>` on the site. Add `page`, `place` and `miles` as query parameters. Only the site accepts `pageSize`.

## Driving it with lcb-verify

Preconditions:

- `$V doctor` exits 0, with printings above 100,000 and stock lines above 0.
- Every step works the same with or without the daemon. Cite each evidence file's `search daemon:` line for the path that answered.
- The endpoint steps need the production site from `$V web prod`. Read `<port>` from doctor's `prod site` line and `<run folder>` from its `run folder` line.

- **Name word.** Run `$V search bolt`, then `$V search BOLT`. Both first lines give the same total and page count, such as `31 cards, page 1 of 1`. Run `$V search 'limdulsvault include:unstocked'`. Expect `1 card, page 1 of 1` and a `Lim-Dûl's Vault` line.
- **Exact name.** Run `$V search '!"Lightning Bolt" (s:lea or s:m11) include:unstocked'`. Expect `1 card, page 1 of 1` and one Lightning Bolt line. Exact names also match card faces, so the set restriction keeps this example to one card.
- **Search words.** Run `$V search 't:goblin c:r mv<=2'`. Expect exit 0 and a card count. Run `$V search 't:goblin c:r mv<=2 -t:goblin'`. Expect `0 cards, page 1 of 1`.
- **Or and brackets.** Run `$V search --each 't:elf' 't:goblin' '(t:elf or t:goblin)'`. Expect three lines. The third count is at most the sum of the first two and at least the larger one.
- **Printing IDs.** Run `$V search --page all --ids 'name:/^Lightning Bolt$/'`. Expect `1 card, every page` and the representative printing's Scryfall ID, set, number and name. Open the [printing](cards.md).
- **Second page.** Run `$V search t:creature` and read P from `page 1 of P`. Run `$V search --page 2 t:creature`. The first line reads `page 2 of P` with the same total, and no card line repeats one from page 1.
- **Past the last page.** Run `$V search --page <P+1> t:creature`. Expect exit 1, no card lines, and `search: page <P+1> isn't a page; the last is page <P>`. Run `$V search --page 0 t:creature`. Expect exit 1 and `search: page 0 of 175 cards isn't a page`.
- **Did you mean.** Run `$V search 'lightnig bolt'`. Expect `0 cards, page 1 of 1`, then `Did you mean Lightning Bolt? Search: lightning bolt`.
- **Ignored term.** Run `$V search 'cube:vintage bolt'`. Expect exit 0, the same cards as `bolt`, then `Ignored:` and `  cube:vintage: Scryfall doesn't publish its cube lists`.
- **Matches nothing.** Run `$V search 'shop:nosuchshop bolt'`. Expect `0 cards`, then `Matches nothing:` and `  shop:nosuchshop: no shop matches "nosuchshop"`.
- **Refused.** Run `$V search '(order:cmc bolt)'`. Expect exit 1 and `Refused: order: may not be used inside brackets.` Run `$V search '(t:elf'`. Expect exit 1 and `Refused: This search has a ( that no ) closes.` Run `$V search 't:elf)'`. Expect exit 1, `Refused: This search has a ) that closes no bracket.`, and `  ): has no opening bracket` under `Ignored:`.
- **In stock only.** Run `$V search bolt` and read M from the line `M more with no matching copies reported; add include:unstocked to see them`. Run `$V search 'bolt include:unstocked'`. Its total is the first total plus M, and M of its lines end with `no matching copies reported`.
- **Stored stock agrees.** Include extras because the SQL counts their stock too. Run `$V search 'name:/^Lightning Bolt$/ include:extras'` and note its shops and shop prices. Run `$V sql bolt-stock "SELECT s.slug, min(l.shop_price) FROM stock_line l JOIN shop s ON s.id = l.shop_id JOIN card_printing p ON p.scryfall_id = l.scryfall_id WHERE p.name = 'Lightning Bolt' AND NOT p.content_warning AND p.missing_since IS NULL AND l.in_stock AND s.listed GROUP BY s.slug ORDER BY s.slug"`. The slugs and lowest shop prices match the search line.
- **Search area.** Run `$V search --place 36.154,-95.9928 --miles 10 'name:/^Lightning Bolt$/'`. Each shop ends with a distance such as `3.8 mi`, at most `10.0 mi`, and the distances never decrease along the line.
- **Area needs both flags.** Run `$V search --place 36.154,-95.9928 bolt`, then `$V search --miles 10 bolt`. Each exits 1, with `search: --place needs --miles` and `search: --miles needs --place`.
- **Area out of range.** Run `$V search --place 999,999 --miles 10 bolt`. Expect exit 1 and an error that starts `search: --place takes a latitude from -90 to 90 and a longitude from -180 to 180`. Run `$V search --place 36.154,-95.9928 --miles 0 bolt`. Expect exit 1 and `search: --miles takes a distance above 0, not 0`.
- **One shop.** Run `$V search 'shop:dragonslayer-games-tulsa !"Sol Ring"'`. Expect at least one card line, and every line lists only `dragonslayer-games-tulsa`.
- **Shop outside the area.** Run `$V search --place 36.154,-95.9928 --miles 1 'shop:"board wipe" bolt'`. Expect `0 cards` and `  shop:"board wipe": Board Wipe is 12.5 miles away, outside the 1-mile search area` under `Matches nothing:`.
- **Endpoint.** Run `$V run endpoint-search -- curl -s -i 'http://127.0.0.1:<port>/api/search?q=lightning%20bolt&place=36.154,-95.9928&miles=30'`. Expect `HTTP/1.1 200 OK`, `cache-control: no-store`, `content-type: application/json`, and a body that starts `{"ok":true,"cards":[`. Each shop's `goPath` ends `&from=search&printing=<the pictured printing>`. Its `"total"` is the total that `$V search --place 36.154,-95.9928 --miles 30 'lightning bolt'` prints.
- **Coverage.** Compare the command's `Coverage:` line and the endpoint's `coverage` with [the card and shop counts](cards.md#read-stock-coverage) for the same area. Repeat with no area. Try `shop:dragonslayer-games-tulsa`, `include:unstocked`, a search with no matches and a page past the last. The counts and status stay the same. Check that a refusal has no `coverage`.
- **Missing and empty reports.** Follow [the empty delivery recipe](cards.md#compare-a-missing-report-with-an-empty-one) last. At each card request also run `$V run coverage -- curl -qfsS "$BASE/api/search?q=lightning+bolt&$NEAR"` with the same area as the card. Use `$AREA` for the wider search. Expect `partial` there, `unknown` near the shop before the import and `all-reported` after it. With `place=0,0&miles=1` expect `no-shops`. Check both readers before cleanup.
- **Endpoint page cap.** Run the same address with `&pageSize=5000` added. Expect `HTTP/1.1 400 Bad Request`, `cache-control: no-store`, and `{"ok":false,"refusal":"bad-request","message":"pageSize takes a whole number from 1 to 175, not 5000"}`.
- **Old page link.** Run `$V run past -- curl -qsSi 'http://127.0.0.1:<port>/api/search?q=lightning+order:name+direction:desc+include:unstocked&place=36.154,-95.9928&miles=10&pageSize=2&page=9999'`. Expect 200, `no-store`, `ok: true`, `page: 9999` and `cards: []`. Check that `lastPage` equals `total / 2` rounded up. Change only `page` to that number. Check for one or two cards and the same `total`. With `q=lightnig+bolt`, expect `total: 0`, `lastPage: 1` and a suggestion for Lightning Bolt.
- **Refusal.** Run `$V run refused -- curl -qsSi 'http://127.0.0.1:<port>/api/search?q=%28'`. Expect 200, `ok: false`, `unpaired-bracket` and a `message`. Repeat with `?q=bolt&miles=10`. Expect 400, `bad-request` and a `message` with `miles needs place`. The [status rule](../../../../docs/api/README.md#read-a-reply) explains the split. Check `no-store` on both. For a 503, see [pending work](search-daemon.md#check-a-pending-publication).
- **Endpoint log.** Run `$V run endpoint-log -- grep -c '"route":"/api/search"' <run folder>/web.log`. Expect one line per request. Run `$V run endpoint-log-text -- grep -c lightning <run folder>/web.log`. Expect `0` and exit 1 from grep. The log holds no typed text and no place.

### Time broad searches

Use a published daemon and a production build (`$V web prod`). Each search needs 175 matches within 30 miles of Tulsa. Read the port from `$V doctor` after each start.

1. Run `$V web start prod LCB_SEARCH_FALLBACK=off`, then `$V run broad-daemon -- node deploy/check/broad-search.mjs http://127.0.0.1:<port> daemon`.
2. Run `$V web start prod LCB_SEARCH_SOCKET=`, then `$V run broad-postgres -- node deploy/check/broad-search.mjs http://127.0.0.1:<port> postgres`.
3. Even if a check failed, restore the daemon with `$V web start prod`. Check that `$V doctor` says `searching on daemon`. Compare the hashes for each search across the two evidence files.

The [targets](../../../../docs/adr/0167-broad-search-speed.md) apply to the [rehearsal box](../../../../docs/agents/server.md#time-broad-searches).

## Gotchas

- A missing card may have no reported copies. Add `include:unstocked` before you call it a search bug.
- The search command has no `--help`. An unknown flag exits 1 with one `search:` line.
- `--place 36.154,-95.9928` is downtown Tulsa. With `--miles 3` it can hold no shop that stocks a given card, so `0 cards` with a `more with no matching copies reported` line is correct there.
- `npm run dev-stock` makes up the stock until shops send real stock (M4). It proves how stock is read and shown, not how a shop's file matches printings.
- Searches and their warnings share a five-second limit. Run a timed-out search again on its own before you report it.
- A change to what every search runs also needs `$V search --every-word`. It exits 1 on a refusal, a slow search, or a missed land-list or exact name. It includes unstocked cards. A zero result counts in the summary and does not fail the check by itself.
- A count can differ from Scryfall's because the run's database holds an older day's cards. Compare on data loaded the same day before you call a difference a search bug.
- `/api/search` answers a syntax refusal, an empty search, or a search that ran out of time with `200` and `"ok":false`. Read `refusal`, not the status. When the search line is full, `/api/search` returns `503` with `Retry-After: 1` and `refusal: "busy"`. Only a bad `page`, `pageSize`, `place` or `miles` gets `400`.
