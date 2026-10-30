---
status: accepted
date: Oct 29, 2026
---

# Finish, language and price must fit one copy

When a search names a finish, a language or a `usd` price, a shop counts as having the card only if one of its copies fits: that finish, that language, a market price in range for that copy's finish. Without `lang:`, copies in any language count. `in:` with a language and `new:language` are ignored with a warning (they need Scryfall's all-languages file)

**Why:**

- “As a player, I want a shop to count, when my search names a finish (`is:foil`), a language (`lang:ja`) or a price (`usd<5`), only if one of its copies fits all of them at once, so that "foil under $5" doesn't match a shop with a cheap nonfoil and a $40 foil.” ([issue #35](https://github.com/healingpro/localcardboard/issues/35))
- “As a player, I want copies in any language to count when I don't say `lang:`, so that a shop's Japanese copy isn't hidden from me.” ([issue #35](https://github.com/healingpro/localcardboard/issues/35))
- “Default Cards holds English or the only printed language: 117,050 English printings. Others need All Cards (383 MB)” ([`docs/research/scryfall-search.md`, “6. Data each search word needs”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/research/scryfall-search.md#6-data-each-search-word-needs))
- “Five times the size (383 MB); a stock line's language is stored on the stock line instead” ([`docs/architecture.md`, “7. Alternatives considered”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/architecture.md#7-alternatives-considered))
- “`lang:` is answered from shop stock, since the catalogue holds one language per printing.” ([comment on issue #12](https://github.com/healingpro/localcardboard/issues/12#issuecomment-6480358921))
