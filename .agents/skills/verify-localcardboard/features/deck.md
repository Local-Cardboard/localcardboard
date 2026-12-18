# Deck check

A player compares nearby shops by copies covered and cost, then opens a shop link for a printing.

## Sub-features

- `deck-paste` reads names and printings across boards.
- `deck-saved` reads Moxfield JSON without contacting Moxfield.
- `deck-link` reads a public or unlisted deck on explicit submission.
- `deck-include` adds optional boards.
- `deck-exact` counts only the named printings.
- `deck-area` limits shops by distance and breaks coverage ties by distance, then slug.
- `deck-lines` shows the stock lines taken and when each arrived.
- `deck-not-found` keeps unmatched cards visible.
- `deck-no-stock-yet` separates a missing stock report from covering none (decision 162).
- `deck-refused` exits 1 for invalid flags.
- `deck-route` checks a JSON post and answers with `Cache-Control: no-store`.
- `deck-route-repeat` shares identical posts on one process (decision 171).
- `deck-route-refused` rejects bad requests (400) and bodies over 200,000 bytes (413).
- `deck-route-left` logs an interrupted upload as 499.
- `deck-route-busy` returns 503 before reading the body when four checks are running or waiting (decision 164).
- `deck-route-client` limits a tunnel client to two checks at once (decision 166).
- `deck-route-link-refused` gives a [reason](../../../../docs/api/README.md#read-a-reply) and lets the player paste instead.

## How to get to it (user POV)

Run `npm run deck -- --paste <file>` (use `-` for stdin) or `npm run deck -- --saved <file>`. For [POST /api/deck](../../../../docs/api/README.md#check-a-pasted-deck-list), keep the list and area in the JSON body. A query string gets 400 and can already be in a proxy log.

**Agents** use synthetic lists, the saved fixture and local stand-ins only. Never contact [Moxfield](../../../../docs/agents/data-sources.md#moxfield), ask for a deck link or handle one. Give no command a link, even a dummy one.

## Driving it with lcb-verify

Preconditions:

- Run [tests](../../../../docs/agents/testing.md) outside `$V`. They reset tables.
- Use `$V launch --web`, then `$V web prod`. The dev site logs addresses. Expect `$V doctor` to exit 0 with cards, Tulsa shops and made-up stock. Deck checks use Postgres directly (zero daemon replies).

### Agent checks

```sh
DATABASE_URL= TEST_DATABASE=pglite npm test -- test/moxfield-read-deck.test.ts \
  test/deck-endpoint.test.ts test/deck-check.test.ts test/deck-read-paste.test.ts test/deck-cover.test.ts
```

The [local stand-in](../../../../test/moxfield-stand-in.ts) lets the tests cover link failures, pauses, conflicting inputs and a missing user-agent. Use real Postgres for concurrent deliveries and [pool isolation](../../../../test/pools.test.ts).

**Compare the same paste and area on the command line and the built site.**

```sh
RUN=$($V doctor | sed -n 's/^run folder //p')
BASE=$($V doctor | awk '/^prod site / {print $3}')
LIST=$'4 Lightning Bolt\n2 Counterspell (DMR) 45\n1 Not A Real Card Name\n???\nSideboard\n1 Pyroblast'
$V run deck-paste -- npm run -s deck -- --paste - --place 36.154,-95.9928 --miles 10 --lines <<<"$LIST"
BODY=$(jq -Rs '{list: ., area: {place: {lat: 36.154, lng: -95.9928}, miles: 10}}' <<<"$LIST")
$V run deck-route -- curl -qsSi -H 'Content-Type: application/json' --data-binary "$BODY" "$BASE/api/deck"
```

Expect 7 of 8 copies found, including the sideboard. Counterspell matches by set and number. The invented name stays unmatched. Line 4 goes in `leftOut`.

Expect 200, `ok: true` and `no-store`. Compare coverage, priced subtotals and unpriced copies within 10 miles. The command groups shops covering none. Check `shopsLeftOut`, `noStockYet` and `mayHaveMore` before reporting a shortage.

For one shop covering Lightning Bolt, check `madeUp: true`. Compare copies taken, shop prices and UTC `lastUpdated` against the command and stock rows.

```sh
$V sql bolt-lines "SELECT p.set_code, p.collector_number, l.finish, l.condition, l.lang,
  l.quantity, l.shop_price, l.updated_at AT TIME ZONE 'UTC'
  FROM stock_line l JOIN card_printing p USING (scryfall_id) JOIN shop s ON s.id=l.shop_id
  WHERE s.slug='<shop>' AND p.name='Lightning Bolt' AND l.in_stock ORDER BY l.shop_price"
```

Use the line's unchanged `goPath` for the [shop visit](../../../../docs/agents/journeys.md#follow-a-shop-link). Expect one 302 and one click for page `deck` and that printing. Never follow the redirect. The [card trip](card-trip.md) compares an exact subtotal with a quoted shop price.

**Check exact printings, the saved fixture and refusals.**

```sh
$V run deck-exact -- npm run -s deck -- --paste - --mode exact <<<"$LIST"
$V run deck-saved -- npm run -s deck -- --saved test/fixtures/moxfield-deck.json --include maybe
$V run deck-route-refused -- curl -qsSi -H 'Content-Type: application/json' --data '{"list":"1 Shock\u0000"}' "$BASE/api/deck"
$V run deck-refused -- npm run -s deck -- --paste - --include nope <<<"$LIST"
```

- Exact mode leaves five matched copies without a printing (Bolt and Pyroblast).
- Expect all 19 fixture copies found with the maybeboard (18 by default).
- A NUL rejects the whole list with 200, `ok: false` and `unreadable-list`.
- The invalid board exits 1 with one `deck:` error.

Check `$RUN/web.log` before restarting. Expect one line per post and no deck text, coordinates or digest.

### For changes to stock, requests or load

- **Changed stock.** During [No stock yet](shops.md), repeat the paste without the area. Expect a missing report. After `$V run restock -- npm run -s dev-stock`, check coverage and new line times against SQL. Refresh any daemon before searching.
- **Repeated posts.** Wait three seconds after the last post or stock change. Post the identical `$BODY` twice within two seconds. Expect two 200s and `"repeat":true` only on the second log line. A browser reset through Cloudflare remains unverified.
- **Interrupted upload.** Run `node -e 'const r=require("node:http").request(process.argv[1],{method:"POST"}); r.on("error",e=>console.log(e.code)); r.write(" ".repeat(50000)); setTimeout(()=>r.destroy(),300)' "$BASE/api/deck"`. Expect a client reset and 499 in `web.log` without a server error.
- **Load.** For independent checks, post `src/tools/bench/deck-65.txt` as `list` concurrently with different JSON whitespace. The [mixed load probe](go.md#driving-it-with-lcb-verify) repeats one deck, so replies can be shared. Check for redirects under one second and no lost clicks. Separate fast 503 `busy` (`Retry-After: 1`, `late: false`) from timeouts (`late: true`). See [decision 166](../../../../docs/adr/0166-limit-concurrent-deck-checks-per-client.md) for tunnel checks and rollback.

### Moxfield link, for Ronny only

Run once by hand in a private shell with tracing off. Allow three real calls at most. Keep other callers idle. Moxfield bans our IP above one call per second. Never automate or retry a submission, even after a lost reply.

**Stop on unexpected failure.** A 403 or 429 pauses all links for 15 minutes. A longer 429 `Retry-After` extends the pause. Upstream `trouble` (502) pauses links for 30 seconds. During a pause expect 503 `paused` with `Retry-After`. Respect the full pause across restarts and copies. Paste the list instead.

Keep the secret, links and deck out of files, history and chat. Never use `$V run` for these submissions. It records commands and output. Never pass links to npm or npx. They save arguments in `~/.npm/_logs`.

1. Enter the issued server secret with `read -rs MOXFIELD_USER_AGENT`. Run `$V web start prod MOXFIELD_USER_AGENT="$MOXFIELD_USER_AGENT"`. Read `BASE` and `RUN` again from doctor. Check `$V sql pace "SELECT blocked_until, last_reason FROM moxfield_pace"` before and after. Expect no active pause.
2. Use `read -rs LINK` for a public deck and `read -rs MISSING` for a missing one. Use links ending in the ID. Send the public link once. Expect 200 and the same shops, coverage and totals as the pasted list without an area. For that comparison, pipe the list from stdin through `jq -Rs '{list: .}'` to the same curl command. Send once with `"$MISSING"` replacing `"$LINK"`. Expect 404 `not-found-or-private` with a plain reason.

   ```sh
   printf '%s' "$LINK" | jq -Rs '{link: .}' | curl -qsSi -H 'Content-Type: application/json' --data-binary @- "$BASE/api/deck"
   ```

3. Check the public deck on the same copy with local `tsx`. Compare shops, coverage and totals.

   ```sh
   (vars=$($V env) && eval "$vars" && MOXFIELD_USER_AGENT="$MOXFIELD_USER_AGENT" ./node_modules/.bin/tsx src/lib/deck/command.ts --link "$LINK")
   ```

Even on failure, check both deck IDs and the secret against the run folder, including `web.log` and evidence. Expect no filenames (grep exits 1). Record only statuses and whether results matched.

```sh
printf '%s\n' "${LINK##*/}" "${MISSING##*/}" "$MOXFIELD_USER_AGENT" | grep -rFl -f - "$RUN"
unset LINK MISSING MOXFIELD_USER_AGENT
$V cleanup
```

## Gotchas

- Paste `(DMR) 45`. The reader treats `(dmr 45)` as part of the name.
- `--parse-only` skips stock checks. With `--paste` or `--saved` it skips the database too. `--link` still opens the database for pacing and can call Moxfield.
