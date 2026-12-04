# Card search

A player types a search in Scryfall's syntax. By default, each card gets one line with its name, the printing that represents it, and the shops that have it. Until there is a search screen, the search command is the only way in.

## Sub-features

- `search-name` finds cards by a word of the name, and by an exact name with `!`.
- `search-words` narrows by search words (`t:`, `c:`, `o:`, `is:`, …) joined by spaces, `or`, brackets and a minus sign.
- `search-paging` reports the total and the page, and `--page` moves through them, refusing a page past the last.
- `search-printing-ids` gives each result's Scryfall ID, set code, collector number, and name for comparison with Scryfall.
- `search-did-you-mean` suggests a name when a misspelt one finds nothing.
- `search-ignored` runs the rest of a search when one term can't be answered, and says which term and why.
- `search-nothing` names a kept term that can match nothing.
- `search-refused` refuses a search it can't run, with the reason, and exits 1.
- `search-each` runs several searches, one line each.
- `search-display` changes which printings are shown and in what order.
- `search-extras` shows extras, such as tokens, with `include:extras` or `unique:art`.
- `search-replaced` ignores a display option that a later one of the same word replaces, and says which.
- `search-hidden-tag` tries hiding a tag before adding it to the hidden list.
- `search-autocomplete` suggests card names for a typed name, best first, and says whether the first is surely the card meant; search syntax gets none.
- `search-autocomplete-endpoint` gives the site those names as JSON at `/api/suggest?q=<text>`, for a search bar to show. No page calls it yet.
- `search-autocomplete-eval` scores the card-name autocomplete on the golden list of typed names (`test/fixtures/suggest-golden.json`), and checks the list's names against the cards.
- `search-vs-scryfall` shows what Scryfall's own search answers, and our count beside Scryfall's on the listed test searches.

## How to get to it (user POV)

- Run `npm run search -- '<search>'` in a terminal, in the repository.
- Add `--page all` for all results in one run and `--ids` for Scryfall IDs.
- Run `npm run search -- --each '<search>' '<search>' …` for one line a search.
- Run `npm run search -- --hide <tag-id> '<search>'` to use a temporary hidden list. Repeat `--hide` to hide more than one tag.
- Run `npm run suggest -- '<text>'` for the names autocomplete suggests for a typed text.
- Open `/api/suggest?q=<text>` on the site for the same names as JSON.
- Run `npm run eval:suggest` for the autocomplete scores, and `npm run eval:suggest -- --check-names` to check the golden list's names on the card database.
- Run `npm run scryfall:search -- '<search>'` for Scryfall's answer, and `npm run side-by-side -- --only <labels>` for our counts beside Scryfall's on the test searches in `src/tools/side-by-side.txt`.

## Driving it with lcb-verify

Preconditions:

- `$V doctor` exits 0, with printings above 100,000 and stock lines above 0.

