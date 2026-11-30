# Local Cardboard verification map

The maintained source for verifying what a user of Local Cardboard sees. Read this index before driving the app, then use the matching feature file as the recipe. `$V` is `.claude/skills/verify-localcardboard/scripts/lcb-verify.sh`; its commands are in [`../SKILL.md`](../SKILL.md).

## Baseline preconditions

- `$V launch` has run in this checkout (`$V launch --web` for a page), and `$V doctor` exits 0.
- The baseline database is a copy of the development database: the full card data, 16 Tulsa-area shops, and made-up stock at each shop (`doctor` prints the counts; all three are above 0).
- Never drive `localcardboard` itself, the site on port 3000, or an instance this run didn't start.

## Driving conventions

- Start every recipe from the baseline unless its preconditions say otherwise. A recipe that writes says how to put the baseline back, or to `$V cleanup` and launch again.
- Treat every command as literal. Keep quotes and flags unchanged.
- Run searches through `$V search`, every other command through `$V run <label> -- …`, and reads of stored rows through `$V sql`.
- The same printings, shops, and market prices produce the same made-up stock. Read the current rows back because those inputs differ between databases.
- Card data changes daily. A count in this map is an example; where a recipe needs an exact number, it reads it from the database first.

## Proof and skip reporting

- Capture the action and the resulting state, not only the last output.
- Command proof is the evidence file the helper writes: command, database, commit, exit code, stdout, stderr.
- A write is proved by a `sql` step that reads the rows back, and a `search` step where a player would see it.
- Page proof is the saved HTTP status, HTML, and the picture. Open the picture before citing it.
- Name the feature ID and entry point with every evidence file you cite.
- Report an entry point you couldn't reach with the command you tried and what was missing. Don't report it as verified through another path.

## Feature entry contract

Each feature file starts with an H1 title and one paragraph on what the user sees. It then has exactly four H2 sections, in this order.

1. `Sub-features` lists short IDs, one line of behaviour each.
2. `How to get to it (user POV)` lists every entry point.
3. `Driving it with lcb-verify` starts with `Preconditions:` and pairs each user action with an exact command and the result to observe.
4. `Gotchas` lists traps that waste or invalidate a run.

Keep implementation detail out of the map: user paths, commands, required state and observable proof only.

## Features

- [Card search](./search.md): the search command's names, search words, display options and extras, pages, suggestions, ignored terms and refusals, the names autocomplete suggests, its endpoint and its scores, and Scryfall's counts beside ours.
- [Stock and the search area](./stock-and-area.md): which shops have a card, in-stock-only results, the search area, `shop:`, and made-up stock.
- [Deck check](./deck.md): a saved Moxfield deck's or a pasted deck list's cards found, and the counted shops ranked by the copies they cover, in any or exact printings, with optional boards and a search area.
- [Imports](./imports.md): the shop file import with its weekly events, the nightly imports' loads, `--check`, `--force` and safety brake, and the run log.
- [Site pages](./pages.md): the home screen and a missing page, on the dev site and from a production build.
- [Change checks](./tools.md): `db:generate`, `stock-reads`, `bench:suggest` and `ci:times`, run on a change rather than by a player.
