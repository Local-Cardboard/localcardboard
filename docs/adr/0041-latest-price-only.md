---
status: accepted
date: Oct 28, 2026
---

# Only the latest price is kept

Only the latest price is kept, with its MTGJSON date; no history, because the price is a reference for players and must not set local shops against TCGplayer

**Why:**

- “**A price is a reference for players, not a price tracker.** Ronny's reason for decision 41: the site mustn't set local shops against TCGplayer.” ([comment on issue #12](https://github.com/healingpro/localcardboard/issues/12#issuecomment-6483207206))
- “No history: the price is a reference for players, not price tracking, and a history would set local shops against TCGplayer.” ([`SPEC.md` as of 3381884, “Decisions”](https://github.com/healingpro/localcardboard/blob/3381884/SPEC.md#decisions))

**Considered options**, from the Alternatives considered table ([`docs/architecture.md` §7](https://github.com/healingpro/localcardboard/blob/136b21d/docs/architecture.md#7-alternatives-considered)):

- Rejected: A dated price history. The price is a reference for players, not a price tracker; a history would set local shops against TCGplayer
