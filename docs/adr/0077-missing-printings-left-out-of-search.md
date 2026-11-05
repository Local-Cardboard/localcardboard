---
status: accepted
date: Oct 29, 2026
---

# Missing printings are left out of search

Search and screens always leave out missing printings (decision 33), with no word to show them, since Scryfall no longer lists them. Stock that points at a missing printing drops out of search and screens with it, and the import report flags that stock so it can be matched to the right printing; how is settled in M4

**Why:** the decision gives its own reason; nothing else in the repo or its PRs records one. It was agreed in a [comment on issue #36](https://github.com/healingpro/localcardboard/issues/36#issuecomment-6512479769).

**Changes:**

- Nov 4, 2026, widened (Ronny, in the grilling after the whole-repo architecture review): screens leave them out too, through the shown printings module (decision 49)
