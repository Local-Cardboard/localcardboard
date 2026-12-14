# Name suggestions

While a player types a card's name, Local Cardboard suggests up to 10 card names, best first, and says whether it is confident that the first is the card the player meant. Text written in search syntax gets no names. The site serves these names as JSON at `/api/suggest`.

## Sub-features

- `suggest-prefix` suggests names that start with the typed letters.
- `suggest-typo` suggests the intended name for a misspelled one, and marks it confident.
- `suggest-face` finds a card by the name of its back face.
- `suggest-or-name` treats a name that contains "or" as a name.
- `suggest-syntax` gives no names for search syntax.
- `suggest-endpoint` serves the same names as JSON at `/api/suggest?q=<text>`, cached for an hour.
- `suggest-eval` scores the suggestions on the golden list of typed names, and on the adversarial list of harder ones.

## How to get to it (user POV)

- Run `npm run suggest -- '<text>'` in the checkout.
- Open `/api/suggest?q=<text>` on the run's site.
- Run `npm run eval:suggest` for the scores. Add `-- --suite adversarial` for the adversarial list, or `-- --suite all` for both.

## Driving it with lcb-verify

Preconditions:

- `$V doctor` exits 0. Read `<port>` from the `dev site` or `prod site` line. After `$V web prod`, read the port again.
- Cite each evidence file's `search daemon:` line for the path that answered. The answers are the same on both paths.

- **Prefix.** Run `$V run suggest-prefix -- npm run -s suggest -- lightn`. Expect exit 0, `"lightn": 10 names, none confident`, and `Lightning Bolt (prefix)` among the first five lines.
- **Typo.** Run `$V run suggest-typo -- npm run -s suggest -- 'lightnig bolt'`. Expect `the first confident` and line 1 `   1. Lightning Bolt (fuzzy)`. With the Dec 7, 2026 card file, expect **nine** names, all fuzzy, with Twin Bolt second and Beacon Bolt last. With other data, record the card file date and compare the full list with a known good run on that file. Investigate any missing names. Ten is the limit.
- **Back face.** Run `$V run suggest-face -- npm run -s suggest -- insectile`. Expect line 1 `   1. Delver of Secrets // Insectile Aberration (prefix, by Insectile Aberration)`.
- **A name with "or".** Run `$V run suggest-or-name -- npm run -s suggest -- 'fact or f'`. Expect `"fact or f": 1 name, the first confident` and `   1. Fact or Fiction (prefix)`.
- **Search syntax.** Run `$V run suggest-syntax -- npm run -s suggest -- t:goblin`, then `$V run suggest-or-syntax -- npm run -s suggest -- 'bolt or shock'`. Expect `"t:goblin" is search syntax: no names` and `"bolt or shock" is search syntax: no names`.
- **Endpoint names.** Run `$V run endpoint-typo -- curl -s -i 'http://127.0.0.1:<port>/api/suggest?q=lightnig%20bolt'`. Expect `HTTP/1.1 200 OK`, `cache-control: public, max-age=3600`, `content-type: application/json`, and a body that starts `{"ok":true,"mode":"name","query":"lightnig bolt","names":[{"name":"Lightning Bolt","face":"Lightning Bolt",` and ends `"confident":true}`. Compare the count, order, names and tiers with the Typo command above. Each `cardKey` must be distinct.
- **Endpoint syntax and empty text.** Run `$V run endpoint-syntax -- curl -s 'http://127.0.0.1:<port>/api/suggest?q=t:goblin'`. Expect `{"ok":true,"mode":"syntax","query":"t:goblin"}`. Run `$V run endpoint-empty -- curl -s 'http://127.0.0.1:<port>/api/suggest?q='`. Expect `{"ok":true,"mode":"name","query":"","names":[],"confident":false}`.
- **Unreadable text.** Run `$V run endpoint-invalid -- curl -qsSi 'http://127.0.0.1:<port>/api/suggest?q=light%00n'`. Expect 200, no names, `confident: false` and an hour of caching.
- **Log.** On the production site repeat the typo request. Run `$V run suggest-log -- grep '"route":"/api/suggest"' <run folder>/web.log`. Expect status 200 and `"late":false`, with no typed text. Doctor and startup also request this route. For 503 with fallback off, see [pending work](search-daemon.md#check-a-pending-publication). For `search unavailable`, check the [database and fallback settings](health.md#gotchas).
- **Scores.** Run `$V run eval-suggest -- npm run -s eval:suggest`. Expect exit 0, a line with the entry and held-out counts, a `tuning` row, a `held out` row, an `all entries` row and a row for each group. Run `$V run eval-all -- npm run -s eval:suggest -- --suite all` and `$V run eval-postgres -- env LCB_SEARCH_SOCKET= npm run -s eval:suggest -- --suite all`. Expect identical score rows on the same card data. On the Dec 7, 2026 card file, the golden `all entries` row had 209 entries, top-1 99.3%, MRR 0.997 and 137 confident answers. The floors in `test/suggest-eval.test.ts` use a smaller fixture and omit "the monarch". Run that test separately for those floors.
- **Adversarial scores.** Run `$V run eval-adversarial -- npm run -s eval:suggest -- --suite adversarial`. Expect exit 0, `637 entries, 190 held out (test/fixtures/suggest-adversarial.json)`, the same three rows and a row for each of its 23 groups. With the Dec 7, 2026 card file, the `all entries` row read top-1 99.0%, recall@5 99.8%, precision 99.8%, empty 0 and composite 0.9931, through the daemon and on Postgres alike.
- **Names in the lists.** Run `$V run check-names -- npm run -s eval:suggest -- --check-names --suite all`. Expect exit 0 and, for each list, a count of names checked with 0 problems.

## Gotchas

- `eval:suggest` scores the database it is pointed at. Its scores mean something only on the full card data, such as the run's copy.
- `eval:suggest -- --write-cards` rewrites the test cards in `test/fixtures/`. Run it only to refresh them after changing the golden list or the ranking. It takes only the golden list.
- A browser or a proxy can answer a repeated `/api/suggest` query from its cache for an hour. `curl` never does.
- The endpoint gives up after 200 ms and then answers no names with `cache-control: no-store`. Expect `"late":true` in `web.log`. The [endpoint test](../../../../test/suggest-endpoint.test.ts) forces this timeout. Run a query that came back that way again before you report it.
- To check eight people typing together, run the [typing probe](../../../../deploy/check/suggest-load.mjs) on a [rehearsal box](../../../../docs/agents/server.md#check-the-rush-with-both-readers-frozen) with both readers running, then with both paused and Postgres fallback on. Check `non200` and `late` are zero and compare `foundAt6to8Letters`. An empty list alone does not mean a timeout.
- Time the endpoint only on a production build, with `npm run bench:suggest`. The dev site compiles routes on first use. `bench:suggest` prints which search path answered, then p50, p95, p99 and max for each kind of run, and the times of a few hard texts sent straight to suggest.
