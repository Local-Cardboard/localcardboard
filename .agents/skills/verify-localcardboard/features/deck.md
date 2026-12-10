# Deck check

A player brings a deck list, pasted as text, read from a saved Moxfield deck or read from its Moxfield link, and checks it. Local Cardboard lists the entries it counted and how it found each card, then ranks the counted shops by how many of the deck's copies each has in stock, with the total shop price. Under each shop it can list the stock lines it took for each entry, each with its last updated time. A search area limits the counted shops and adds their distance. The site answers the same check as JSON at `POST /api/deck`.

## Sub-features

- `deck-paste` reads a pasted deck list, by name or by set code and collector number, with a sideboard.
- `deck-saved` reads a saved Moxfield deck file and leaves the maybeboard out unless asked.
- `deck-link` reads a public or unlisted deck from its Moxfield link, with `--link` or as `link` in the body of `/api/deck`, and checks it as its deck list.
- `deck-include` counts optional boards with `--include`.
- `deck-exact` counts only the exact printings a list names, with `--mode exact`.
- `deck-area` limits the counted shops to a search area and shows their distance.
- `deck-lines` lists, under each shop, the stock lines it took for each entry and each line's last updated time, with `--lines`.
- `deck-not-found` lists an entry it can't find, and still checks the rest.
- `deck-no-stock-yet` says of a counted shop with no stock arrival on record that we do not have its stock yet, and counts it in no "cover none" line (decision 162).
- `deck-refused` refuses a wrong flag, with one `deck:` line and exit 1.
- `deck-route` answers a pasted deck list posted as JSON to `/api/deck`, with the search area in the body, never kept.
- `deck-route-refused` refuses a body over 200,000 bytes with 413, and a wrong body or any query string with 400.
- `deck-route-left` logs a post whose player left before sending the whole body as 499, not 500, and prints no error.
- `deck-route-busy` answers `busy` with 503 at once while 40 deck checks run or wait, with `Retry-After: 1` and `no-store`.
- `deck-route-link-refused` answers a body with both `list` and `link`, or neither, or a link that is not a Moxfield deck's, with 400. A private or missing deck gets 404. Moxfield busy, paused or no `MOXFIELD_USER_AGENT` gets 503, with `Retry-After` when the pause has an end. Any other Moxfield trouble gets 502. Each holds the plain reason and `no-store`.

## How to get to it (user POV)

- Run `npm run deck -- --paste <file>`, or `--paste -` to read the list from stdin.
- Run `npm run deck -- --saved <Moxfield deck JSON file>`.
- Run `npm run deck -- --link <Moxfield deck link>`. It needs `MOXFIELD_USER_AGENT` and calls Moxfield.
- Add `--include maybe,tokens,planes,schemes`, `--mode exact`, `--place <latitude>,<longitude> --miles <n>`, or `--lines`.
- Post `{"list": "<pasted deck list>"}` to `/api/deck` on the production site, with the optional `"mode": "exact"`, `"include": ["maybe"]` and `"area": {"place": {"lat": 36.154, "lng": -95.9928}, "miles": 10}`. Post `{"link": "<Moxfield deck link>"}` in place of `list` to check a deck from its link.

## Driving it with lcb-verify

Preconditions:

- `$V doctor` exits 0, with stock lines above 0 and 16 shops.
- The deck check reads Postgres only. Its evidence files show `sent 0 replies` on a run with the daemon.