- **Exact name.** Run `$V search '!"Lightning Bolt" (s:lea or s:m11) include:unstocked'`. Expect `1 card, page 1 of 1` and a Lightning Bolt line with its set, collector number, release date, and stock. Exact names also match card faces, so the set restriction keeps this example to one card.
- **Name word.** Run `$V search bolt`, then `$V search BOLT`. Both first lines give the same total and page count: matching ignores case. Run `$V search 'limdulsvault include:unstocked'`. Expect `1 card, page 1 of 1` and a `Lim-Dûl's Vault` line: matching ignores accents, punctuation, and spaces.
- **Display options.** Run `$V search '!"Lightning Bolt" (s:lea or s:m11) include:unstocked unique:prints order:released direction:asc'`. Expect two printings, `lea 161` before `m11 149`. Use an area with no pilot shops so both printings have the same stock status. Run `$V search --place 0,0 --miles 1 '!"Lightning Bolt" (s:lea or s:m11) include:unstocked prefer:oldest'`. Expect one card shown as `lea 161` and marked `not in stock`.
- **Sorts and preferences a line doesn't show.** A line shows the name, set, number and date, so read any other key back with `$V sql`. Run `$V search 't:goblin c:r include:unstocked order:cmc direction:desc'`, then `$V sql cmc "SELECT name, max(face_mana_value[1]) FROM card_printing WHERE name IN ('<first name>', …, '<fifth name>') GROUP BY name ORDER BY 2 DESC"` with the first five lines' names: in the search's order, their mana values never rise. For a preference, show one card in an area with no pilot shop: `$V search --place 0,0 --miles 1 'name:/^Lightning Bolt$/ include:unstocked prefer:<value>'`. `prefer:newest` shows the printing `$V sql bolt-newest "SELECT set_code, collector_number, released_at FROM card_printing WHERE name = 'Lightning Bolt' AND NOT content_warning AND missing_since IS NULL ORDER BY released_at DESC LIMIT 1"` gives (`slc 83` on Nov 27, 2026). `prefer:usd-low` and `prefer:usd-high` show the first and last printing of `$V sql bolt-prices "SELECT p.set_code, p.collector_number, coalesce(min(c.price) FILTER (WHERE c.finish = 'nonfoil'), min(c.price) FILTER (WHERE c.finish = 'foil'), min(c.price) FILTER (WHERE c.finish = 'etched')) AS market FROM card_printing p JOIN card_price c ON c.scryfall_id = p.scryfall_id WHERE p.name = 'Lightning Bolt' AND NOT p.content_warning AND p.missing_since IS NULL GROUP BY 1, 2 ORDER BY market"`, or one tied with it. `prefer:promo` shows a printing whose `promo` column is true. The other `order:` and `prefer:` values are checked the same way, by reading the key each sorts or picks by.
- **Extras.** Run `$V search --each 't:pest include:unstocked' 't:pest include:unstocked include:extras'`. The second count is higher. Run `$V search 't:pest include:unstocked include:extras'`: the lines the first search lacks are extras, such as the `Pest` tokens.
- **One line an artwork.** Run `$V search --each '!"Lightning Bolt" include:unstocked unique:art' '!"Lightning Bolt" include:unstocked unique:prints'`. The `unique:art` count is above 1 and below the `unique:prints` count (36 and 64 on Nov 27, 2026). Then `$V search --each 't:pest include:unstocked unique:art' 't:pest include:unstocked unique:prints'`. Here `unique:art` counts more (15 against 14): it shows extras too, as Scryfall's does.
- **Replaced display option.** Run `$V search 't:pest include:unstocked unique:art unique:prints'`. Exit code 0, one line a printing, and the output ends with `Ignored:` and `  unique:art: a later unique: replaces it`. The count is that of `$V search 't:pest include:unstocked include:extras unique:prints'`: the replaced `unique:art` still shows extras, as on Scryfall.
- **Search words.** Run `$V search 't:goblin c:r mv<=2'`. Exit code 0 and a card count. Then run `$V search 't:goblin c:r mv<=2 -t:goblin'`. It prints `0 cards, page 1 of 1`: the minus sign took every card away.
- **Or and brackets.** Run `$V search --each 't:elf' 't:goblin' '(t:elf or t:goblin)'`. Three lines; the third count is at most the sum of the first two and at least the larger.
- **Second page.** Run `$V search t:creature`, read P from `page 1 of P`, then `$V search --page 2 t:creature`. The first line reads `page 2 of P` with the same total, and no card line repeats one from page 1.
- **Every page with Scryfall IDs.** Run `$V search 't:goblin include:unstocked'` and read the total. Then run `$V search --page all --ids 't:goblin include:unstocked'`. Expect the same total followed by `every page`, and that many result lines. Each line gives a Scryfall ID, set code, collector number, and card name. See [Comparing printings with Scryfall](../../../../docs/agents/search-words.md#comparing-printings-with-scryfalls) for the matching Scryfall command and how to compare the two lists.
- **Past the last page.** Run `$V search --page <P> t:creature`, then `$V search --page <P+1> t:creature`. Page P exits 0 and lists cards. Page P+1 exits 1 with no card lines and one line, `search: page <P+1> isn't a page; the last is page <P>`, as `$V search --page 0 t:creature` exits 1 with `search: page 0 of 175 cards isn't a page`.
- **Did you mean.** Run `$V search 'lightnig bolt'`. It prints `0 cards, page 1 of 1`, then `Did you mean Lightning Bolt? Search: lightning bolt`.
- **Ignored term.** Run `$V search 'cube:vintage bolt'`. Exit code 0; cards are listed as for `bolt`; the output ends with `Ignored:` and `  cube:vintage: Scryfall doesn't publish its cube lists`.
- **Matches nothing.** Run `$V search 'shop:nosuchshop bolt'`. It prints `0 cards`, then `Matches nothing:` and `  shop:nosuchshop: no shop matches "nosuchshop"`.
- **Refused.** Run `$V search '(order:cmc bolt)'`. Exit code 1 and `Refused: order: may not be used inside brackets.`
- **Unpaired brackets.** Run `$V search '(t:elf'` and `$V search 't:elf)'`. Both exit 1. The first prints `Refused: This search has a ( that no ) closes.` The second prints `Refused: This search has a ) that closes no bracket.`
- **Hidden tag.** Run `$V search 'art:squirrel include:unstocked'` and confirm it finds cards. Read the ID with `$V sql squirrel-tag "SELECT id FROM tag WHERE kind = 'art' AND slug = 'squirrel'"`. Repeat with `$V search --hide <tag-id> 'art:squirrel include:unstocked'`. Expect exit 1, `Refused: Every search word was ignored, so there's nothing to search for.`, and the hidden-tag reason under `Ignored:`.
- **Too long.** Run `$V search "$(printf 'a%.0s' $(seq 1001))"`. Exit code 1 and a `Refused:` line that names the 1,000-character limit.
- **Wrong flag.** Run `$V search --help bolt`, then `$V search --hide zzz 'art:squirrel'`. Each exits 1 with one `search:` line naming the flag (`Unknown option '--help'`, `--hide takes a Scryfall tag ID, not zzz`), and no card lines.
- **Autocomplete.** Run `$V sql card-names 'SELECT count(*) FROM card_name'`: above 30,000 rows, the names the migration built and each Scryfall import refreshes. Then run `$V run suggest-lightn -- npm run -s suggest -- lightn`. Exit code 0, `"lightn": 10 names, none confident`, and Lightning Bolt among the first five lines, each marked `(prefix)`. Run `$V run suggest-typo -- npm run -s suggest -- 'lightnig bolt'`: `the first confident`, and line 1 is `Lightning Bolt (fuzzy)`. Run `$V run suggest-syntax -- npm run -s suggest -- t:goblin`: `"t:goblin" is search syntax: no names`. Run `$V run suggest-back-face -- npm run -s suggest -- insectile`: line 1 is `Delver of Secrets // Insectile Aberration (prefix, by Insectile Aberration)`. Run `$V run suggest-close-typo -- npm run -s suggest -- poner`: none confident, and line 1 is `Ponder (fuzzy)` (LOC-108). Run `$V run suggest-part-typo -- npm run -s suggest -- scaldng`: line 1 is `Scalding Tarn (fuzzy)`, popularity outweighing Scald's slightly nearer name. Run `$V run suggest-or-name -- npm run -s suggest -- 'fact or f'`: `the first confident`, and line 1 is `Fact or Fiction (prefix)`. Run `$V run suggest-or-syntax -- npm run -s suggest -- 'bolt or shock'`: `"bolt or shock" is search syntax: no names` (LOC-100).
- **Autocomplete endpoint.** Run `$V launch --web`, and read the dev site's port from the `dev site` line. Run `$V run suggest-endpoint-typo -- curl -s -i 'http://127.0.0.1:<port>/api/suggest?q=lightnig%20bolt'`. Exit code 0, `HTTP/1.1 200 OK`, `cache-control: public, max-age=3600`, `content-type: application/json`, and a body that starts `{"mode":"name","query":"lightnig bolt","names":[{"name":"Lightning Bolt","face":"Lightning Bolt",` and ends `"confident":true}`. Run `$V run suggest-endpoint-syntax -- curl -s -i 'http://127.0.0.1:<port>/api/suggest?q=t:goblin'`: `HTTP/1.1 200 OK` and the body `{"mode":"syntax","query":"t:goblin"}`.
- **Autocomplete scores.** Run `$V run eval-suggest -- npm run -s eval:suggest`. Exit code 0, then the entry and held-out counts, a `tuning` row, a `held out` row, and a row for each group. Each score is at least its floor in `test/suggest-eval.test.ts`: on Nov 27, 2026, after LOC-108 and LOC-100, the tuning row read top-1 98.3%, recall@5 100.0%, MRR 0.992, 94 confident, precision 100.0% and coverage 89.1%, and the held-out row 100.0% (MRR 1.000) on each, 30 confident.
- **The golden list's names.** Run `$V run check-names -- npm run -s eval:suggest -- --check-names`. Exit code 0 and `<n> names checked, 0 problems`. Each problem line gives the typed text and the name that search doesn't show as a card, or shows though it is never to be suggested.
- **Scryfall's answer.** Run `$V run scryfall-search -- npm run -s scryfall:search -- 't:pest'`. Exit code 0, the search as sent, `(t:pest) game:paper`, then Scryfall's count and its first five names. It is the count `$V search 't:pest include:unstocked'` gives (8 on Nov 27, 2026), unless `docs/research/search-vs-scryfall.md` records a difference.
- **A page or API answer from Scryfall.** Run `$V run scryfall-get -- npm run -s scryfall:get -- https://api.scryfall.com/catalog/supertypes`. Exit code 0 and Scryfall's JSON, `{"object":"catalog",…}`, its `data` listing `Basic` and `Legendary`. One request, in the machine's turn like every other (decision 139).
- **Side by side.** Run `$V run side-by-side -- npm run -s side-by-side -- --only q01`. Exit code 0, a `Run on <date>` line, a `q01` line with the search, our count, Scryfall's and the difference, and `1 search: 1 the same, 0 different, 0 refused`. `$V run side-by-side-ours -- npm run -s side-by-side -- --ours --only q01` prints `q01` and the same count of ours, without asking Scryfall.

## Gotchas

- Unquoted, the shell eats `!`, quotes, brackets and `>`. Put the whole search in single quotes.
- A search starting with a minus sign is fine: the command passes it through.
- By default only cards a shop has in stock are listed; `N more no shop has` counts the rest. A card missing from the output may only be unstocked: add `include:unstocked` before calling it a search bug. See [Stock and the search area](./stock-and-area.md).
- Use the comparison rules and recorded differences in [Search vs Scryfall](../../../../docs/research/search-vs-scryfall.md). Run `$V run counts -- npm run -s side-by-side -- --ours` before and after a change to compare local counts on the same database. Read `docs/agents/data-sources.md` before running without `--ours`.
- `scryfall:search` and `side-by-side` without `--ours` ask Scryfall one search a second at most, shared with every other process on the machine (decision 139), so 100 labels take about two minutes, longer while another session asks Scryfall. Keep `--only` to the labels the proof needs. A count can also differ because the run's database holds an older day's cards than Scryfall's search: compare on a database loaded the same day before calling a difference a search bug.
- A change to what every search runs, the modules that step 6 of `docs/agents/search-words.md` lists, also needs `$V run every-word -- npm run -s search -- --every-word`. It exits 1 on a refusal, a slow search, or a land-list name that matches no card.
- `eval:suggest` scores the database it is pointed at: its scores mean something only on the full card database, such as this copy. Card names follow Scryfall's data, so a `--check-names` problem after a rename is the list's to fix, not the scorer's. `--write-cards` rewrites the test cards in `test/fixtures/`: run it only to refresh them, after changing the list or the ranking.
- The dev site builds `/api/suggest` on its first call, which can take seconds. Time the endpoint only on a production build, with `npm run bench:suggest` ([Change checks](./tools.md)).
- Term checks, kept warnings and results share five seconds. A suggestion can use up to one second of the time left. Run a timed-out search again on its own before reporting it.
