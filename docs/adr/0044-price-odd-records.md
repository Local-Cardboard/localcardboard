---
status: accepted
date: Oct 28, 2026
---

# Which prices are dropped or treated as odd records

Prices for a finish the printing doesn't have are dropped; prices over $100,000, malformed rows and faces that disagree are odd records (decision 39)

**Why:**

- “This catches the ★ twins, and leaves 101 old ★ foil printings with no price.” ([`SPEC.md` as of 3381884, “Decisions”](https://github.com/healingpro/localcardboard/blob/3381884/SPEC.md#decisions))
- “Result: 1,089 non-foil-only printings carry a foil price, and 101 foil-only ★ printings carry only a `normal` price (which is really the non-foil card's price). Checking against Scryfall's `finishes` would catch this.” ([`docs/research/mtgjson-prices.md`, “3. Mapping prices to Scryfall printings”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/research/mtgjson-prices.md#3-mapping-prices-to-scryfall-printings))
- “A sanity check is worth deciding on: round Mana Pool's float noise (10,252 values like `2.0300000000000002`), check prices against the printing's Scryfall `finishes` (the ★ twins), and set a ceiling for absurd values (#1664).” ([`docs/research/mtgjson-prices.md`, “What this means for the M3 grilling”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/research/mtgjson-prices.md#what-this-means-for-the-m3-grilling))
