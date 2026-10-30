---
status: accepted
date: Oct 29, 2026
---

# Nicknames are defined by us

Nicknames are defined by us. Land nicknames (`is:fetchland`, …) are lists of card names kept in the repository, first filled from Scryfall's cycle tags; the others (`is:commander`, …) are rules written from card fields. Each is checked against Scryfall's count

**Why:**

- “are ours, because Scryfall doesn't publish them” ([`docs/architecture.md`, “3. System overview”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/architecture.md#3-system-overview))
- “Names only; which cards belong is not published” ([`docs/research/scryfall-search.md`, “4. Nicknames: every `is:`, `not:` and `has:` word”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/research/scryfall-search.md#4-nicknames-every-is-not-and-has-word))
- “"Documented" below means a sentence on the guide or a one-line description in the form; none comes with an exact rule.” ([`docs/research/scryfall-search.md`, “4. Nicknames: every `is:`, `not:` and `has:` word”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/research/scryfall-search.md#4-nicknames-every-is-not-and-has-word))
- “The function-tag file has "cycle" tags that match several land nicknames exactly (10 for 10), which could seed those lists.” ([`docs/research/scryfall-search.md`, “What this means for the search grilling”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/research/scryfall-search.md#what-this-means-for-the-search-grilling))
- “As Ronny, I want each nickname's card count checked against Scryfall's, so that our lists don't drift from what players expect.” ([issue #35](https://github.com/healingpro/localcardboard/issues/35))
