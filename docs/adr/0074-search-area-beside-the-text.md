---
status: accepted
date: Oct 29, 2026
---

# The search area sits beside the search text

Search takes a search area (a place and a straight-line distance) beside the search text, never inside it, so a shared search never carries the player's location. With one set, only listed shops inside it count as having a card (decision 60), for `shopprice` and for the representative printing; `shop:` naming a shop outside it matches nothing, with a warning giving the shop's distance; suggestions offer only shops inside it. With none set, every listed shop counts. M5 decides how a player sets it and the default distance

**Why:**

- “As a player, I want my search area kept out of the search text, so that a search I share never gives away where I am, and works for my friend where they are.” ([issue #35](https://github.com/healingpro/localcardboard/issues/35))
- “the search area is never written into the search text, so a shared search carries no location” ([`docs/architecture.md`, “6. Cross-cutting concerns”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/architecture.md#6-cross-cutting-concerns))
- “As a player, I want to set a search area (a place and a distance), so that only shops I can get to count.” ([issue #35](https://github.com/healingpro/localcardboard/issues/35))
- “As a player, I want a `shop:` that names a shop outside my search area to match nothing, with a warning giving that shop's distance, so that I know why and can widen my area.” ([issue #35](https://github.com/healingpro/localcardboard/issues/35))
