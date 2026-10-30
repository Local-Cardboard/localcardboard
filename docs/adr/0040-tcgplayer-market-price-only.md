---
status: accepted
date: Oct 28, 2026
---

# TCGplayer's Market Price only

Prices are TCGplayer's Market Price only, for nonfoil, foil and etched; other providers are not loaded

**Why:**

- “They add little for Tulsa players, and the agreed credit names only MTGJSON and TCGplayer.” ([`SPEC.md` as of 3381884, “Decisions”](https://github.com/healingpro/localcardboard/blob/3381884/SPEC.md#decisions))
- “TCGplayer has no buylist in MTGJSON, so only the price players pay is kept.” ([`SPEC.md` as of 3381884, “Decisions”](https://github.com/healingpro/localcardboard/blob/3381884/SPEC.md#decisions))
- “Low, mid and high are not available unless PR #1319 ships, so "market vs low" is not a real choice today.” ([`docs/research/mtgjson-prices.md`, “What this means for the M3 grilling”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/research/mtgjson-prices.md#what-this-means-for-the-m3-grilling))
- “Keeping foil and etched means foil cards show their own price.” ([`docs/research/mtgjson-prices.md`, “What this means for the M3 grilling”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/research/mtgjson-prices.md#what-this-means-for-the-m3-grilling))

**Considered options**, from the Alternatives considered table ([`docs/architecture.md` §7](https://github.com/healingpro/localcardboard/blob/136b21d/docs/architecture.md#7-alternatives-considered)):

- Rejected: Cardmarket, Card Kingdom, Mana Pool, Cardhoarder (as price providers). Euro and online-game prices add little for Tulsa players, Card Kingdom and Mana Pool add a second US price nobody asked for, and the agreed credit names only MTGJSON and TCGplayer
