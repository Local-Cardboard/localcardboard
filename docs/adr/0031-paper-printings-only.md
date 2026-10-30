---
status: accepted
date: Oct 28, 2026
---

# Only paper printings are loaded

Printings not available in paper, and digital-only sets, are not loaded

**Why:** not recorded in the repo or its PRs.

**Note (Oct 30, 2026):** the import still reads the digital-only printings before skipping them, and keeps one thing from them: their keywords, in `card_keyword`, with every kept printing's. Scryfall's `kw:` knows a keyword if any of its cards lists it, Arena-only cards included, so without them search couldn't tell a keyword no paper card has (`kw:specialize`, which finds nothing) from one Scryfall doesn't know (`kw:fly`, ignored with a warning). Ronny chose this over loading Scryfall's catalogs or calling Scryfall ([issue #64](https://github.com/healingpro/localcardboard/issues/64); [`docs/research/scryfall-search.md` §2](../research/scryfall-search.md#2-the-grammar)).
