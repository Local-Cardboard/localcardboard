---
status: accepted
date: Oct 28, 2026
---

# A safety brake on a shrinking price file

A price file with more than 5% fewer TCGplayer prices than the last successful load changes nothing and fails, unless a person reruns it with `--allow-missing`

**Why:**

- “Over the last 90 days TCGplayer's count rose from 149,651 to 154,507, and its biggest one-day drop was 0.2%. MTGJSON skipped three whole days in that time.” ([`SPEC.md` as of 3381884, “What the research found”](https://github.com/healingpro/localcardboard/blob/3381884/SPEC.md#what-the-research-found))
- “MTGJSON also has bad nights: in the last 90 days it skipped three whole days and lost Cardmarket for three more.” ([`docs/research/mtgjson-prices.md`, “Summary for Ronny”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/research/mtgjson-prices.md#summary-for-ronny))
