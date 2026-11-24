---
status: accepted
date: Nov 23, 2026
---

# A "did you mean" search keeps the display options

The corrected search a "did you mean" offers keeps every display option the player typed (`include:unstocked`, `include:extras`, `order:`, `direction:`, `unique:`, `prefer:`), as typed and in its place after the name, where Scryfall's link drops them or Scryfall offers no suggestion. One that a later one of the same word replaces stays too. Any other term the search ignored with a warning (an unknown word or value, a pattern PostgreSQL can't read, a word with no data such as `display:`) is left out when it stands alone, and so are brackets that hold only such terms. Scryfall's link leaves out an unknown keyword the same way (`kw:fly`); beside `display:` Scryfall offers no suggestion at all, so it has no link to leave it out of. One inside brackets that also hold a term the search uses stays with its brackets, and the link repeats its warning: `lightening bolt (kw:fly or t:instant) include:unstocked order:usd` offers `lightning bolt (kw:fly or t:instant) include:unstocked order:usd`, as `main` did.

**Why:**

- The search text holds the whole search (decision 73), and the name is looked up under the typed display options: among the printings `include:extras` allows, for a search that found no card, counting with `include:unstocked` the cards no shop has. A link without them can find nothing: `blacker lotos include:unstocked` offered `blacker lotus`, which finds no card, as no shop has Blacker Lotus, and `lightening bolt include:unstocked order:usd` lost the sort the player chose (#549).
- Scryfall, measured Nov 23, 2026 on its search page (research note, "Did you mean"): `lightening bolt prefer:oldest include:extras` offers `lightning bolt`, without either; `lightening bolt order:usd`, `lightening bolt unique:prints direction:desc` and `lightening bolt order:usd order:cmc` get no suggestion. Copying it would leave a player who misspelt a name beside a sort with no way on, and send one who asked for extras to a search that leaves the suggested extra out.
- A replaced display option can still change what the search shows. A `unique:art` that a later `unique:` replaces still shows extras, as on Scryfall, so `the monarhc include:unstocked unique:art unique:prints` offered `the monarch include:unstocked unique:prints`, which finds no card, where the search spelt right finds 17, as on Scryfall. On a copy of the card database no other ignored term changed what a search shows: not a replaced `order:`, `direction:`, `prefer:` or other `unique:`, nor an unknown, invalid or no-data term (#575). Keeping every replaced display option needs no list of which ones still count. Scryfall gives no warning for one; it uses the last.
- Any other ignored term changes nothing the search shows, so leaving it out keeps what the link shows and doesn't repeat its warning. Scryfall's link leaves out `kw:fly` from `lightening bolt kw:fly` (Nov 4, 2026). Inside brackets that also hold a term the search uses, the term stays: taking it out alone would mean rewriting the brackets, so the link keeps them as typed and repeats the warning, which still changes nothing the search shows.

**Considered options:**

- Rejected: the corrected search without its display options, as Scryfall's link drops `prefer:` and `include:extras`. That is #549.
- Rejected: no suggestion beside `order:` or `unique:`, as on Scryfall. The misspelt name still finds nothing, and the player gets no way on.
- Rejected: keeping only a replaced `unique:art`, the one replaced display option that still counts. The link would have to know which replaced options count, and go wrong once another one does. Keeping them all costs a link that repeats the replaced option's warning: `lightening bolt order:usd order:cmc` offers `lightning bolt order:usd order:cmc`, which says a later `order:` replaces `order:usd`, as the typed search did.
- Rejected: keeping every ignored term as typed. The link would repeat the warning for a term that changes nothing, where Scryfall's link leaves it out.
