---
status: accepted
date: Nov 4, 2026
---

# A stock line's "last updated" is when the shop's latest stock arrived

When a shop's stock arrives, every stock line in it takes that arrival time as its "last updated", whether or not its count or price changed. How stale is too stale is settled in M4

**Why:**

- Agreed with Ronny on Nov 4, 2026, in the grilling after the whole-repo architecture review, before M4 writes stock and M5 shows it, so both start from it.
- "Last updated" tells a player how fresh a shop's information is: "show 'last updated' on every stock line" is the mitigation for the first risk in [`docs/architecture.md` §10](../architecture.md#10-risks-and-technical-debt), a stale "in stock" sending a player to a shop for nothing. A date that moved only when the count changed would make a card the shop confirmed yesterday look months old.

**Considered options:**

- Rejected: the time a line's count or price last changed. It says when the stock changed, not whether the shop still stands behind it.
