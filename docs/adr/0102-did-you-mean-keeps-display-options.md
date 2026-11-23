---
status: accepted
date: Nov 23, 2026
---

# A "did you mean" search keeps the display options

The corrected search a "did you mean" offers keeps every display option the player typed (`include:unstocked`, `include:extras`, `order:`, `direction:`, `unique:`, `prefer:`), as typed and in its place after the name, where Scryfall's link drops them or Scryfall offers no suggestion. A term the search ignored with a warning, a display option a later one of the same word replaces among them, is left out, as Scryfall's link leaves it out.

**Why:**

- The search text holds the whole search (decision 73), and the name is looked up under the typed display options: among the printings `include:extras` allows, for a search that found no card, counting with `include:unstocked` the cards no shop has. A link without them can find nothing: `blacker lotos include:unstocked` offered `blacker lotus`, which finds no card, as no shop has Blacker Lotus, and `lightening bolt include:unstocked order:usd` lost the sort the player chose (#549).
- Scryfall, measured Nov 23, 2026 on its search page (research note, "Did you mean"): `lightening bolt prefer:oldest include:extras` offers `lightning bolt`, without either; `lightening bolt order:usd`, `lightening bolt unique:prints direction:desc` and `lightening bolt order:usd order:cmc` get no suggestion. Copying it would leave a player who misspelt a name beside a sort with no way on, and send one who asked for extras to a search that leaves the suggested extra out.
- An ignored term changes nothing the search finds, so leaving it out keeps what the link finds and doesn't repeat its warning. Scryfall's link leaves out `kw:fly` from `lightening bolt kw:fly` (Nov 4, 2026).

**Considered options:**

- Rejected: the corrected search without its display options, as Scryfall's link drops `prefer:` and `include:extras`. That is #549.
- Rejected: no suggestion beside `order:` or `unique:`, as on Scryfall. The misspelt name still finds nothing, and the player gets no way on.
- Rejected: keeping an ignored term as typed. The link would carry the same warning, for a term that changes nothing.
