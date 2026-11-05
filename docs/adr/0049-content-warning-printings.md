---
status: accepted
date: Oct 29, 2026
---

# Content-warning printings are loaded but not shown

Printings with a content warning are loaded, so a shop's copy still matches, but screens don't show them: search and every screen read printings through the shown printings module, which leaves them out

**Why:**

- “True if you should consider avoiding use of this print downstream” ([`docs/research/scryfall-card-data.md`, “2.10 Other fields”](https://github.com/healingpro/localcardboard/blob/136b21d/docs/research/scryfall-card-data.md#210-other-fields))
- “29 printings of seven cards Wizards removed from play in 2020 over racist depictions carry `content_warning: true`. They're loaded so a shop's copy still matches, but screens don't show them.” ([comment on issue #12](https://github.com/healingpro/localcardboard/issues/12#issuecomment-6490357653))
- “I want printings with a content warning never shown in results (decision 49), so that the site never shows the depictions Wizards removed.” ([issue #35](https://github.com/healingpro/localcardboard/issues/35))

**Changes:**

- Oct 29, 2026, narrowed: search leaves them out entirely, and `is:contentwarning` matches nothing
- Nov 4, 2026, settled how (Ronny, in the grilling after the whole-repo architecture review): through the shown printings module, built before M5, instead of each M5 screen working it out
