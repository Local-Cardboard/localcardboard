---
status: accepted
date: Oct 28, 2026
---

# Only paper printings are loaded

Printings not available in paper, and digital-only sets, are not loaded

**Why:** not recorded in the repo or its PRs.

**Note (Oct 30, 2026):** the import still reads the digital-only printings before skipping them, and keeps one thing from them: their keywords, in `card_keyword`, with every kept printing's. Scryfall's `kw:` knows a keyword if any of its cards lists it, Arena-only cards included, so without them search couldn't tell a keyword no paper card has (`kw:specialize`, which finds nothing) from one Scryfall doesn't know (`kw:fly`, ignored with a warning). Ronny chose this over loading Scryfall's catalogs or calling Scryfall ([issue #64](https://github.com/healingpro/localcardboard/issues/64); [`docs/research/scryfall-search.md` §2](../research/scryfall-search.md#2-the-grammar)).

**Note (Nov 2, 2026):** the import also keeps, of each digital-only printing it skips, its oracle ID, set and variation flag, in `digital_printing`, rebuilt from each card file it reads. Scryfall's `prints`, `sets` and `is:unique` count a card's digital printings and sets, and its `paperprints` and `papersets` those in a set that isn't digital-only (Mardu Hateblade's ktk 16y, on Arena alone in Khans of Tarkir), so ours count them the same way. Nothing else reads them: digital-only printings are still never shown or searched. Ronny chose matching Scryfall's counts over counting paper alone, as for `kw:` ([issue #166](https://github.com/healingpro/localcardboard/issues/166); [`docs/research/scryfall-search.md` §2, "Print counts"](../research/scryfall-search.md#2-the-grammar)).
