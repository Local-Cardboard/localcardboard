---
status: accepted
date: Oct 29, 2026
---

# Function and art tags from Scryfall's tag files

Function tags and art tags come from Scryfall's Oracle Tags and Art Tags bulk files, loaded nightly; searching for a tag includes its child tags, as Scryfall's search does. A tag is found by its slug, label or any alias, compared without capitals, accents, spaces or punctuation; tags sharing such a name are searched together; an old slug stops working after a rename; and a tag name we don't know is ignored with a warning, as Scryfall gives none

**Why:**

- “the research answered the biggest unknown: Scryfall publishes its function tags as a daily download.” ([comment on issue #23](https://github.com/healingpro/localcardboard/issues/23#issuecomment-6506810510))
- “Using the download, I got the same answers as Scryfall's own search: 136 of 136 cards for "sacrifice matters", and 33 of 33 black-green "Blood Artist"-style cards.” ([`docs/research/scryfall-search.md`, “Summary for Ronny”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/research/scryfall-search.md#summary-for-ronny))
- “Search includes child tags. The file holds only "direct taggings"” ([`docs/research/scryfall-search.md`, “5.2 How Scryfall's search uses them”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/research/scryfall-search.md#52-how-scryfalls-search-uses-them))
- “As a player, I want a tag search to include the cards of its child tags, so that `otag:sacrifice-matters` finds the same 136 cards as Scryfall.” ([issue #35](https://github.com/healingpro/localcardboard/issues/35))
- “As a player, I want tags to be no more than a day behind Scryfall's, so that new tags and new cards show up.” ([issue #35](https://github.com/healingpro/localcardboard/issues/35))
- “load Scryfall's Oracle Tags file nightly (6 MB; same results as Scryfall's search once child tags are expanded)” ([`docs/research/scryfall-search.md`, “What this means for the search grilling”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/research/scryfall-search.md#what-this-means-for-the-search-grilling))

**Considered options**, from the Alternatives considered table ([`docs/architecture.md` §7](https://github.com/healingpro/localcardboard/blob/136b21d/docs/architecture.md#7-alternatives-considered)):

- Rejected: Rules-text patterns only; writing our own tags. In the research test, a rules-text pattern found 249 of the 581 black-green "rewarded when creatures die" cards that tags and pattern found together; writing our own tags would repeat years of Scryfall's community work

**Changes:**

- Nov 1, 2026, widened (Ronny, [grilling of #45](https://github.com/healingpro/localcardboard/issues/45#issuecomment-6563503265)): how a tag name is matched, and what an unknown or renamed one does, following what Scryfall was measured to do ([`docs/research/scryfall-tags.md`](https://github.com/healingpro/localcardboard/blob/search/docs/research/scryfall-tags.md) §8), except the warning, which follows `docs/agents/search-words.md` step 2
