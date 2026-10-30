---
status: accepted
date: Oct 29, 2026
---

# The tag import works like the other imports

The tag import works like the other imports: it skips files no newer than the last loaded, checks shapes, allows up to 10 odd records (decision 39), and its safety brake stops a run that would drop more than 5% of taggings

**Why:**

- “As Ronny, I want the tag import to skip files no newer than the last loaded, so that it doesn't repeat work.” ([issue #35](https://github.com/healingpro/localcardboard/issues/35))
- “As Ronny, I want the tag import to fail loudly on a format change, skip and list up to 10 odd records, and stop when more than 5% of taggings would be dropped (its safety brake), so that one bad file can't wipe out tag search.” ([issue #35](https://github.com/healingpro/localcardboard/issues/35))
