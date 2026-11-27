# Card search

A player types a search in Scryfall's syntax. By default, each card gets one line with its name, the printing that represents it, and the shops that have it. Until there is a search screen, the search command is the only way in.

## Sub-features

- `search-name` finds cards by a word of the name, and by an exact name with `!`.
- `search-words` narrows by search words (`t:`, `c:`, `o:`, `is:`, …) joined by spaces, `or`, brackets and a minus sign.
- `search-paging` reports the total and the page, and `--page` moves through them.
- `search-did-you-mean` suggests a name when a misspelt one finds nothing.
- `search-ignored` runs the rest of a search when one term can't be answered, and says which term and why.
- `search-nothing` names a kept term that can match nothing.
- `search-refused` refuses a search it can't run, with the reason, and exits 1.
- `search-each` runs several searches, one line each.
- `search-display` changes which printings are shown and in what order.
- `search-hidden-tag` tries hiding a tag before adding it to the hidden list.
- `search-autocomplete` suggests card names for a typed name, best first, and says whether the first is surely the card meant; search syntax gets none.
- `search-autocomplete-eval` scores the card-name autocomplete on the golden list of typed names (`test/fixtures/suggest-golden.json`), and checks the list's names against the cards.

## How to get to it (user POV)

- Run `npm run search -- '<search>'` in a terminal, in the repository.
- Run `npm run search -- --each '<search>' '<search>' …` for one line a search.
- Run `npm run search -- --hide <tag-id> '<search>'` to use a temporary hidden list. Repeat `--hide` to hide more than one tag.
- Run `npm run suggest -- '<text>'` for the names autocomplete suggests for a typed text.
- Run `npm run eval:suggest` for the autocomplete scores, and `npm run eval:suggest -- --check-names` to check the golden list's names on the card database.

## Driving it with lcb-verify

Preconditions:

- `$V doctor` exits 0, with printings above 100,000 and stock lines above 0.

