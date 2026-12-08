# Local Cardboard verification map

This folder is the maintained source for verifying what a player of Local Cardboard sees. Read this index before you drive the app, then use the feature's own file as the recipe. `$V` is `src/tools/lcb-verify.sh`, and [`../SKILL.md`](../SKILL.md) lists its commands.

## Baseline preconditions

- `$V launch --daemon --web` has run in this checkout, and `$V doctor` exits 0. A recipe that needs less says so in its preconditions.
- The run's database is a copy of the development database: the full card data, 16 Tulsa-area shops and made-up stock at each shop. Doctor prints the counts, and all three are above 0.
- Doctor's `search` line names this run's daemon, and its `dev site` line says `searching on daemon`.
- Never drive `localcardboard` itself, the dev site on port 3000, or a run that another agent started.

## Driving conventions

- Start every recipe from the baseline unless its preconditions say otherwise. A recipe that writes says how to put the baseline back. Otherwise run `$V cleanup` and launch again.
- Treat every command as literal. Keep quotes and flags unchanged.
- Run searches through `$V search`, other commands through `$V run <label> -- <command>`, reads of stored rows through `$V sql`, and browser steps through `$V browser` and `$V shot`.
- Card data changes daily. A count or a name in this map is an example from Dec 7, 2026. Where a recipe needs an exact value, it reads it from the database first.
- After a write to the run's database, run `$V daemon snapshot` before a daemon search can see the write.

## Proof and skip reporting

- Capture the action and the resulting state, not only the last output.
- Command proof is the evidence file each command writes: the command, the database, the commit, the `search daemon:` line, the exit code, stdout and stderr.
- A write is proved by a `$V sql` step that reads the rows back, and by a search that shows what a player would see.
- Page proof is a `$V shot` picture and accessibility tree, or the status, HTML and picture from `$V page`. Open each picture before you cite it.
- Name the feature ID and the entry point with every evidence file you cite.
- Say which search path answered, from the `search daemon:` line.
- Report an entry point you couldn't reach with the command you tried and what was missing. Never report it as verified through another path.

## Feature entry contract

Each feature file starts with an H1 title and one paragraph on what the player sees. It then has exactly four H2 sections, in this order.

1. `Sub-features` lists short IDs, with one line of behavior each.
2. `How to get to it (user POV)` lists every entry point.
3. `Driving it with lcb-verify` starts with `Preconditions:` and pairs each player action with an exact command and the result to observe.
4. `Gotchas` lists traps that waste or invalidate a run.

Keep implementation detail out of the map. Name only player paths, stable handles, required state, commands and observable proof.

## Features

- [Card search](./search.md): the search command's names, search words, pages, warnings and refusals, stock at shops, the search area and `shop:`.
- [Search daemon and fallback](./search-daemon.md): searches and suggestions answered by the daemon, the same answers from Postgres, the fallback when the daemon is down, `LCB_SEARCH_FALLBACK=off`, and a snapshot reload after a write.
- [Name suggestions](./suggest.md): the names suggested for typed text, from the suggest command and from `/api/suggest`.
- [Search palette](./palette.md): the home screen prototype in a browser, its search palette with suggestions, a card's printings and the shops that have them in stock, and the Sets and Shops tabs.
- [Deck check](./deck.md): a pasted deck list or a saved Moxfield deck, the cards found, and the counted shops ranked by the copies they cover.