- **Pasted list.** Run `$V run deck-paste -- sh -c 'printf "4 Lightning Bolt\n1 Sol Ring\n2 Counterspell (DMR) 45\n1 Not A Real Card Name\n\nSideboard\n1 Pyroblast\n" | npm run -s deck -- --paste -'`. Expect exit 0, `Counted: 9 copies in 5 entries`, `  4 Lightning Bolt: by name`, `  2 Counterspell (DMR 45): by set and number, as dmr 45 <Scryfall ID>`, `  1 Not A Real Card Name: not found`, `sideboard: 1 copy in 1 entry`, a `Found: <n> of 9 copies` line, and `Shops, most copies covered first:` with one line per shop, such as `  trade-routes-tulsa: <n> of 9 copies, $<total>`.
- **Short copies.** In the same output, a shop that lacks a card has a `    short:` line under it, such as `    short: 1 Pyroblast`.
- **Saved Moxfield deck.** Run `$V run deck-saved -- npm run -s deck -- --saved test/fixtures/moxfield-deck.json`. Expect `Fixture Test Deck (commander, unlisted)`, `Counted: 18 copies in 17 entries`, `Not counted: maybe, 1 copy; add --include maybe`, and `Found: 18 of 18 copies`.
- **Optional board.** Run `$V run deck-maybe -- npm run -s deck -- --saved test/fixtures/moxfield-deck.json --include maybe`. Expect `Counted: 19 copies in 18 entries`, `maybe: 1 copy in 1 entry` and `Found: 19 of 19 copies`.
- **Exact printings.** Run `$V run deck-exact -- sh -c 'printf "2 Counterspell (DMR) 45\n4 Lightning Bolt\n" | npm run -s deck -- --paste - --mode exact'`. Expect `Exact printings only: 4 copies name no printing we hold.`, because the Lightning Bolt entry names no printing.
- **Search area.** Run `$V run deck-area -- sh -c 'printf "4 Lightning Bolt\n1 Sol Ring\n" | npm run -s deck -- --paste - --place 36.154,-95.9928 --miles 10'`. Expect each shop line to end with a distance such as `3.8 mi`, at most `10.0 mi`, nearest first among shops that cover the same number of copies.
- **Stock lines taken.** Run `$V run deck-lines -- sh -c 'printf "4 Lightning Bolt\n" | npm run -s deck -- --paste - --lines'`. Expect under each shop line a `    4 Lightning Bolt` line, then one line per stock line taken, cheapest first, such as `      2 of m11 149, nonfoil, near_mint, en, $1.25 each, last updated 2026-12-10T08:00:00.000Z`, or `no shop price` in place of the price. The copies under a shop add up to the copies it covers. Check one shop's lines against `$V sql bolt-lines "SELECT p.set_code, p.collector_number, l.finish, l.condition, l.lang, l.quantity, l.shop_price, l.updated_at AT TIME ZONE 'UTC' AS last_updated FROM stock_line l JOIN card_printing p USING (scryfall_id) JOIN shop s ON s.id = l.shop_id WHERE s.slug = '<shop>' AND p.name = 'Lightning Bolt' AND l.in_stock ORDER BY l.shop_price NULLS LAST"`. Each line's time is the UTC `last_updated` there. Run `$V run restock -- npm run -s dev-stock` and list again. Every time moves to the new stock's. No snapshot is needed: the deck check reads Postgres.
- **No stock yet.** Take trade-routes-tulsa's stock away as the shops feature's No stock yet step does, then run `$V run deck-no-stock-yet -- sh -c 'printf "1 Abhorrent Oculus\n" | npm run -s deck -- --paste -'`. Expect `  trade-routes-tulsa: we do not have its stock yet` after the shops that cover the copy, then `  <n> more counted shops cover none`. Put the stock back with `$V run restock -- npm run -s dev-stock` and run the deck again. Expect no line for trade-routes-tulsa and `<n + 1> more counted shops cover none`. On Dec 10, 2026 that was 12, then 13.
- **Deck route.** Needs `$V launch --web`, then `$V web prod`. Save the pasted list as `<run folder>/deck.txt` and build the body: `jq -Rs '{list: ., area: {place: {lat: 36.154, lng: -95.9928}, miles: 10}}' <run folder>/deck.txt > <run folder>/deck-body.json`. Run `$V run deck-route -- curl -s -i --data-binary @<run folder>/deck-body.json -H 'content-type: application/json' 'http://127.0.0.1:<port>/api/deck'`. Expect `HTTP/1.1 200 OK`, `cache-control: no-store`, and a body with `entries` (each `entry` and its `card`), `notCounted`, `leftOut`, `exactShortfall`, `shops` and `shopsLeftOut`. Each shop has its `shop` with `noStockYet`, `covered`, `pricedSubtotalCents` as text, and `needs`, each pointing at its entry by place in `entries`, with the `lines` taken. Each line has its `lastUpdated` time, such as `"2026-12-10T08:00:00.000Z"`, the same time `--lines` prints. Compare with `$V run deck-route-command -- npm run -s deck -- --paste <run folder>/deck.txt --place 36.154,-95.9928 --miles 10`: the same shops, copies covered and totals.
- **Deck route refusals.** Build a 3.9 MB body: `head -c 3900000 /dev/zero | tr '\0' 'a' | jq -Rs '{list: .}' > <run folder>/big.json`, and post it the same way. Expect `HTTP/1.1 413 Payload Too Large` and `cache-control: no-store`. Post the deck body to `/api/deck?miles=10`. Expect `HTTP/1.1 400 Bad Request`.
- **Player leaves mid-upload.** Send part of a body, then drop the connection: `node -e 'const r=require("http").request({port:<port>,path:"/api/deck",method:"POST",headers:{"content-type":"application/json","transfer-encoding":"chunked"}});r.on("error",e=>console.log(e.code));r.write("{\"list\":\""+"a".repeat(50000));setTimeout(()=>r.destroy(),300)'`. Expect `ECONNRESET`. `tail -2 <run folder>/web.log` shows the post's line with `"status":499`, and no `Error: aborted` after it.
- **Nothing of the deck in the log.** `grep -c '"route":"/api/deck"' <run folder>/web.log` counts one line per post. `grep -c '<a card name from the list>' <run folder>/web.log` and `grep -c 36.154 <run folder>/web.log` print 0.
- **Deck route flood.** Build the body from the 65-entry list: `jq -Rs '{list: ., area: {place: {lat: 36.154, lng: -95.9928}, miles: 10}}' src/tools/bench/deck-65.txt > <run folder>/deck-65-body.json`. Save this loop as `<run folder>/flood.sh`. It posts for 20 s, and after a 503 it sleeps 1 s, as a client that reads Retry-After does:

  ```sh
  end=$(( $(date +%s) + 20 )); while [ "$(date +%s)" -lt "$end" ]; do line=$(curl -s -o /dev/null -w '%{http_code} %{time_total}' --data-binary @<run folder>/deck-65-body.json -H 'content-type: application/json' http://127.0.0.1:<port>/api/deck); echo "$line"; case "$line" in 503*) sleep 1 ;; esac; done
  ```

  Run 50 at once: `$V run deck-flood -- sh -c 'seq 50 | xargs -P 50 -n 1 sh <run folder>/flood.sh'`. Beside it, send one post a second for 20 s with the same `curl` line. Expect every line to start with `200` or `503` and none to take 5 s or more. Expect each single post to get `200` within 1 s or `503` within 50 ms. In `web.log` a busy answer has `"status":503`, `"late":false` and an `"ms"` of 0 or 1. A check past its time limit has `"late":true`. During the flood, post the body with `curl -s -i` until one gets `HTTP/1.1 503 Service Unavailable`. Expect `cache-control: no-store`, `retry-after: 1` and `"refusal":"busy"`.
