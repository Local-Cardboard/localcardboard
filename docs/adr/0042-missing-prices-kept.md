---
status: accepted
date: Oct 28, 2026
---

# A price missing from MTGJSON's file is kept

A price missing from MTGJSON's file is kept with its old date, never deleted; M5 decides when a price is too old to show

**Why:**

- “One bad night changes nothing.” ([`SPEC.md` as of 3381884, “Decisions”](https://github.com/healingpro/localcardboard/blob/3381884/SPEC.md#decisions))
- “A night where a provider is missing should not wipe that provider's prices unless that is chosen deliberately.” ([`docs/research/mtgjson-prices.md`, “What this means for the M3 grilling”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/research/mtgjson-prices.md#what-this-means-for-the-m3-grilling))
