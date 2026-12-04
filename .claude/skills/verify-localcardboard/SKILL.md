---
name: verify-localcardboard
description: Drive the real Local Cardboard app to prove a change works, the way a player or Ronny would use it. Covers the search command (card search, stock, search area), the imports, and the site's pages, each against a throwaway copy of the card database, with every command's output kept as evidence. Use after changing search, stock, shops, an import, a migration or a page, when asked to verify, prove or show that something works in the real app and not only in tests.
---

# Verify Local Cardboard

Prove a change on what a user touches: the search command (`npm run search`, the product's search until there is a search screen, with its flags and what they print in the [search](features/search.md) and [search area](features/stock-and-area.md) recipes), the deck command, the imports and the site's pages.

Every step goes through `src/tools/lcb-verify.sh`, written `$V` in the feature files. Run `src/tools/lcb-verify.sh help` for its commands. It gives each checkout one throwaway copy of the card database, a dev site on a port of its own, and an evidence file for each command. Read [`features/README.md`](features/README.md), then the feature's own file for its recipe. Clean up with `$V cleanup` after every attempt, a failed one too.

## What a proof must show

- **The user's path.** Drive the search command, an import command or a page. Calling a module's function from a script proves the function, not the feature.
- **The action and the resulting state.** After a command that writes, read the rows back with `$V sql`, and show with `$V search` that a player would see the change.
- **Every entry point.** Cover every entry point the feature's file lists. Report one left out as not verified, with the reason.
- **Real data.** Use the real database engine and real card data. The made-up stock is the one stand-in, because real stock arrives in M4.
- **Only what it proves.** An import's `--check` reads the real files and touches no database, so it proves nothing about what a run stores. To prove a load, run the import on a fresh or copied database and read the rows and the `import_run` row back.
- **No weakened journeys.** When a journey can't run because the data lacks something, report the failure and add the reason to the feature's Gotchas.

## Evidence

Cite evidence files, not your memory of the output. Each file records its commit and database, so say both in the report. Open each picture before citing it, because a page can answer 200 with a failed capture.

Never run `npm test` against the run's database or `localcardboard`. Tests reset the tables they touch ([testing guide](../../../docs/agents/testing.md)).

## Scryfall and MTGJSON

The nightly imports, `--check`, `scryfall:search` and `side-by-side` without `--ours` call Scryfall or MTGJSON. The whole machine shares one Scryfall request a second (decision 139). Run each at most once per proof, keep `--only` to the labels the proof needs, and read [data sources](../../../docs/agents/data-sources.md) first. A count that differs from Scryfall's can come from an older day's card file: compare on data loaded the same day before calling it a search bug.
