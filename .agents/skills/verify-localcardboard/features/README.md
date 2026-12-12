# Local Cardboard verification map

This folder holds the recipes for verifying what a player of Local Cardboard sees. Read this index before you drive the app, then use the feature's own file as the recipe. `$V` is `src/tools/lcb-verify.sh`, and [`../SKILL.md`](../SKILL.md) lists its commands.

For a change that crosses features, use the [player journeys](../../../../docs/agents/journeys.md). They connect a pasted deck to a counted shop link and a shop import to the next search result.

## Baseline preconditions

- `$V launch --daemon --web` has run in this checkout, and `$V doctor` exits 0. A recipe that needs less says so in its preconditions.
- The run's database is a copy of the development database: the full card data, 16 Tulsa-area shops and made-up stock at each shop. Doctor prints the counts, and all three are above 0.
- Doctor's `search` line names this run's daemon, and its `dev site` line says `searching on daemon`.
- Never drive `localcardboard` itself, the dev site on port 3000, or a run that another agent started.

## Driving conventions

- Start every recipe from the baseline unless its preconditions say otherwise. A recipe that writes says how to put the baseline back. Otherwise run `$V cleanup` and launch again.
- Treat every command as literal. Keep quotes and flags unchanged.
- Run searches through `$V search`, other commands through `$V run <label> -- <command>`, and reads of stored rows through `$V sql`.
- Card data changes daily. A count or a name in this map is an example from Dec 7, 2026. Where a recipe needs an exact value, it reads it from the database first.
- Imports use the run's daemon and [publish after commit](../../../../docs/agents/database.md#refresh-search-after-an-import). Check the search result before rebuilding anything. For a direct SQL edit, use `$V daemon snapshot`.

## Proof and skip reporting

- Capture the action and the resulting state, not only the last output.
- Command proof is the evidence file each command writes: the command, the database, the commit, the `search daemon:` line, the exit code, stdout and stderr.
- Prove a write with a `$V sql` step that reads the rows back, and with a search that shows what a player would see.
- Name the feature ID and the entry point with every evidence file you cite.
- Say which search path answered, from the `search daemon:` line.
- When you can't reach an entry point, report it with the command you tried and what was missing. Never report it as verified through another path.

## Feature entry contract

Each feature file starts with an H1 title and one paragraph on what the player sees. It then has exactly four H2 sections, in this order.

1. `Sub-features` lists short IDs, with one line of behavior each.
2. `How to get to it (user POV)` lists every entry point.
3. `Driving it with lcb-verify` starts with `Preconditions:` and pairs each player action with an exact command and the result to observe.
4. `Gotchas` lists traps that waste or invalidate a run.

Keep implementation detail out of the map. Name only player paths, stable handles, required state, commands and observable proof.

## Features

- [Card search](./search.md): the search command's names, search words, pages, warnings and refusals, stock at shops, the search area and `shop:`.
- [Picture and shop price](./card-trip.md) covers the standalone client, matched printing, exact deck and counted visit.
- [Search daemon and fallback](./search-daemon.md): searches and suggestions answered by the daemon, the same answers from Postgres, the fallback when the daemon is down, `LCB_SEARCH_FALLBACK=off`, and a snapshot reload after a write.
- [Name suggestions](./suggest.md): the names suggested for typed text, from the suggest command and from `/api/suggest`.
- [Deck check](./deck.md): a pasted deck list, a saved Moxfield deck or a Moxfield link, the cards found, and the counted shops ranked by the copies they cover.
- [Shops](./shops.md): the counted shops at `/api/shops`, with address, hours, phone and website, open now and events this week, the search area, and the 400 for a bad one.
- [Shop links](./go.md): `/api/go`, which forwards a player to a listed shop's website and counts the click, and what it forwards without counting.
- [Health](./health.md): `/api/health`, which says whether Postgres and the search daemon answer and which path answers searches, and answers 503 when Postgres can't be read.
- [Stock import](./stock-import.md): `npm run import:stock`, which loads one shop's stock arrival from a file, dated by the file's modified time, and records one import run.
