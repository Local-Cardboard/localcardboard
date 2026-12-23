# Deck check

A player compares nearby shops by copies covered and cost, then opens a shop link for a printing.

## Sub-features

- `deck-paste` reads names and printings across boards.
- `deck-saved` reads Moxfield JSON without contacting Moxfield.
- `deck-link` reads a public or unlisted deck on explicit submission.
- `deck-include` adds optional boards.
- `deck-exact` counts only the named printings.
- `deck-basics` leaves out Plains, Island, Swamp, Mountain and Forest and lists them apart.
- `deck-area` limits shops by distance and breaks coverage ties by distance, then slug.
- `deck-lines` shows which listings supplied copies and when each arrived.
- `deck-not-found` keeps unmatched cards visible.
- `deck-no-stock-yet` separates a missing stock report from covering none.
- `deck-refused` exits 1 for invalid flags.
- `deck-route` checks a JSON post and answers with `Cache-Control: no-store`.
- `deck-route-repeat` can share identical posts in one process.
- `deck-too-many` refuses a list over 1,000 entries.
- `deck-route-refused` rejects bad requests (400) and bodies over 200,000 bytes (413).
- `deck-route-left` logs an interrupted upload as 499.
- `deck-route-busy` admits four checks and lets up to 44 wait briefly while places keep opening; a full or stopped line returns 503 before reading the body.
- `deck-route-client` limits a tunnel client address to two checks at once.
- `deck-route-link-refused` gives a [reason](../../../../docs/api/README.md#read-a-reply) and lets the player paste instead.

## How to get to it (user POV)

Run `npm run deck -- --paste <file>` (use `-` for stdin) or `npm run deck -- --saved <file>`. For [POST /api/deck](../../../../docs/api/README.md#check-a-pasted-deck-list), keep the list and area in the JSON body. A query string gets 400 and can already be in a proxy log.

**Agents** use synthetic lists, the saved fixture and local stand-ins only. Never contact [Moxfield](../../../../docs/agents/data-sources.md#moxfield), ask for a deck link or handle one. Give no command a link, even a dummy one.

## Driving it with lcb-verify

Preconditions:

- Run [tests](../../../../docs/agents/testing.md) outside `$V`. They reset tables.
- Use `$V launch --web`, then `$V web prod`. The dev site logs addresses. Expect `$V doctor` to exit 0 with cards, pilot shops and made-up stock. Deck checks use Postgres directly (zero daemon replies).

### Agent checks

```sh
DATABASE_URL= TEST_DATABASE=pglite npm test -- test/moxfield-read-deck.test.ts \
  test/deck-endpoint.test.ts test/deck-check.test.ts test/deck-read-paste.test.ts test/deck-cover.test.ts
```

The [stand-in](../../../../apps/api/test/moxfield-stand-in.ts) covers link failures, pauses and an unset user-agent on the route. PGlite skips concurrent deliveries and [pool isolation](../../../../apps/api/test/pools.test.ts). Point `TEST_PG_URL` at a dedicated throwaway Postgres database for those checks.

```sh
DATABASE_URL="${TEST_PG_URL:?}" npm test -- test/deck-check.test.ts test/pools.test.ts
```

**Compare one synthetic paste and area.** Pass `LIST` as an argument so `$V run` keeps it in each command's evidence.

```sh
RUN=$($V doctor | sed -n 's/^run folder //p')
BASE=$($V doctor | awk '/^prod site / {print $3}')
LIST=$'4 Lightning Bolt\n2 Counterspell (DMR) 45\n1 Not A Real Card Name\n???\nSideboard\n1 Pyroblast'
deck_paste() {
  local label=$1
  shift
  $V run "$label" -- env LIST="$LIST" bash -c 'npm run -s deck -- --paste - "$@" <<<"$LIST"' _ "$@"
}
deck_paste deck-paste --place 36.154,-95.9928 --miles 10 --lines
BODY=$(jq -Rs '{list: ., area: {place: {lat: 36.154, lng: -95.9928}, miles: 10}}' <<<"$LIST")
$V run deck-route -- curl -qsSi -H 'Content-Type: application/json' --data-binary "$BODY" "$BASE/api/deck"
```

Expect 7 of 8 copies found including the sideboard. Counterspell matches by set and number. The invented name stays unmatched. Line 4 goes in `leftOut`.

Expect 200, `ok: true` and `no-store`. Compare coverage, priced subtotals and unpriced copies within 10 miles. The command groups shops covering none. Check `shopsLeftOut`, `noStockYet` and `mayHaveMore` before reporting a shortage.

Set `SHOP` to the slug of a shop covering Lightning Bolt. Check `madeUp: true` on the line. In the command, expect `includes made-up stock` on the shop and `made-up stock` on the line. Compare copies taken, shop prices and UTC `lastUpdated` against the command and stock rows.

```sh
$V sql bolt-lines "SELECT p.set_code, p.collector_number, l.finish, l.condition, l.lang,
  l.quantity, l.shop_price, l.updated_at AT TIME ZONE 'UTC'
  FROM stock_line l JOIN card_printing p USING (scryfall_id) JOIN shop s ON s.id=l.shop_id
  WHERE s.slug='${SHOP:?}' AND p.name='Lightning Bolt' AND l.in_stock ORDER BY l.shop_price"
```

Use the line's unchanged `goPath` for one [shop visit](../../../../docs/agents/journeys.md#follow-a-shop-link), during the load check if running it. Expect 302 and one click for page `deck` and that printing. Never follow the redirect. The [card trip](card-trip.md) checks the exact subtotal.

**Check exact printings, the saved fixture and refusals.**

```sh
deck_paste deck-exact --mode exact
$V run deck-saved -- npm run -s deck -- --saved test/fixtures/moxfield-deck.json --include maybe
$V run deck-route-refused -- curl -qsSi -H 'Content-Type: application/json' --data '{"list":"1 Shock\u0000"}' "$BASE/api/deck"
deck_paste deck-refused --include nope
LIST=$'4 Lightning Bolt\n12 Forest\n1 Forest (ZEN) 246\n2 Snow-Covered Forest'
deck_paste deck-basics
$V run deck-route-basics -- curl -qsSi -H 'Content-Type: application/json' \
  --data-binary "$(jq -Rs '{list: .}' <<<"$LIST")" "$BASE/api/deck"
```

- Exact mode leaves five matched copies without a printing (Bolt and Pyroblast).
- Expect all 13 counted fixture copies found with the maybeboard (12 by default) and 6 copies under `Basic lands, never counted`.
- A NUL rejects the whole list with 200, `ok: false` and `unreadable-list`.
- The invalid board exits 1 with one `deck:` error.
- `deck-basics` counts 6 copies in 2 entries. The 13 Forests appear only under `Basic lands, never counted`. The route puts them in `basicLandsLeftOut` and names no Forest listing, even at a shop that stocks Forest.

**Check the entry limit.** Check 1,000 invented cards, then one more. The subshell keeps `LIST` and `BODY` for later steps.

```sh
(
  for n in 1000 1001; do
    LIST=$(seq -f '1 Made-up Card %g' "$n")
    BODY=$(jq -Rs '{list: .}' <<<"$LIST")
    echo "$n entries, ${#BODY} bytes"
    deck_paste "deck-$n" | tail -n 5
    $V run "deck-route-$n" -- curl -qsS -D /dev/stderr -H 'Content-Type: application/json' \
      --data-binary "$BODY" "$BASE/api/deck" |
      jq 'if .ok then {ok, entries: (.entries | length), found: (.entries | map(select(.card.found!="none")) | length)} else . end'
  done
)
```

Both bodies must stay under 200,000 bytes, so a 413 fails this check. The command and route accept 1,000 entries and find none of them (200, `ok: true`). At 1,001 the command exits 1 and the route answers 200 with `ok: false` and `unreadable-list`. Both must say `it holds more than 1000 entries`.

Check `$RUN/web.log` before restarting. Expect one line per post and no deck text, coordinates or digest.

### For changes to stock, requests or load

- **Repeated posts.** Wait three seconds after the last post or stock change. Post the identical `$BODY` twice within two seconds. Expect two 200s and `"repeat":true` only on the second log line. A browser reset through Cloudflare remains unverified.
- **Interrupted upload.** Run `node -e 'const r=require("node:http").request(process.argv[1],{method:"POST"}); r.on("error",e=>console.log(e.code)); r.write(" ".repeat(50000)); setTimeout(()=>r.destroy(),300)' "$BASE/api/deck"`. Expect a client reset and 499 in `web.log` without a server error.

**Load on a quiet copy.** Run 50 workers for 20 seconds plus a sampler (worker 0). Vary whitespace because the [mixed load probe](go.md#driving-it-with-lcb-verify) can share answers. Set `GO` to the line's path and `FIREFOX` as in [shop links](go.md).

```sh
$V sql before 'SELECT count(*) FROM shop_click'
$V run deck-load -- bash -c '
  url=$1
  body=$(jq -Rs "{list: .}" src/tools/bench/deck-65.txt) || exit 1
  worker() {
    local n=0 pad row
    while (( SECONDS < 20 )); do
      printf -v pad "%*s\t%*s" "$1" "" "$((++n))" ""
      row=$(curl -qsS --max-time 6 -o /dev/null -w "%{http_code} %{time_total}" \
        -H "Content-Type: application/json" --data-binary "$body$pad" "$url")
      echo "$1 $row"
      if [[ $1 == 0 || $row == 503* ]]; then sleep 1; fi
    done
  }
  for i in {1..50}; do worker "$i" & done
  worker 0
  wait
' _ "$BASE/api/deck" >/dev/null &
load=$!
```

Once the workers start, make the single visit by hand in the same shell.

```sh
curl -qsS -o /dev/null -w '%{http_code} %{time_total}\n' -A "${FIREFOX:?}" "$BASE${GO:?}"
wait "$load"
$V sql after 'SELECT count(*) FROM shop_click'
grep -c clickLost "$RUN/web.log"
```

Expect 302 under 1 s, one new click and zero losses. In `deck-load` (worker, status, seconds), expect only 200 or 503 under 5 s. The site admits four checks and lets up to 44 wait for up to four seconds of the five-second check limit, giving up after 200 ms if no place opens. Worker 0 should get 200 or 503 within 5 s. For 503s check `web.log` for `busy` (`late: false`) versus timeouts (`late: true`). See the [server guide](../../../../docs/agents/server.md#per-client-deck-check-limit) for tunnel checks and rollback.

**Changed stock.** Follow the [shops recipe](shops.md) in the same shell on a Postgres-only copy. At **Change the records last**, use the `SHOP` selected there. Before the first change, run the `bolt-lines` query for that slug and `deck_paste deck-no-stock-yet --lines`. Confirm the shop covers Lightning Bolt.

Repeat the paste after each `nearby`, before the next change. Without an area, `deck_paste` counts all listed shops. Stop if it leaves any out. It omits the summary line when the count covering none is zero.

1. After deleting the shop's `stock_line` rows, its arrival still counts. Expect `noStockYet: false` in the shop list. The count covering none rises by one.
2. After deleting its `stock_arrival` rows and **before hiding the shop**, expect `noStockYet: true`. The command prints `$SHOP: we do not have its stock yet` with the selected slug. The count covering none returns to its original value.
3. After setting `listed=false`, the shop leaves the list and the deck comparison. Its message disappears. The count covering none stays put.

Run [`$V cleanup`](../SKILL.md#cleanup), then `$V launch` from the unchanged source and `$V web prod`. Read `BASE` again from doctor. Repeat `nearby`, the paste and the `bolt-lines` query. Match the original shop list, search coverage, deck lines, prices and arrival times.

### Moxfield link, for the maintainer only

Run once by hand in a private Bash shell with tracing and automatic export off (`set +x +a`). Anyone who can inspect the launcher or site environment can read the secret.

Allow three real calls at most. Keep other callers idle. Moxfield bans our IP above one call per second. Never automate or retry a submission, even after a lost reply.

**Stop on unexpected failure.** A 403 or 429 pauses all links for 15 minutes. A longer 429 `Retry-After` extends the pause. Upstream `trouble` (502) pauses links for 30 seconds. During a pause expect 503 `paused` with `Retry-After`. Respect the full pause across restarts and copies. Paste the list instead.

Keep the secret, links and deck out of files, history and chat. Never use `$V run` for these submissions. It records commands and output. Never pass links to npm or npx. They save arguments in `~/.npm/_logs`.

1. Read `RUN` from doctor. Run `$V sql pace "SELECT blocked_until, last_reason, now() FROM moxfield_pace"` before and after. **Stop before sending anything if a pause is active.**
2. Clear any exported values with `unset MOXFIELD_USER_AGENT LINK MISSING`. Use `read -rs MOXFIELD_USER_AGENT` for the issued secret, `read -rs LINK` for a public deck and `read -rs MISSING` for a missing one. Stop on a failed or empty read. Start the site with the assignment first. Stop on failure. Read `BASE` again from doctor.

   ```sh
   MOXFIELD_USER_AGENT="$MOXFIELD_USER_AGENT" $V web start prod
   ```

3. Post the public link once. Expect 200 and the same shops, coverage and totals as the list piped through `jq -Rs '{list: .}'` to the same curl command. Substitute `"$MISSING"` once. Expect 404 `not-found-or-private` with a plain reason.

   ```sh
   printf '%s' "$LINK" | jq -Rs '{link: .}' | curl -qsSi -H 'Content-Type: application/json' --data-binary @- "$BASE/api/deck"
   ```

Skip the CLI refusal and comparison checks. Both expose the link in process arguments. `--link` cannot read from stdin.

Even on failure, stop the site and check the run folder including `web.log` and evidence. Strip query strings, fragments and trailing slashes before matching IDs. Expect no filenames (grep exits 1). Record only statuses and whether results matched.

```sh
$V web stop
{
  printf '%s\n' "$LINK" "$MISSING" | sed -E 's/[?#].*//; s:/*$::; s:.*/::'
  printf '%s\n' "$MOXFIELD_USER_AGENT"
} | sed '/^$/d' | grep -rFl -f - "$RUN"
unset LINK MISSING MOXFIELD_USER_AGENT
$V cleanup
```

## Gotchas

- Paste `(DMR) 45`. The reader treats `(dmr 45)` as part of the name.
- `--parse-only` counts basic lands because it looks up no cards. It skips stock checks. With `--paste` or `--saved` it skips the database too. `--link` still opens the database for pacing and can call Moxfield.