- **Link with no user-agent.** Needs `$V launch --web`, then `$V web prod`, with `MOXFIELD_USER_AGENT` unset. Run `$V run deck-link-unset -- curl -s -i --data-binary '{"link":"https://moxfield.com/decks/abc123abc123"}' -H 'content-type: application/json' 'http://127.0.0.1:<port>/api/deck'`. Expect `HTTP/1.1 503 Service Unavailable`, `cache-control: no-store` and `"refusal":"unconfigured"`. Nothing is sent to Moxfield: on a fresh run `$V sql pace "SELECT count(*) FROM moxfield_pace"` prints 0. `grep -c '"route":"/api/deck"' <run folder>/web.log` counts the post, and `grep -ci moxfield <run folder>/web.log` and `grep -c abc123 <run folder>/web.log` print 0. A deck ID is 10 to 40 letters, digits, `-` or `_`, so `moxfield.com/decks/abc123` gets 400 with `"refusal":"bad-request"` before the user-agent is read.
- **Moxfield link.** Sends three real calls to Moxfield, so it runs once and only with Ronny's go. A 429 or 403 pauses every link for 15 minutes. Export `MOXFIELD_USER_AGENT` and a public deck's link as `LINK` in the shell first, so no file holds either. Run `$V launch --web`, `$V web prod`, then `$V web start prod MOXFIELD_USER_AGENT="$MOXFIELD_USER_AGENT"`, which keeps the value out of its output. Send links from the shell, never through `$V run`: its evidence file keeps each command and its output. Run `jq -n --arg link "$LINK" '{link: $link}' | curl -s -w '\n%{http_code}\n' --data-binary @- -H 'content-type: application/json' 'http://127.0.0.1:<port>/api/deck'`. Expect `200` with shops, and the same shops, copies covered and totals as that deck's list posted as `list`. Send the link of a deck that does not exist the same way. Expect `404` with `"refusal":"not-found-or-private"` and a plain reason. Run `eval "$($V env)"`, then `./node_modules/.bin/tsx src/lib/deck/command.ts --link "$LINK"` in the same shell, not `npm` or `npx`: they keep each command's arguments in `~/.npm/_logs`. Expect the same shops. `$V sql pace "SELECT blocked_until, last_reason FROM moxfield_pace"` shows no pause. From the shell, `grep -rl "${LINK##*/}" <run folder>` lists no file: neither `web.log` nor the evidence holds the deck ID. Write down only the statuses and whether the shops match.
- **Wrong flags.** Run `$V run deck-include-wrong -- npm run -s deck -- --saved test/fixtures/moxfield-deck.json --include nope`. Expect exit 1 and `deck: --include takes maybe, tokens, planes, schemes, not "nope"`. Run `$V run deck-no-deck -- npm run -s deck`. Expect exit 1 and `deck: --saved, --paste or --link names the deck to read`.

## Gotchas

- A pasted printing is written `(DMR) 45`, with the collector number after the bracket. `(dmr 45)` reads as part of the name and gives `not found`.
- `--saved` reads a file that holds a Moxfield deck's JSON. It never calls Moxfield. `--link` and `link` call Moxfield with the issued user-agent, at most one call a second for the whole site ([data sources](../../../../docs/agents/data-sources.md)). A link waits for Moxfield before it takes one of the 40 deck check places.
- No link, deck ID or deck is logged or kept. The request log holds only the route, the status, the time taken and whether it was late.
- `--parse-only` prints the counted entries without checking stock or opening the database.
- Shops that cover the same number of copies are listed nearest first, then by slug. Without a search area, that is by slug.
- Check `/api/deck` on the production site only. The dev site's own request log prints each address.
- Time the deck route flood on a quiet machine. The site serves every request on one Node thread, which the flood keeps busy, so a busy answer waits behind the checks the site is finishing.
- `/api/deck` takes only POST, and only its body. Clients send the place in the body, and the app's request log leaves it out. A place in the address gets 400, but by then a proxy log or browser history may already hold it.
- `npm run dev-stock` makes up the stock. Shop prices and copies change when the run's database is rebuilt from a newer development database.
