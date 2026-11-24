---
status: accepted
date: Nov 23, 2026
---

# usdfoil tests the printing's foil price, not a shop's copy

`usdfoil` (and `foilusd`) compares the printing's foil market price, MTGJSON's TCGplayer price as `usd` reads it, and is a test of the printing: every copy of a printing that meets it fits, nonfoil copies too. It is not a copy word under decision 65, as `usd` is. A search that wants foil copies under $5 says `is:foil usdfoil<5` (or `is:foil usd<5`). A printing with no foil price meets no comparison, so a minus sign finds it, as with `usd`.

**Why:**

- Scryfall answers `usdfoil` and `foilusd` alike, from the printing's foil price alone: `!"Lightning Bolt" e:m10 cn:146` (foil $13.00, nonfoil $1.83) is `usdfoil>5`, the foil-only `!"Sylvan Tutor" e:j20 cn:8` is `usdfoil>40`, the etched-only `!"Emrakul, the Aeons Torn" e:2x2 cn:413` isn't `usdfoil>0` (measured Nov 23, 2026; [`docs/research/scryfall-search.md`](../research/scryfall-search.md) §2, "layout:, usdfoil, the other promo types and lore:"). The word names its finish, so its answer is a fact of the printing, the same for every copy of it.
- Decision 65 makes `usd` a copy word because a copy's finish picks which of the printing's prices it reads. `usdfoil` reads one price whatever the copy, so a copy rule would add nothing but a second way to ask for a foil copy, which `is:foil` already is.
- We hold the foil price for 60,939 printings (Nov 4 card data: the `card_price` rows with provider `tcgplayer` and finish `foil`, counted Nov 23, 2026), from the same price import `usd` uses.

**Considered options:**

- A copy word whose copy must be foil: `usdfoil<5` would then mean `is:foil usd<5` for a card in stock, but the printing's foil price for a card no shop has, so one search would ask two things depending on stock. Rejected.
