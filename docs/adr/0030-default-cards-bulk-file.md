---
status: accepted
date: Oct 28, 2026
---

# Scryfall's Default Cards file; language on the stock line

Card data comes from Scryfall's Default Cards bulk file; a stock line's language is stored on the stock line, not as a separate printing

**Why:** “Language belongs on the stock line (M4), as the architecture already says, and as TCGplayer does for most sets. All Cards (383 MB, one row per language) was rejected.” ([`SPEC.md` as of 5f14bad, “Decisions”](https://github.com/healingpro/localcardboard/blob/5f14bad/SPEC.md#decisions))

**Considered options**, from the Alternatives considered table ([`docs/architecture.md` §7](https://github.com/healingpro/localcardboard/blob/136b21d/docs/architecture.md#7-alternatives-considered)):

- Rejected: All Cards (one row per printing per language). Five times the size (383 MB); a stock line's language is stored on the stock line instead
