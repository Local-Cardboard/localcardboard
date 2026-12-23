# Name suggestions

A player types a name, picks a suggestion and searches for the card. Local Cardboard ranks up to ten names and marks whether it is confident in the first.

## Sub-features

- `suggest-prefix` matches the start of a name.
- `suggest-typo` ranks a likely correction first.
- `suggest-face` finds a card by its back face.
- `suggest-or-name` recognizes “or” in a name.
- `suggest-syntax` leaves search syntax to search.
- `suggest-endpoint` serves names and card keys at `/api/suggest`.
- `suggest-eval` scores the golden and adversarial lists.

## How to get to it (user POV)

Run `npm run suggest -- '<text>'` or open `/api/suggest?q=<text>`. Run `npm run eval:suggest` for the golden list. Add `-- --suite adversarial` for harder cases or `-- --suite all` for both.

## Driving it with lcb-verify

Preconditions:

Use the baseline with a published daemon. Run `$V web prod`. Follow [search path proof](../SKILL.md#prove-the-search-path) and keep [evidence](../SKILL.md#evidence) with the card file date.

### Type a name

Run `$V run suggest-prefix -- npm run -s suggest -- lightn`. Use that form for the remaining rows. Expect exit 0.

| Label | Text | Check |
| --- | --- | --- |
| `suggest-prefix` | `lightn` | Ten names, none confident. Lightning Bolt ranks in the first five as a prefix. |
| `suggest-typo` | `'lightnig bolt'` | Lightning Bolt first, fuzzy and confident. Keep the whole list. |
| `suggest-face` | `insectile` | Delver of Secrets // Insectile Aberration first, by the back face's prefix. |
| `suggest-or-name` | `'fact or f'` | Only Fact or Fiction, prefix and confident. |
| `suggest-syntax` | `t:goblin` and `'bolt or shock'` separately | Search syntax, no names. |

### Use the API

```sh
BASE=$($V doctor | awk '/^prod site / {print $3}')
RUN=$($V doctor | sed -n 's/^run folder //p')
$V run typo -- curl -qsSi "$BASE/api/suggest?q=lightnig%20bolt"
$V run syntax -- curl -qsSi "$BASE/api/suggest?q=t:goblin"
$V run empty -- curl -qsSi "$BASE/api/suggest?q="
$V run invalid -- curl -qsSi "$BASE/api/suggest?q=light%00n"
$V run suggest-log -- grep '"route":"/api/suggest"' "$RUN/web.log"
```

Expect 200 JSON, `ok: true`, the decoded `query` and `Cache-Control: public, max-age=3600`. Match the new log lines by time. Expect `late: false` and no typed text. Startup and doctor also ask for empty text.

- The typo has `mode: "name"` and `confident: true`. Require Lightning Bolt as the first name and face. Compare count, order, names and tiers with the command (at most ten names). Require distinct `cardKey` values. Search with `$V search 'Lightning Bolt'` and [open the first suggestion's key](cards.md).
- Syntax has `mode: "syntax"` with neither `names` nor `confident`. Empty and unreadable text have `mode: "name"`, `names: []` and `confident: false`.
- A 200 ms timeout gives the same empty name result with `no-store` and `late: true`. Save it and retry. The [endpoint test](../../../../apps/api/test/suggest-endpoint.test.ts) forces this case. For 503 see [pending work](search-daemon.md#check-a-pending-publication) and [database and fallback settings](health.md#gotchas).

### Score both lists

```sh
LCB_SEARCH_FALLBACK=off $V run eval-daemon -- npm run -s eval:suggest -- --suite all
$V run eval-pg -- env LCB_SEARCH_SOCKET= npm run -s eval:suggest -- --suite all
$V run check-names -- npm run -s eval:suggest -- --check-names --suite all
```

On unchanged full card data require exit 0. Compare entry and held-out counts, tuning, held out, all entries and each group across readers. Expect identical rows and zero name problems on both lists. Outside the copy, run `npm test -- test/suggest-eval.test.ts test/suggest-endpoint.test.ts` for fixture floors and timeout behavior.

## Gotchas

- `--write-cards` rewrites golden test fixtures. Leave it off for verification.
- `bench:suggest` expects each start of a popular name to find an exact or prefix match first. One exception passes: a popular card’s three-letter acronym can lead if the next name starts with the text. On the test cards `tor` gives The One Ring, then Torbran, Thane of Red Fell. Both say `fuzzy` because a later name never gets a better tier. If no name starting with the text comes next, the benchmark still fails.
- `bench:suggest` overwrites `apps/api/.next`. Follow the [API server steps](../SKILL.md#api-server) to stop the server before the benchmark and rebuild it afterward.
- Run the [typing probe](../../../../deploy/check/suggest-load.mjs) for eight players on the [rehearsal box](../../../../docs/agents/server.md#check-the-rush-with-both-readers-frozen) with both readers running, then paused with fallback on. Require zero `non200` and `late`, compare `foundAt6to8Letters` and resume both readers.
