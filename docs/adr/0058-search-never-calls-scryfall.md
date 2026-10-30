---
status: accepted
date: Oct 29, 2026
---

# Search never calls Scryfall

Search never calls Scryfall: every search runs against our own database (§3)

**Why:** “**Whether search ever asks Scryfall.** The tag files remove the main reason to. Nothing measured here needs a live call.” ([`docs/research/scryfall-search.md`, “What this means for the search grilling”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/research/scryfall-search.md#what-this-means-for-the-search-grilling))

**Considered options**, from the Alternatives considered table ([`docs/architecture.md` §7](https://github.com/healingpro/localcardboard/blob/136b21d/docs/architecture.md#7-alternatives-considered)):

- Rejected: Passing searches to Scryfall's search API. Scryfall doesn't know our stock, limits search to 2 requests a second, and an outage would take our search down
