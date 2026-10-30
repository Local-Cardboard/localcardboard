---
status: accepted
date: Oct 28, 2026
---

# The Scryfall import runs daily and is all or nothing

The Scryfall import runs daily (new printings and TCGplayer IDs arrive often), skips a bulk file no newer than the newest one loaded, and is all or nothing; every import run, including failures, is logged in `import_run`

**Why:**

- “We need two things that change often. New printings arrive every week or two (Secret Lairs, promos, Commander decks, preview season), and a shop's newest stock can't match until its printing is in the catalogue. TCGplayer IDs also often reach Scryfall days after the printing itself.” ([`SPEC.md` as of 5f14bad, “Decisions”](https://github.com/healingpro/localcardboard/blob/5f14bad/SPEC.md#decisions))
- “Before, a stale listing of an older file would have loaded older cards for a night. Cards added since would have been marked missing (not deleted) until the next night put them back.” ([PR #20](https://github.com/healingpro/localcardboard/pull/20))
- “The manifest is limited to 10 requests a minute, and every changed card would then be fetched one by one” ([`docs/architecture.md`, “7. Alternatives considered”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/architecture.md#7-alternatives-considered))

**Changes:**

- Oct 29, 2026, widened: from "unchanged", so a stale listing of an older file can't roll cards back
