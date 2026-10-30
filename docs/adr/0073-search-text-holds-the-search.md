---
status: accepted
date: Oct 29, 2026
---

# The search text holds the whole search

The search text holds the whole search except the player's location. The sort selector and the "show cards no shop has" switch (M5) write search words into the bar (`order:`, `direction:`, and our own `include:unstocked`) and read them back, as advanced search does. Every sort the selector can offer is an `order:` word

**Why:**

- “As the sort selector (M5), I want to set the `order:` and `direction:` parts and get back the search text with only those parts changed, so that the player's own typing is left as it was.” ([issue #35](https://github.com/healingpro/localcardboard/issues/35))
- “As a player, I want my search area kept out of the search text, so that a search I share never gives away where I am, and works for my friend where they are.” ([issue #35](https://github.com/healingpro/localcardboard/issues/35))
