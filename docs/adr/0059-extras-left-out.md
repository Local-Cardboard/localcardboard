---
status: accepted
date: Oct 29, 2026
---

# Extras are left out of results by default

Results leave out extras by default, as Scryfall's do: tokens, emblems, art-series cards, planes and phenomena, schemes, vanguards, memorabilia, and playtest and holiday cards. Un-set cards are shown. A search that names them (their type, their set, `is:funny`) shows them, and `include:extras` shows everything

**Why:**

- “As a player, I want extras (tokens, emblems, art-series cards, planes, schemes, vanguards, memorabilia, and playtest and holiday cards) left out unless my search names them (their type, their set, `is:funny`) or says `include:extras`, so that my results match Scryfall's.” ([issue #35](https://github.com/healingpro/localcardboard/issues/35))
- “So Un-set cards show by default, while playtest, holiday and Heroes of the Realm cards don't (inferred from these counts; see "Not verified").” ([`docs/research/scryfall-search.md`, “3. Defaults”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/research/scryfall-search.md#3-defaults))
- “Naming the type is enough to show tokens.” ([`docs/research/scryfall-search.md`, “3. Defaults”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/research/scryfall-search.md#3-defaults))

**Changes:**

- Oct 30, 2026, widened (Ronny, [PR #62](https://github.com/healingpro/localcardboard/pull/62)): phenomena added, as Scryfall's guide and [ticket #43](https://github.com/healingpro/localcardboard/issues/43) already had them
