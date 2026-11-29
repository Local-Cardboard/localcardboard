---
status: accepted
date: Oct 28, 2026
---

# Shape checks fail loudly; up to 10 odd records are skipped

Imports check the shape of what they receive and fail loudly on a format change; a handful of odd records (up to 10) are skipped and listed instead of blocking the run, and a skipped record's stored row is left as it was. Two exceptions: a Scryfall card line too broken to show its ID can't be matched, so its printing is marked missing for that night; and Scryfall's bulk-file listing, set list, card symbols and type catalogs have no odd records, so one that fails its shape check fails the run (a type catalog fails it when empty, malformed or listing a type twice)

**Why:**

- “A skipped card is still in the file, so its stored row is left exactly as it was, not marked missing.” ([`SPEC.md` as of 5f14bad, “Decisions”](https://github.com/healingpro/localcardboard/blob/5f14bad/SPEC.md#decisions))
- “A printing that fails the shape check keeps its stored row exactly as it was. Before, it was marked missing, which M5 would have hidden. One already missing stays missing.” ([PR #17](https://github.com/healingpro/localcardboard/pull/17))
- “**More than 10** means the format changed: nothing changes, and the error names the field.” ([`SPEC.md` as of 5f14bad, “Decisions”](https://github.com/healingpro/localcardboard/blob/5f14bad/SPEC.md#decisions))
- “a catalog that comes back empty or malformed fails the run and changes nothing.” ([issue #106](https://github.com/healingpro/localcardboard/issues/106))
- “I want a printing whose TCGplayer product ID or etched product ID doesn't fit the column to be skipped as an odd record, so that one bad record doesn't fail the whole night (decision 39).” ([issue #26](https://github.com/healingpro/localcardboard/issues/26))

**Changes:**

- Oct 30, 2026, narrowed (Ronny, [PR #62](https://github.com/healingpro/localcardboard/pull/62)): added the two exceptions, which the M2 spec and [issue #26](https://github.com/healingpro/localcardboard/issues/26) already recorded and the import already follows
- Nov 1, 2026, widened (Ronny, [issue #106](https://github.com/healingpro/localcardboard/issues/106)): Scryfall's type catalogs joined the exception, now that each run stores them
- Nov 29, 2026, widened (decision 143): a printing ID the card file has on two lines that would store different data, or on a line that fails its checks and one that passes, is an odd record too, and its stored row is left as it was
