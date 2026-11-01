---
status: accepted
date: Oct 29, 2026
---

# Bad tags are switched off by ID in a file

A bad tag is switched off by listing its Scryfall tag ID in a file in the repository, changed through a PR, as Scryfall asks of apps that use its tags; searching for a hidden tag is ignored with a warning. Hiding drops only that tag's own name and taggings: its child tags still count when a broader tag is searched. Where tags share a name, the hidden ones are left out and the warning appears only when all of them are hidden

**Why:**

- “Downstream applications are strongly recomended to implement a way to temporarily disable display of individual tags” ([`docs/research/scryfall-search.md`, “5.5 Terms for reusing them”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/research/scryfall-search.md#55-terms-for-reusing-them))
- “use the `id`, not the slug or label, to track a tag” ([`docs/research/scryfall-search.md`, “5.5 Terms for reusing them”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/research/scryfall-search.md#55-terms-for-reusing-them))
- “we cannot guarantee that tag data is 100% free from intentional errors or abuse” ([`docs/research/scryfall-search.md`, “5.1 What they are and who makes them”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/research/scryfall-search.md#51-what-they-are-and-who-makes-them))
- “As Ronny, I want to hide a bad tag by listing its Scryfall tag ID in a file changed through a PR, so that a vandalised tag stops working without a code change, as Scryfall asks of apps (decision 63).” ([issue #35](https://github.com/healingpro/localcardboard/issues/35))
- “Function tags and art tags are written by Scryfall supporters; Scryfall moderates them but promises nothing.” ([`docs/architecture.md`, “10. Risks and technical debt”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/architecture.md#10-risks-and-technical-debt))
- “As a player, I want a search for a hidden tag ignored with a warning, so that the rest of my search still runs.” ([issue #35](https://github.com/healingpro/localcardboard/issues/35))

**Changes:**

- Nov 1, 2026, narrowed (Ronny, [grilling of #45](https://github.com/healingpro/localcardboard/issues/45#issuecomment-6563503265)): a hidden tag no longer cuts off the child tags under it, as Scryfall asks to disable "individual tags"; and what a shared name does
