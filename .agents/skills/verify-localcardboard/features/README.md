# Local Cardboard verification map

Use the [verification skill](../SKILL.md) for setup, proof and cleanup. Choose the recipe for the player action below.

For a change that crosses features, use the [player journeys](../../../../docs/agents/journeys.md). They connect a pasted deck to a counted shop link and a shop import to the next search result.

## Baseline preconditions

- `$V launch --daemon --web` has run in this checkout, and `$V doctor` exits 0. A recipe that needs less says so in its preconditions.
- Use a copy with real card data and made-up stock at the Tulsa shops. Check the counts in `$V doctor`.
- Doctor's `search` line names this run's daemon, and its `dev site` line says `searching on daemon`.
- Never drive `localcardboard` itself, the dev site on port 3000, or a run that another agent started.

## Driving conventions

- Start every recipe from the baseline unless its preconditions say otherwise. A recipe that writes says how to put the baseline back. Otherwise run `$V cleanup` and launch again.
- Keep quotes and flags unchanged. Replace placeholders such as `<port>` with the values from doctor. Use the same Bash shell for steps that share variables.
- Card data changes daily. Names and counts are examples. Check the card file date in doctor. Where a recipe needs an exact value, it reads it from the database first.
- Imports use the run's daemon and [publish after commit](../../../../docs/agents/database.md#refresh-search-after-an-import). Check the search result before rebuilding anything. After direct SQL edits, [refresh the snapshot](../SKILL.md#rules-for-driving) before searching.

Cite the feature ID and entry point with each evidence file. For a skipped check, give the command and what was missing.

When writing a recipe, cover every player entry point. Pair each action with the exact command and observable result. Include traps that invalidate a run. Keep implementation details out.

## Features

- [Card search](search.md)
- [Card details, printings and stock coverage](cards.md)
- [Picture, shop price and counted visit](card-trip.md)
- [Search daemon, reload and fallback](search-daemon.md)
- [Name suggestions](suggest.md)
- [Deck check](deck.md)
- [Shops and schedules](shops.md)
- [Shop links and clicks](go.md)
- [Health](health.md)
- [Stock import](stock-import.md)
