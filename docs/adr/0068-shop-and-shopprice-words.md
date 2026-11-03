---
status: accepted
date: Oct 29, 2026
---

# Our own search words: shop and shopprice

Two search words of our own: `shop:` (a shop's slug or part of its name) and `shopprice` (with comparisons, and `order:shopprice`). Like decision 65's words, they must fit the same copy. A card with no fitting copy never matches either, with a minus sign or without. `usd` stays TCGplayer's market price, as on Scryfall. A condition word waits for M4

**Why:**

- “As a player, I want `shop:` with a shop's slug or part of its name, so that I can see what one shop has.” ([issue #35](https://github.com/healingpro/localcardboard/issues/35))
- “As a player, I want `shopprice` with comparisons, and `order:shopprice`, so that I can find the cheapest local copy.” ([issue #35](https://github.com/healingpro/localcardboard/issues/35))
- “As a player, I want `usd` to stay TCGplayer's market price, as on Scryfall, so that searches I copy keep their meaning.” ([issue #35](https://github.com/healingpro/localcardboard/issues/35))
- “for USD that is TCGplayer's market price [faq-prices]” ([`docs/research/scryfall-search.md`, “1.8 Prices ([guide][syn-prices])”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/research/scryfall-search.md#18-prices-guidesyn-prices))

**Changes:**

- Nov 1, 2026, narrowed (Ronny, [issue #110](https://github.com/healingpro/localcardboard/issues/110)): a card with no fitting copy never matches `shop:` or `shopprice`, so `-shop:` and `-shopprice` no longer find every unstocked card
