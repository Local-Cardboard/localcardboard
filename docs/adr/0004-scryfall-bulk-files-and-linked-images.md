---
status: accepted
date: Oct 27, 2026
---

# Card data from Scryfall bulk files; images linked from Scryfall

Scryfall bulk files for card data; images linked directly from Scryfall

**Why:**

- “If you need to rapidly look up card names, prices, or resolve a large number of card images, you must use the bulk data files.” ([`docs/research/scryfall-card-data.md`, “5. Rules and etiquette”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/research/scryfall-card-data.md#5-rules-and-etiquette))
- “card images are the one thing fetched from Scryfall directly, per their rules.” ([`docs/architecture.md`, “3. System overview”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/architecture.md#3-system-overview))
- “Against: about 10–11 GB for `grid` + `thumb` images, a first download of about 220,000 files, and one more nightly job.” ([`docs/architecture.md`, “9. Open questions”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/architecture.md#9-open-questions))
- “Hotlinking this image isn’t recommended, because it may change slightly over time. You should download it and use it locally for your particular user interface needs” ([`docs/research/scryfall-card-data.md`, “3. Sets”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/research/scryfall-card-data.md#3-sets))
- “**Set symbols: don't link Scryfall's copy.** My earlier note said set symbols are `card_set.icon_svg_uri`. Scryfall's docs say: "Hotlinking this image isn't recommended, because it may change slightly over time. You should download it and use it locally".” ([comment on issue #12](https://github.com/healingpro/localcardboard/issues/12#issuecomment-6490357653))

**Considered options**, from the Alternatives considered table ([`docs/architecture.md` §7](https://github.com/healingpro/localcardboard/blob/136b21d/docs/architecture.md#7-alternatives-considered)):

- Rejected: `/cards/manifest` plus per-card API calls (for the Scryfall sync). The manifest is limited to 10 requests a minute, and every changed card would then be fetched one by one

**Changes:**

- Oct 29, 2026, narrowed: set and card symbols come from our own copy, decision 48