- **Exact name.** Run `$V search '!"Lightning Bolt" (s:lea or s:m11) include:unstocked'`. Expect `1 card, page 1 of 1` and a Lightning Bolt line with its set, collector number, release date, and stock. Exact names also match card faces, so the set restriction keeps this example to one card.
- **Name word.** Run `$V search bolt`, then `$V search BOLT`. Both first lines give the same total and page count: matching ignores case. Run `$V search 'limdulsvault include:unstocked'`. Expect `1 card, page 1 of 1` and a `Lim-Dûl's Vault` line: matching ignores accents, punctuation, and spaces.
- **Display options.** Run `$V search '!"Lightning Bolt" (s:lea or s:m11) include:unstocked unique:prints order:released direction:asc'`. Expect two printings, `lea 161` before `m11 149`. Use an area with no pilot shops so both printings have the same stock status. Run `$V search --place 0,0 --miles 1 '!"Lightning Bolt" (s:lea or s:m11) include:unstocked prefer:oldest'`. Expect one card shown as `lea 161` and marked `not in stock`.
- **Search words.** Run `$V search 't:goblin c:r mv<=2'`. Exit code 0 and a card count. Then run `$V search 't:goblin c:r mv<=2 -t:goblin'`. It prints `0 cards, page 1 of 1`: the minus sign took every card away.
- **Or and brackets.** Run `$V search --each 't:elf' 't:goblin' '(t:elf or t:goblin)'`. Three lines; the third count is at most the sum of the first two and at least the larger.
- **Second page.** Run `$V search t:creature`, read P from `page 1 of P`, then `$V search --page 2 t:creature`. The first line reads `page 2 of P` with the same total, and no card line repeats one from page 1.
- **Did you mean.** Run `$V search 'lightnig bolt'`. It prints `0 cards, page 1 of 1`, then `Did you mean Lightning Bolt? Search: lightning bolt`.
- **Ignored term.** Run `$V search 'cube:vintage bolt'`. Exit code 0; cards are listed as for `bolt`; the output ends with `Ignored:` and `  cube:vintage: Scryfall doesn't publish its cube lists`.
- **Matches nothing.** Run `$V search 'shop:nosuchshop bolt'`. It prints `0 cards`, then `Matches nothing:` and `  shop:nosuchshop: no shop matches "nosuchshop"`.
- **Refused.** Run `$V search '(order:cmc bolt)'`. Exit code 1 and `Refused: order: may not be used inside brackets.`
- **Hidden tag.** Run `$V search 'art:squirrel include:unstocked'` and confirm it finds cards. Read the ID with `$V sql squirrel-tag "SELECT id FROM tag WHERE kind = 'art' AND slug = 'squirrel'"`. Repeat with `$V search --hide <tag-id> 'art:squirrel include:unstocked'`. Expect exit 1, `Refused: Every search word was ignored, so there's nothing to search for.`, and the hidden-tag reason under `Ignored:`.
- **Too long.** Run `$V search "$(printf 'a%.0s' $(seq 1001))"`. Exit code 1 and a `Refused:` line that names the 1,000-character limit.
- **Wrong flag.** Run `$V search --help bolt`, then `$V search --hide zzz 'art:squirrel'`. Each exits 1 with one `search:` line naming the flag (`Unknown option '--help'`, `--hide takes a Scryfall tag ID, not zzz`), and no card lines.
- **Autocomplete.** Run `$V sql card-names 'SELECT count(*) FROM card_name'`: above 30,000 rows, the names the migration built and each Scryfall import refreshes. Then run `$V run suggest-lightn -- npm run -s suggest -- lightn`. Exit code 0, `"lightn": 10 names, none confident`, and Lightning Bolt among the first five lines, each marked `(prefix)`. Run `$V run suggest-typo -- npm run -s suggest -- 'lightnig bolt'`: `the first confident`, and line 1 is `Lightning Bolt (fuzzy)`. Run `$V run suggest-syntax -- npm run -s suggest -- t:goblin`: `"t:goblin" is search syntax: no names`. Run `$V run suggest-back-face -- npm run -s suggest -- insectile`: line 1 is `Delver of Secrets // Insectile Aberration (prefix, by Insectile Aberration)`.
- **Autocomplete scores.** Run `$V run eval-suggest -- npm run -s eval:suggest`. Exit code 0, then the entry and held-out counts, a `tuning` row, a `held out` row, and a row for each group. Each score is at least its floor in `test/suggest-eval.test.ts`: on Nov 27, 2026 the tuning row read top-1 96.1%, recall@5 100.0%, MRR 0.977, 80 confident, precision 100.0% and coverage 88.8%, and the held-out row 100.0% (MRR 1.000) on each, 27 confident.
- **The golden list's names.** Run `$V run check-names -- npm run -s eval:suggest -- --check-names`. Exit code 0 and `<n> names checked, 0 problems`. Each problem line gives the typed text and the name that search doesn't show as a card, or shows though it is never to be suggested.

## Gotchas

- Unquoted, the shell eats `!`, quotes, brackets and `>`. Put the whole search in single quotes.
- A search starting with a minus sign is fine: the command passes it through.
- By default only cards a shop has in stock are listed; `N more no shop has` counts the rest. A card missing from the output may only be unstocked: add `include:unstocked` before calling it a search bug. See [Stock and the search area](./stock-and-area.md).
- Use the comparison rules and recorded differences in [Search vs Scryfall](../../../../docs/research/search-vs-scryfall.md). Run `$V run counts -- npm run -s side-by-side -- --ours` before and after a change to compare local counts on the same database. Read `docs/agents/scryfall.md` before running without `--ours`.
- A change to what every search runs, the modules that step 6 of `docs/agents/search-words.md` lists, also needs `$V run every-word -- npm run -s search -- --every-word`. It exits 1 on a refusal, a slow search, or a land-list name that matches no card.
- `eval:suggest` scores the database it is pointed at: its scores mean something only on the full card database, such as this copy. Card names follow Scryfall's data, so a `--check-names` problem after a rename is the list's to fix, not the scorer's. `--write-cards` rewrites the test cards in `test/fixtures/`: run it only to refresh them, after changing the list or the ranking.
- Term checks, kept warnings and results share five seconds. A suggestion can use up to one second of the time left. Run a timed-out search again on its own before reporting it.
