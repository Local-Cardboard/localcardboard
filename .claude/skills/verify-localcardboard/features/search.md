# Card search

A player types a search in Scryfall's syntax and gets one line per card: its name, the printing that represents it (set code, collector number, release date), and the shops that have it. Until there is a search screen, the search command is the only way in.

## Sub-features

- `search-name` finds cards by a word of the name, and by an exact name with `!`.
- `search-words` narrows by search words (`t:`, `c:`, `o:`, `is:`, …) joined by spaces, `or`, brackets and a minus sign.
- `search-paging` reports the total and the page, and `--page` moves through them.
- `search-did-you-mean` suggests a name when a misspelt one finds nothing.
- `search-ignored` runs the rest of a search when one term can't be answered, and says which term and why.
- `search-nothing` names a kept term that can match nothing.
- `search-refused` refuses a search it can't run, with the reason, and exits 1.
- `search-each` runs several searches, one line each.

## How to get to it (user POV)

- Run `npm run search -- '<search>'` in a terminal, in the repository.
- Run `npm run search -- --each '<search>' '<search>' …` for one line a search.

## Driving it with lcb-verify

Preconditions:

- `$V doctor` exits 0, with printings above 100,000 and stock lines above 0.

- **Exact name.** Search for one card by its whole name. Run `$V search '!"Lightning Bolt"'`. Exit code 0; the first line reads `N cards, page 1 of 1` with N at least 1; a line starts with `  Lightning Bolt`, then a set code, a collector number and a date, then shops as `<slug> $<price>`.
- **Name word.** Run `$V search bolt`. The first line reads `N cards, page 1 of P`; every card line's name contains `bolt`, in any case.
- **Search words.** Run `$V search 't:goblin c:r mv<=2'`. Exit code 0 and a card count. Then run `$V search 't:goblin c:r mv<=2 -t:goblin'`. It prints `0 cards, page 1 of 1`: the minus sign took every card away.
- **Or and brackets.** Run `$V search --each 't:elf' 't:goblin' '(t:elf or t:goblin)'`. Three lines; the third count is at most the sum of the first two and at least the larger.
- **Second page.** Run `$V search t:creature`, read P from `page 1 of P`, then `$V search --page 2 t:creature`. The first line reads `page 2 of P` with the same total, and no card line repeats one from page 1.
- **Did you mean.** Run `$V search 'lightnig bolt'`. It prints `0 cards, page 1 of 1`, then `Did you mean Lightning Bolt? Search: lightning bolt`.
- **Ignored term.** Run `$V search 'cube:vintage bolt'`. Exit code 0; cards are listed as for `bolt`; the output ends with `Ignored:` and `  cube:vintage: Scryfall doesn't publish its cube lists`.
- **Matches nothing.** Run `$V search 'shop:nosuchshop bolt'`. It prints `0 cards`, then `Matches nothing:` and `  shop:nosuchshop: no shop matches "nosuchshop"`.
- **Refused.** Run `$V search '(order:cmc bolt)'`. Exit code 1 and `Refused: order: may not be used inside brackets.`
- **Too long.** Run `$V search "$(printf 'a%.0s' $(seq 1001))"`. Exit code 1 and a `Refused:` line that names the 1,000-character limit.

## Gotchas

- Unquoted, the shell eats `!`, quotes, brackets and `>`. Put the whole search in single quotes.
- A search starting with a minus sign is fine: the command passes it through.
- By default only cards a shop has in stock are listed; `N more no shop has` counts the rest. A card missing from the output may only be unstocked: add `include:unstocked` before calling it a search bug. See [Stock and the search area](./stock-and-area.md).
- Results must match Scryfall's for the same search (extras and stock aside). `npm run side-by-side -- --ours` gives our counts for the listed test searches without calling Scryfall; run it before and after a change on the same database and diff. Without `--ours` it calls Scryfall once a second: read `docs/agents/scryfall.md` first.
- A change to what every search runs (the engine, extras, stock, display options) also needs `$V run every-word -- npm run -s search -- --every-word`: about 280 searches, two and a half minutes, exit 1 on a refused or slow one.
- A search still running after 5 seconds is refused. On a busy machine a slow search can be refused for load, not for the change: run it again alone before reporting it.
